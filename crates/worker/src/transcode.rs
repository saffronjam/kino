use super::*;
use axum::{
    Router,
    body::Body,
    http::{HeaderMap, Response, StatusCode},
    routing::get,
};
use futures::TryStreamExt;
use kino_media::{ffmpeg, probe::*};
use kino_protocol::{Block, Command, Source};
use serde_json::json;
use std::path::Path;
use tokio::{fs, io::AsyncReadExt, net::TcpListener};

// Stream copy starts at a preceding keyframe. The browser skips the pre-roll
// while the worker preserves the source video and its matching audio.
async fn keyframe(cmd: &Command, input: &Path, protocols: &str) -> Result<f64> {
    let mut probe = kino_media::ffprobe();
    probe
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            protocols,
            "-format_whitelist",
            kino_media::FORMATS,
            "-read_intervals",
            &format!("{}%+#1", cmd.offset),
            "-select_streams",
            &cmd.video_index.to_string(),
            "-show_entries",
            "packet=pts_time:format=start_time",
            "-of",
            "json",
        ])
        .arg(input);
    let info: serde_json::Value = serde_json::from_slice(&kino_media::run(&mut probe, 12).await?)?;
    let pts: f64 = info["packets"][0]["pts_time"]
        .as_str()
        .context("Missing seek timestamp")?
        .parse()?;
    let start = info["format"]["start_time"]
        .as_str()
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or_default();
    Ok((pts - start).clamp(0., cmd.offset))
}
struct Proxy(tokio::task::JoinHandle<()>);
impl Drop for Proxy {
    fn drop(&mut self) {
        self.0.abort();
    }
}
async fn proxy(client: Client, job: String, size: u64) -> Result<(Proxy, String)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let path = format!("/{}", secret());
    let url = format!("http://{}{path}", listener.local_addr()?);
    let app = Router::new().route(
        &path,
        get(move |h: HeaderMap| {
            let mut rpc = client.clone();
            let job = job.clone();
            async move {
                let mut status = 200;
                let mut start = 0;
                let mut end = size - 1;
                if let Some(r) = h.get("range") {
                    let (a, b) = r
                        .to_str()
                        .ok()
                        .and_then(|s| s.strip_prefix("bytes="))
                        .and_then(|s| s.split_once('-'))
                        .ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;
                    start = a.parse().map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
                    end = end.min(b.parse().unwrap_or(end));
                    if start > end {
                        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
                    }
                    status = 206;
                }
                let stream = rpc
                    .read(Source { job, start, end })
                    .await
                    .map_err(|_| StatusCode::BAD_GATEWAY)?
                    .into_inner()
                    .map_ok(|b| b.data);
                let mut res = Response::builder()
                    .status(status)
                    .header("accept-ranges", "bytes")
                    .header("content-length", end - start + 1);
                if status == 206 {
                    res = res.header("content-range", format!("bytes {start}-{end}/{size}"));
                }
                Ok(res.body(Body::from_stream(stream)).unwrap())
            }
        }),
    );
    Ok((
        Proxy(tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        })),
        url,
    ))
}
async fn upload(client: &mut Client, dir: &Path, job: &str, name: &str) -> Result<()> {
    let mut f = fs::File::open(dir.join(name)).await?;
    let (tx, rx) = mpsc::channel(4);
    let job = job.to_string();
    let name = name.to_string();
    let writer = async move {
        let mut buf = vec![0; 128 * 1024];
        loop {
            let n = f.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            tx.send(Block {
                job: job.clone(),
                name: name.clone(),
                data: buf[..n].to_vec(),
            })
            .await?;
        }
        Ok::<_, anyhow::Error>(())
    };
    let (written, res) = tokio::join!(writer, client.upload(ReceiverStream::new(rx)));
    res?;
    written.context("upload interrupted")?;
    Ok(())
}
// A copied stream starts at a keyframe before the seek target. The player
// consumes that pre-roll immediately, then may wait a target duration for
// its next playlist refresh. Allow a little extra time for the next download.
fn seek_playlist_ready(index: &str, seconds: f64, preroll: f64) -> bool {
    let target = index
        .lines()
        .find_map(|line| {
            line.strip_prefix("#EXT-X-TARGETDURATION:")?
                .parse::<f64>()
                .ok()
        })
        .unwrap_or(4.);
    index.lines().any(|line| line == "#EXT-X-ENDLIST") || seconds - preroll >= target + 0.5
}

