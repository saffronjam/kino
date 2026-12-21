use super::*;
use kino_core::{Device, GpuUsage, Inventory};
use tokio::task::JoinSet;

pub fn encoder(kind: &str, codec: &str) -> String {
    let base = if codec == "hevc10" { "hevc" } else { codec };
    match kind {
        "NVENC" => format!("{base}_nvenc"),
        "QSV" => format!("{base}_qsv"),
        _ => match base {
            "h264" => "libx264",
            "hevc" => "libx265",
            "av1" => "libaom-av1",
            "vp9" => "libvpx-vp9",
            s => s,
        }
        .into(),
    }
}
pub fn device_input(c: &mut Command, d: &Device, hw: bool) {
    match d.kind.as_str() {
        "QSV" => {
            c.args(["-qsv_device", &d.locator]);
            if hw {
                c.args(["-hwaccel", "qsv", "-hwaccel_output_format", "qsv"]);
            }
        }
        "NVENC" if hw => {
            c.args([
                "-hwaccel",
                "cuda",
                "-hwaccel_device",
                &d.locator,
                "-hwaccel_output_format",
                "cuda",
            ]);
        }
        _ => {}
    }
}
pub fn device_output(c: &mut Command, d: &Device, codec: &str) {
    c.args(["-c:v", &encoder(&d.kind, codec), "-threads", "4"]);
    if d.kind == "NVENC" {
        c.args(["-gpu", &d.locator]);
    }
    if d.kind == "CPU" {
        match codec {
            "hevc" | "hevc10" => {
                c.args(["-x265-params", "pools=1", "-preset", "ultrafast"]);
            }
            "h264" => {
                c.args(["-preset", "veryfast"]);
            }
            "av1" => {
                c.args(["-cpu-used", "8"]);
            }
            _ => {}
        }
    }
}
async fn nv(fields: &str) -> Vec<Vec<String>> {
    let mut c = Command::new("nvidia-smi");
    c.args([
        format!("--query-gpu=uuid,{fields}"),
        "--format=csv,noheader,nounits".into(),
    ]);
    let out = run(&mut c, 4).await.unwrap_or_default();
    String::from_utf8_lossy(&out)
        .lines()
        .map(|l| l.split(',').map(|s| s.trim().into()).collect())
        .filter(|v: &Vec<_>| v.len() == 3)
        .collect()
}
pub async fn gpu() -> Vec<GpuUsage> {
    nv("utilization.encoder,utilization.decoder")
        .await
        .into_iter()
        .map(|v| GpuUsage {
            id: v[0].clone(),
            encode: v[1].parse().ok(),
            decode: v[2].parse().ok(),
        })
        .collect()
}
fn sample(c: &mut Command) {
    c.args([
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x384:rate=24",
        "-frames:v",
        "3",
    ]);
}
pub fn scaler(kind: &str, height: u32) -> String {
    match kind {
        "NVENC" => format!("scale_cuda=-2:{height}:format=nv12"),
        "QSV" => format!("scale_qsv=w=trunc(iw*{height}/ih/2)*2:h={height}:format=nv12"),
        _ => format!("scale=-2:{height},format=yuv420p"),
    }
}
async fn test(mut d: Device, dir: std::path::PathBuf) -> Device {
    for codec in ["h264", "hevc", "hevc10", "vp9", "av1", "mpeg2video"] {
        let mut c = ffmpeg();
        device_input(&mut c, &d, false);
        sample(&mut c);
        let fmt = if codec == "hevc10" {
            if d.kind == "CPU" {
                "yuv420p10le"
            } else {
                "p010le"
            }
        } else if d.kind == "QSV" {
            "nv12"
        } else {
            "yuv420p"
        };
        c.args(["-vf", &format!("scale=512:320,format={fmt}")]);
        device_output(&mut c, &d, codec);
        let file = dir.join(format!("{codec}.mkv"));
        if d.kind == "CPU" {
            c.arg(&file);
        } else {
            c.args(["-f", "null", "-"]);
        }
        match run(&mut c, 12).await {
            Ok(_) => {
                d.encode.push(codec.into());
                if codec == "h264" {
                    d.scaling = true;
                }
            }
            Err(e) => d.issues.push(format!(
                "{codec} encode: {}",
                e.to_string().lines().next().unwrap_or("unavailable")
            )),
        }
        let mut c = ffmpeg();
        device_input(&mut c, &d, true);
        c.arg("-i")
            .arg(file)
            .args(["-frames:v", "2", "-f", "null", "-"]);
        if run(&mut c, 10).await.is_ok() {
            d.decode.push(codec.into());
        }
    }
    if d.kind != "CPU" && d.scaling {
        let mut c = ffmpeg();
        device_input(&mut c, &d, true);
        c.arg("-i").arg(dir.join("h264.mkv")).args([
            "-vf",
            &scaler(&d.kind, 240),
            "-frames:v",
            "2",
        ]);
        device_output(&mut c, &d, "h264");
        c.args(["-f", "null", "-"]);
        d.hardware_scale = run(&mut c, 20).await.is_ok();
        if !d.hardware_scale {
            d.issues
                .push("Device scaling unavailable. Using software filters.".into());
        }
    }
    d
}
pub const TONEMAP: &str = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";
pub async fn inventory(name: String) -> Result<Inventory> {
    let version = run(ffmpeg().arg("-version"), 6).await?;
    let mut result = Inventory {
        name,
        ffmpeg: String::from_utf8_lossy(&version)
            .lines()
            .next()
            .unwrap_or_default()
            .into(),
        ..Default::default()
    };
    let dir = tempfile::tempdir()?;
    let cpu = test(
        Device {
            id: "cpu".into(),
            name: "Software".into(),
            kind: "CPU".into(),
            ..Default::default()
        },
        dir.path().into(),
    )
    .await;
    let mut jobs = JoinSet::new();
    for v in nv("index,name").await {
        jobs.spawn(test(
            Device {
                id: v[0].clone(),
                locator: v[1].clone(),
                name: v[2].clone(),
                kind: "NVENC".into(),
                ..Default::default()
            },
            dir.path().into(),
        ));
    }
    if let Ok(files) = std::fs::read_dir("/dev/dri") {
        for file in files.flatten() {
            let name = file.file_name().to_string_lossy().to_string();
            if name.starts_with("renderD")
                && std::fs::read_to_string(format!("/sys/class/drm/{name}/device/vendor"))
                    .unwrap_or_default()
                    .trim()
                    == "0x8086"
            {
                let id = std::fs::canonicalize(format!("/sys/class/drm/{name}/device"))?
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .to_string();
                jobs.spawn(test(
                    Device {
                        id,
                        name: format!("Intel Quick Sync · {name}"),
                        kind: "QSV".into(),
                        locator: file.path().display().to_string(),
                        ..Default::default()
                    },
                    dir.path().into(),
                ));
            }
        }
    }
    while let Some(d) = jobs.join_next().await {
        result.devices.push(d?);
    }
    result.devices.push(cpu);
    result.audio = run(
        ffmpeg().args([
            "-f", "lavfi", "-i", "anullsrc", "-t", "0.1", "-c:a", "aac", "-f", "null", "-",
        ]),
        6,
    )
    .await
    .is_ok();
    let mut c = ffmpeg();
    sample(&mut c);
    c.args([
        "-vf",
        &format!(
            "setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc,{TONEMAP}"
        ),
        "-f",
        "null",
        "-",
    ]);
    result.hdr = run(&mut c, 8).await.is_ok();
    Ok(result)
}
