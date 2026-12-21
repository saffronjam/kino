use super::*;
use axum::body::Body;
use futures::TryStreamExt;
use kino_media::Media;
use kino_protocol::{Command, command::Action};
use serde::Serialize;
use std::collections::BTreeMap;
use tokio::{sync::mpsc, time};
use tower::ServiceExt;
use tower_http::services::ServeFile;
mod rpc;
#[cfg(test)]
mod tests;
pub use rpc::{Rpc, enroll};

pub struct Worker {
    pub inventory: Inventory,
    pub policy: Policy,
    pub send: mpsc::Sender<std::result::Result<Command, tonic::Status>>,
    pub last: i64,
    pub usage: Usage,
    connection: String,
}
#[derive(Default)]
pub struct Pool {
    pub workers: BTreeMap<String, Worker>,
    pub sessions: BTreeMap<String, Session>,
    turn: usize,
}
#[derive(Clone, Serialize, Default)]
pub struct Session {
    pub id: String,
    pub job: String,
    pub worker: String,
    pub device: String,
    pub name: String,
    pub media: String,
    pub title: String,
    pub mode: String,
    pub quality: String,
    pub reason: String,
    pub state: String,
    pub error: String,
    pub speed: f64,
    pub seconds: f64,
    pub buffer: f64,
    pub position: f64,
    pub duration: f64,
    pub bytes: u64,
    pub source_bytes: u64,
    pub opened: i64,
    pub last: i64,
    #[serde(skip)]
    pub user: String,
    #[serde(skip)]
    login: String,
    #[serde(skip)]
    cmd: Command,
    #[serde(skip)]
    attempts: Vec<(String, String)>,
    #[serde(skip)]
    last_output: i64,
}
impl Session {
    fn view(&self) -> Value {
        let file = if self.worker.is_empty() {
            "original"
        } else {
            "index.m3u8"
        };
        json!({"stream":self,"url":format!("/api/stream/{}/{}/{file}",self.id,self.job),"offset":self.cmd.offset,"height":self.cmd.height,"kbps":self.cmd.kbps})
    }
    fn working(&self) -> bool {
        matches!(self.state.as_str(), "starting" | "running") && !self.worker.is_empty()
    }
}
impl Pool {
    fn choose(&self, s: &Session, cfg: &Settings) -> Option<(String, String, String)> {
        let active: Vec<_> = self
            .sessions
            .values()
            .filter(|x| x.working() && x.id != s.id)
            .collect();
        if active.len() >= cfg.streams as usize {
            return None;
        }
        let mut candidates = Vec::new();
        for (wid, w) in &self.workers {
            let p = &w.policy;
            let used = active.iter().filter(|x| x.worker == *wid).count() as u32;
            if !p.accepting
                || now() - w.last > 15
                || used >= p.limit
                || (!s.cmd.copy_audio && !w.inventory.audio)
                || (s.cmd.hdr && !w.inventory.hdr)
            {
                continue;
            }
            for d in &w.inventory.devices {
                let Some(rule) = p.devices.get(&d.id) else {
                    continue;
                };
                if !rule.enabled || s.attempts.contains(&(wid.clone(), d.id.clone())) {
                    continue;
                }
                if !s.cmd.copy_video
                    && (!d.encode.iter().any(|e| e == "h264")
                        || !d.scaling
                        || rule
                            .disabled
                            .iter()
                            .any(|c| c == "h264" || c == &s.cmd.decode))
                {
                    continue;
                }
                let count = active
                    .iter()
                    .filter(|x| x.worker == *wid && x.device == d.id)
                    .count() as u32;
                if count >= rule.limit {
                    continue;
                }
                let index = cfg.order.iter().position(|k| k == &d.kind).unwrap_or(3);
                let pressure = (count * 1000 / rule.limit).max(used * 1000 / p.limit);
                candidates.push(((std::cmp::Reverse(p.priority), index, pressure), wid, d));
            }
        }
        candidates.sort_by_key(|x| x.0);
        let best = candidates.first()?.0;
        let ties = candidates.iter().take_while(|x| x.0 == best).count();
        let (_, wid, d) = candidates[self.turn % ties];
        let w = &self.workers[wid];
        Some((
            wid.clone(),
            d.id.clone(),
            format!(
                "{} · {} · priority {} · {}% occupied",
                w.inventory.name,
                d.kind,
                w.policy.priority,
                best.2 / 10
            ),
        ))
    }
    fn assign(&mut self, s: &mut Session, cfg: &Settings) -> bool {
        let Some((worker, device, reason)) = self.choose(s, cfg) else {
            return false;
        };
        self.turn = self.turn.wrapping_add(1);
        s.worker = worker;
        s.device = device;
        s.reason = reason;
        s.job = id();
        s.cmd.job = s.job.clone();
        s.cmd.device = s.device.clone();
        s.cmd.offset = s.position;
        s.cmd.until = cfg.ahead as f64;
        s.state = "starting".into();
        s.last_output = now();
        s.seconds = 0.;
        s.buffer = 0.;
        s.speed = 0.;
        s.error.clear();
        self.workers[&s.worker]
            .send
            .try_send(Ok(s.cmd.clone()))
            .is_ok()
    }
    fn stop(&self, s: &Session) {
        if let Some(w) = self.workers.get(&s.worker) {
            let _ = w.send.try_send(Ok(Command {
                job: s.job.clone(),
                action: Action::Cancel.into(),
                ..Default::default()
            }));
        }
    }
    pub fn disconnect(&mut self, id: &str) {
        self.workers.remove(id);
        for s in self
            .sessions
            .values_mut()
            .filter(|s| s.worker == id && s.working())
        {
            s.state = "failed".into();
            s.error = "Worker disconnected".into();
        }
    }
}
pub async fn play(State(a): State<App>, h: HeaderMap, Json(v): Json<Value>) -> Result<Json<Value>> {
    let user = auth::user(&a, &h).await?;
    let media = field(&v, "media");
    let (path, size, info): (String, i64, String) =
        sqlx::query_as("SELECT path,size,info FROM media WHERE id=? AND available=1")
            .bind(media)
            .fetch_optional(&a.db)
            .await?
            .ok_or(Error::Bad("File unavailable"))?;
    let m: Media = serde_json::from_str(&info)?;
    require(m.duration > 0., "No playable video")?;
    let audio = m
        .audio
        .get(v["audio"].as_u64().unwrap_or_default() as usize);
    let position = v["position"]
        .as_f64()
        .unwrap_or_default()
        .clamp(0., (m.duration - 0.1).max(0.));
    let make = |height: u32, kbps: u32, copy_video: bool, copy_audio: bool| Command {
        source: path.clone(),
        size: size as u64,
        height: height.max(2) & !1,
        kbps,
        copy_video,
        copy_audio,
        video_index: m.video_index,
        audio_index: audio.map_or(u32::MAX, |a| a.index),
        decode: m.video.clone(),
        hdr: m.hdr && !copy_video,
        ..Default::default()
    };
    let mut s = Session {
        id: id(),
        job: id(),
        worker: String::new(),
        device: String::new(),
        name: user.name,
        media: media.into(),
        title: m.title.clone(),
        user: user.id,
        login: user.session,
        mode: String::new(),
        quality: String::new(),
        reason: String::new(),
        state: "running".into(),
        error: String::new(),
        speed: 0.,
        seconds: 0.,
        buffer: 0.,
        position,
        duration: m.duration,
        bytes: 0,
        source_bytes: 0,
        opened: now(),
        last: now(),
        last_output: now(),
        attempts: vec![],
        cmd: make(m.height, (m.bitrate / 1000).min(100000) as u32, true, true),
    };
    let cfg = a.settings.read().await.clone();
    let mut pool = a.pool.lock().await;
    let previous = field(&v, "previous");
    if pool
        .sessions
        .get(previous)
        .is_some_and(|x| x.login == s.login)
    {
        s.id = previous.to_owned();
    }
    let mut options = vec![];
    let mut plans = Vec::new();
    if v["direct"] == true && s.cmd.audio_index == m.audio.first().map_or(u32::MAX, |t| t.index) {
        plans.push(("Original", "Direct play", s.cmd.clone()));
    }
    if v["hls"] == true {
        let audio_copy = audio.is_none_or(|t| t.codec == "aac" && t.channels <= 2);
        if m.video == "h264"
            && !m.hdr
            && m.height <= v["maxHeight"].as_u64().unwrap_or(2160) as u32
            && v["forceTranscode"] != true
        {
            plans.push((
                "Original",
                if audio_copy {
                    "Remux"
                } else {
                    "Audio transcode"
                },
                make(m.height, s.cmd.kbps, true, audio_copy),
            ));
        }
        for (height, kbps, name) in [
            (2160, 25000, "2160p"),
            (1080, 10000, "1080p"),
            (720, 4000, "720p"),
            (480, 1500, "480p"),
        ] {
            if height <= m.height && height <= v["maxHeight"].as_u64().unwrap_or(2160) as u32 {
                plans.push((name, "Transcode", make(height, kbps, false, audio_copy)));
            }
        }
        if m.height < 480 && m.height <= v["maxHeight"].as_u64().unwrap_or(2160) as u32 {
            plans.push((
                "Source size",
                "Transcode",
                make(m.height, 1000, false, audio_copy),
            ));
        }
    }
    let requested = field(&v, "quality");
    let mut chosen = None;
    for (name, mode, cmd) in plans {
        s.cmd = cmd.clone();
        if mode != "Direct play" && pool.choose(&s, &cfg).is_none() {
            continue;
        }
        if !options.contains(&name) {
            options.push(name);
        }
        if chosen.is_none() && (requested == "Auto" || requested == name) {
            chosen = Some((name, mode, cmd));
        }
    }
    if v["inspect"] == true {
        return Ok(Json(json!({"options":options})));
    }
    let (name, mode, cmd) = chosen.ok_or(Error::Bad(
        "No compatible stream. Check the browser, worker capacity and enabled encoders.",
    ))?;
    if let Some(old) = pool.sessions.remove(&s.id) {
        pool.stop(&old);
        cleanup(&a, &old.job);
        // A distinct session ID prevents late heartbeats from stopping a replacement.
        s.id = id();
    }
    s.mode = mode.into();
    s.quality = name.into();
    s.cmd = cmd;
    if mode != "Direct play" {
        require(pool.assign(&mut s, &cfg), "Worker unavailable")?;
    } else {
        s.reason = "The browser supports the original file".into();
    }
    let mut view = s.view();
    view["options"] = json!(options);
    pool.sessions.insert(s.id.clone(), s);
    Ok(Json(view))
}
fn cleanup(a: &App, job: &str) {
    let path = a.dir.join("streams").join(job);
    tokio::spawn(async move {
        let _ = tokio::fs::remove_dir_all(path).await;
    });
}
pub async fn heartbeat(
    State(a): State<App>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let u = auth::user(&a, &h).await?;
    let sid = field(&v, "id");
    let mut pool = a.pool.lock().await;
    let s = pool
        .sessions
        .get_mut(sid)
        .filter(|s| s.login == u.session)
        .ok_or(Error::Bad("Playback session expired"))?;
    s.last = now();
    s.position = v["position"]
        .as_f64()
        .unwrap_or(s.position)
        .clamp(0., s.duration);
    s.buffer = (s.seconds + s.cmd.offset - s.position).max(0.);
    let s = s.clone();
    if v["stop"] == true {
        pool.sessions.remove(sid);
        pool.stop(&s);
        cleanup(&a, &s.job);
    } else if let Some(w) = pool.workers.get(&s.worker) {
        let _ = w.send.try_send(Ok(Command {
            job: s.job.clone(),
            action: Action::Window.into(),
            until: s.position - s.cmd.offset + a.settings.read().await.ahead as f64,
            ..Default::default()
        }));
    }
    drop(pool);
    let pos = if s.duration - s.position <= 1.0 {
        0.
    } else {
        s.position
    };
    sqlx::query("INSERT INTO progress VALUES(?,?,?,unixepoch()) ON CONFLICT(user,media) DO UPDATE SET position=excluded.position,updated=excluded.updated").bind(&s.user).bind(&s.media).bind(pos).execute(&a.db).await?;
    Ok(Json(s.view()))
}
pub async fn source(a: &App, path: &str) -> anyhow::Result<PathBuf> {
    let file = tokio::fs::canonicalize(a.media.join(path)).await?;
    anyhow::ensure!(
        file.starts_with(&a.media) && file.is_file(),
        "Invalid media path"
    );
    Ok(file)
}
pub fn output(file: &str) -> bool {
    matches!(file, "init.mp4" | "index.m3u8")
        || file
            .strip_prefix("part")
            .and_then(|f| f.strip_suffix(".m4s"))
            .is_some_and(|n| !n.is_empty() && n.len() < 10 && n.bytes().all(|b| b.is_ascii_digit()))
}
pub async fn serve(
    State(a): State<App>,
    Param((sid, job, file)): Param<(String, String, String)>,
    req: Request,
) -> Result<Response> {
    let u = auth::user(&a, req.headers()).await?;
    let s = a
        .pool
        .lock()
        .await
        .sessions
        .get(&sid)
        .filter(|s| s.login == u.session && s.job == job)
        .cloned()
        .ok_or(Error::Denied)?;
    let path = if s.worker.is_empty() {
        require(file == "original", "Invalid stream")?;
        source(&a, &s.cmd.source).await?
    } else {
        require(output(&file), "Unknown segment")?;
        let path = a.dir.join("streams").join(&job).join(&file);
        if file == "index.m3u8" {
            for _ in 0..200 {
                if path.exists() {
                    break;
                }
                time::sleep(Duration::from_millis(100)).await;
            }
        }
        path
    };
    let mut res = ServeFile::new(path).oneshot(req).await.unwrap();
    let mime = match file.as_str() {
        "index.m3u8" => "application/vnd.apple.mpegurl",
        "init.mp4" => "video/mp4",
        "original" => "",
        _ => "video/iso.segment",
    };
    if !mime.is_empty() {
        res.headers_mut()
            .insert("content-type", mime.parse().unwrap());
    }
    let (parts, body) = res.into_parts();
    let mut stream = Body::new(body).into_data_stream();
    let bytes = async_stream::stream! {
        while let Some(value) = stream.try_next().await.transpose() {
            if let Ok(b) = &value {
                let mut p = a.pool.lock().await;
                let Some(s) = p.sessions.get_mut(&sid).filter(|s| s.job == job) else { break; };
                s.bytes += b.len() as u64;
            }
            yield value;
        }
    };
    Ok(Response::from_parts(parts, Body::from_stream(bytes)))
}
pub async fn maintenance(a: App) {
    let mut monitor = Monitor::start();
    loop {
        time::sleep(Duration::from_secs(2)).await;
        *a.usage.write().await = monitor.sample();
        let cfg = a.settings.read().await.clone();
        let mut pool = a.pool.lock().await;
        let dead: Vec<_> = pool
            .workers
            .iter()
            .filter(|(_, w)| now() - w.last > 18)
            .map(|(k, _)| k.clone())
            .collect();
        for id in dead {
            pool.disconnect(&id);
        }
        let ids: Vec<_> = pool.sessions.keys().cloned().collect();
        for key in ids {
            let mut s = pool.sessions.remove(&key).unwrap();
            if now() - s.last > 35 {
                pool.stop(&s);
                cleanup(&a, &s.job);
                continue;
            }
            if s.working()
                && now() - s.last_output > 45
                && s.seconds < s.position - s.cmd.offset + cfg.ahead as f64 - 4.
            {
                s.state = "failed".into();
                s.error = "Worker timed out".into();
            }
            if s.state == "failed" {
                pool.stop(&s);
                cleanup(&a, &s.job);
                s.attempts.push((s.worker.clone(), s.device.clone()));
                if !pool.assign(&mut s, &cfg) {
                    s.state = "error".into();
                }
            }
            pool.sessions.insert(key, s);
        }
    }
}