fn error_class(line: &str) -> &'static str {
    if line.contains("cuda_error_out_of_memory") {
        "cuda_memory"
    } else if line.contains("timestamp") || line.contains("dts") || line.contains("pts") {
        "timestamp"
    } else if line.contains("audio")
        || line.contains("ac3")
        || line.contains("aac")
        || line.contains("aist#")
    {
        "audio"
    } else if line.contains("video") || line.contains("h264") || line.contains("hevc") {
        "video"
    } else if line.contains("http") || line.contains("input/output") {
        "io"
    } else {
        "other"
    }
}

// Keep draining stderr even on a noisy source, but never store raw messages
// which can contain source paths or private proxy URLs.
async fn diagnostics(
    mut stderr: tokio::process::ChildStderr,
    playout: String,
    job: String,
    out: mpsc::Sender<Report>,
) {
    let mut reported = std::collections::HashSet::new();
    let mut buffer = [0; 4096];
    let mut line = Vec::new();
    while let Ok(n) = stderr.read(&mut buffer).await {
        for &byte in &buffer[..n] {
            if byte == b'\n' {
                let class = error_class(&String::from_utf8_lossy(&line).to_ascii_lowercase());
                if reported.insert(class)
                    && out
                        .try_send(Report {
                            job: job.clone(),
                            diagnostic: class.into(),
                            ..Default::default()
                        })
                        .is_err()
                {
                    tracing::warn!("Dropped FFmpeg diagnostic");
                }
                playback::record(&playout, &job, "ffmpeg_error", json!({"class":class}));
                line.clear();
            } else if line.len() < 4096 {
                line.push(byte);
            }
        }
        if n == 0 {
            break;
        }
    }
}

pub async fn run(
    mut client: Client,
    d: Device,
    cmd: Command,
    root: Option<PathBuf>,
    window: watch::Receiver<f64>,
    out: mpsc::Sender<Report>,
) -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let mut c = ffmpeg();
    c.current_dir(dir);
    let _proxy;
    let accelerated = !cmd.copy_video && d.hardware_filters(&cmd.decode, cmd.hdr);
    device_input(&mut c, &d, accelerated);
    if cmd.copy_video {
        c.arg("-noaccurate_seek");
    }
    c.args([
        "-ss",
        &cmd.offset.to_string(),
        "-format_whitelist",
        kino_media::FORMATS,
    ]);
    let (input, protocols) = if let Some(root) = root {
        let root = root.canonicalize()?;
        let path = root.join(&cmd.source).canonicalize()?;
        ensure!(
            path.starts_with(&root) && path.is_file() && path.metadata()?.len() == cmd.size,
            "Shared media mismatch"
        );
        (path, "file")
    } else {
        let (task, url) = proxy(client.clone(), cmd.job.clone(), cmd.size).await?;
        _proxy = task;
        (PathBuf::from(url), "tcp,http")
    };
    let seeking = cmd.copy_video && cmd.offset > 0.;
    let mut preroll = 0.;
    if seeking {
        let start = keyframe(&cmd, &input, protocols).await?;
        preroll = cmd.offset - start;
        out.send(Report {
            job: cmd.job.clone(),
            keyframe: Some(start),
            ..Default::default()
        })
        .await?;
    }
    c.args(["-protocol_whitelist", protocols, "-i"]).arg(input);
    c.args(["-map", &format!("0:{}", cmd.video_index)]);
    if cmd.audio_index != u32::MAX {
        c.args(["-map", &format!("0:{}", cmd.audio_index)]);
    }
    if cmd.copy_video {
        c.args(["-c:v", "copy"]);
    } else {
        let mut filters = Vec::new();
        if cmd.hdr {
            filters.push(TONEMAP.to_string());
        }
        if accelerated {
            filters.push(scaler(&d.kind, cmd.height));
        } else {
            filters.push(format!(
                "scale=-2:{},format={}",
                cmd.height,
                if d.kind == "QSV" { "nv12" } else { "yuv420p" }
            ));
        }
        c.args([
            "-vf",
            &filters.join(","),
            "-force_key_frames",
            "expr:gte(t,n_forced*4)",
            "-b:v",
            &format!("{}k", cmd.kbps),
            "-maxrate",
            &format!("{}k", cmd.kbps),
            "-bufsize",
            &format!("{}k", cmd.kbps * 2),
        ]);
        device_output(&mut c, &d, "h264");
    }
    if cmd.copy_audio {
        if !cmd.copy_video && cmd.audio_index != u32::MAX {
            // Accurate video seeks discard pre-roll. Drop matching early AAC packets too.
            c.args(["-copypriorss:a", "0"]);
        }
        c.args(["-c:a", "copy"]);
    } else {
        c.args(["-c:a", "aac", "-ac", "2", "-b:a", "160k"]);
    }
    c.args([
        "-sn",
        "-map_metadata",
        "-1",
        "-f",
        "hls",
        "-hls_time",
        "4",
        "-hls_segment_type",
        "fmp4",
        "-hls_flags",
        "temp_file",
        "-hls_playlist_type",
        "event",
        "-hls_segment_filename",
        "part%d.m4s",
        "index.m3u8",
    ]);
    let mut child = c.stderr(std::process::Stdio::piped()).spawn()?;
    playback::record(
        &cmd.playout,
        &cmd.job,
        "ffmpeg_start",
        json!({"accelerated":accelerated}),
    );
    tokio::spawn(diagnostics(
        child.stderr.take().unwrap(),
        cmd.playout.clone(),
        cmd.job.clone(),
        out.clone(),
    ));
    let mut count = 0;
    let mut last = String::new();
    let mut first_segment = None;
    let mut stopped = false;
    let mut tick = time::Instant::now();
    let mut prev = 0.0;
    loop {
        time::sleep(Duration::from_millis(120)).await;
        let status = child.try_wait()?;
        if let Some(s) = status {
            playback::record(
                &cmd.playout,
                &cmd.job,
                "ffmpeg_exit",
                json!({"code":s.code()}),
            );
            ensure!(s.success(), "FFmpeg exited with {s}");
        }
        if let Ok(index) = fs::read_to_string(dir.join("index.m3u8")).await {
            let seconds = index
                .lines()
                .filter_map(|s| {
                    s.strip_prefix("#EXTINF:")?
                        .split(',')
                        .next()?
                        .parse::<f64>()
                        .ok()
                })
                .sum::<f64>();
            let pause = seconds >= *window.borrow() && status.is_none();
            if stopped != pause
                && let Some(pid) = child.id()
            {
                // Pause the producer while the viewer is behind the encode window.
                unsafe {
                    libc::kill(
                        pid as i32,
                        if pause { libc::SIGSTOP } else { libc::SIGCONT },
                    );
                }
                playback::record(
                    &cmd.playout,
                    &cmd.job,
                    if pause {
                        "window_full"
                    } else {
                        "window_resumed"
                    },
                    json!({"seconds":seconds}),
                );
                stopped = pause;
                if !pause {
                    tick = time::Instant::now();
                }
            }
            if index != last {
                let produced = time::Instant::now();
                let first = first_segment.get_or_insert(produced);
                if count == 0 {
                    upload(&mut client, dir, &cmd.job, "init.mp4").await?;
                }
                let total = index.lines().filter(|s| s.ends_with(".m4s")).count();
                while count < total {
                    let file = format!("part{count}.m4s");
                    upload(&mut client, dir, &cmd.job, &file).await?;
                    fs::remove_file(dir.join(file)).await?;
                    count += 1;
                }
                // Upload segments immediately. Briefly hold only the first
                // manifest, never a finished or window-limited stream.
                if seeking
                    && last.is_empty()
                    && status.is_none()
                    && !stopped
                    && !seek_playlist_ready(&index, seconds, preroll)
                    && first.elapsed() < Duration::from_millis(800)
                {
                    continue;
                }
                fs::write(dir.join("published.m3u8"), &index).await?;
                upload(&mut client, dir, &cmd.job, "published.m3u8").await?;
                let speed = (seconds - prev) / (produced - tick).as_secs_f64().max(0.01);
                playback::record(
                    &cmd.playout,
                    &cmd.job,
                    "published",
                    json!({"segments":count,"seconds":seconds,"speed":speed}),
                );
                prev = seconds;
                tick = produced;
                out.send(Report {
                    job: cmd.job.clone(),
                    state: "running".into(),
                    seconds,
                    speed,
                    ..Default::default()
                })
                .await?;
                last = index;
            }
        }
        if status.is_some() {
            ensure!(count > 0, "No segments produced");
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_ffmpeg_messages_without_forwarding_paths() {
        assert_eq!(
            error_class("cuda_error_out_of_memory: out of memory"),
            "cuda_memory"
        );
        assert_eq!(error_class("[ac3 @ 0x123] frame decode failed"), "audio");
        assert_eq!(error_class("non-monotonic dts"), "timestamp");
        assert_eq!(error_class("http://private/credentials"), "io");
    }
    #[test]
    fn first_playlist_covers_a_refresh_after_skipping_to_the_target() {
        let playlist = "#EXTM3U\n#EXT-X-TARGETDURATION:5\n";
        assert!(!seek_playlist_ready(playlist, 4.546, 3.54));
        assert!(seek_playlist_ready(playlist, 9.676, 3.54));
        assert!(!seek_playlist_ready(playlist, 9.676, 5.));
        assert!(seek_playlist_ready("#EXT-X-ENDLIST\n", 4.546, 3.54));
    }
}
