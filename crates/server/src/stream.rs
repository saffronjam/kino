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
mod diagnostics;
mod rpc;
#[cfg(test)]
mod tests;
pub use rpc::{Rpc, enroll};

pub struct Worker {
    pub inventory: Inventory,
    pub probing: bool,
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
    closed: std::collections::VecDeque<diagnostics::Closed>,
}
#[derive(Clone, Serialize, Default)]
pub struct Pipeline {
    decision: String,
    container: String,
    video: String,
    height: u32,
    hdr: bool,
    audio: String,
    channels: u32,
    copy_audio: bool,
    copy_video: bool,
    output_height: u32,
    video_kbps: u32,
    worker_name: String,
    shared: bool,
    encoder: String,
    filters: String,
}
impl Pipeline {
    fn plan(
        m: &Media,
        audio: Option<&kino_media::Track>,
        cmd: &Command,
        mode: &str,
        request: &Value,
    ) -> Self {
        let decision = match mode {
            "Direct play" => "Your browser can play the original file.",
            "Audio transcode" => {
                "Kino keeps the original video and converts the selected audio to stereo AAC."
            }
            "Remux" if request["audio"].as_u64().unwrap_or(0) > 0 => {
                "Kino repackages the selected audio track with the original video."
            }
            "Remux" => "Kino repackages the original tracks for browser playback.",
            _ if request["forceTranscode"] == true => {
                "The browser could not decode the original stream."
            }
            _ if field(request, "quality") != "Auto" => {
                "Kino is encoding at the selected resolution and bitrate."
            }
            _ if m.hdr => "Kino converts HDR to SDR for browser playback.",
            _ if m.height as u64 > request["maxHeight"].as_u64().unwrap_or(2160) => {
                "The source exceeds the resolution reported by your browser."
            }
            _ => "Kino converts the video to H.264 for browser playback.",
        };
        Self {
            decision: decision.into(),
            container: m.container.clone(),
            video: m.video.clone(),
            height: m.height,
            hdr: m.hdr,
            audio: audio.map(|t| t.codec.clone()).unwrap_or_default(),
            channels: audio.map_or(0, |t| t.channels),
            copy_audio: cmd.copy_audio,
            copy_video: cmd.copy_video,
            output_height: if cmd.copy_video { m.height } else { cmd.height },
            video_kbps: if cmd.copy_video { 0 } else { cmd.kbps },
            ..Default::default()
        }
    }
    fn assign(&mut self, inv: &Inventory, d: &Device) {
        self.worker_name = inv.name.clone();
        self.shared = inv.shared;
        if !self.copy_video {
            self.encoder = kino_media::probe::encoder(&d.kind, "h264");
            self.filters = if d.hardware_filters(&self.video, self.hdr) {
                if d.kind == "NVENC" { "CUDA" } else { "QSV" }
            } else {
                "CPU"
            }
            .into();
        }
    }
}
#[derive(Clone, Serialize, Default)]
pub struct Session {
    pub playout: String,
    #[serde(skip)]
    player: String,
    #[serde(skip)]
    generation: i64,
    #[serde(skip)]
    history: history::Recorder,
    #[serde(skip)]
    paused: bool,
    #[serde(skip)]
    handed_off: bool,
    pub id: String,
    pub job: String,
    pub worker: String,
    pub device: String,
    pub name: String,
    pub media: String,
    pub cover: Option<String>,
    pub title: String,
    pub mode: String,
    pub pipeline: Pipeline,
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
    pub upload_bytes: u64,
    pub opened: i64,
    pub last: i64,
    #[serde(skip)]
    pub user: String,
    #[serde(skip)]
    login: String,
    #[serde(skip)]
    media_grant: Option<String>,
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
        let base = self.media_grant.as_ref().map_or_else(
            || "/api/stream".to_owned(),
            |grant| format!("/api/tv/media/{grant}"),
        );
        json!({"stream":self,"url":format!("{base}/{}/{}/{file}",self.id,self.job),"offset":self.cmd.offset,"height":self.cmd.height,"kbps":self.cmd.kbps})
    }
    pub(super) fn working(&self) -> bool {
        matches!(self.state.as_str(), "starting" | "running") && !self.worker.is_empty()
    }
}
impl Pool {
    fn choose(&self, s: &Session, cfg: &Settings) -> Option<(String, &Device, String)> {
        let active: Vec<_> = self
            .sessions
            .values()
            .filter(|x| {
                x.working()
                    && x.id != s.id
                    && !(x.paused && x.playout == s.playout && x.player != s.player)
            })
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
            d,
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
        s.pipeline.assign(&self.workers[&worker].inventory, device);
        s.device = device.id.clone();
        self.turn = self.turn.wrapping_add(1);
        s.worker = worker;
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
        s.log("assign", json!({"worker":s.worker,"worker_name":s.pipeline.worker_name,"mode":s.mode,"quality":s.quality,"codec":s.pipeline.audio,"channels":s.pipeline.channels,"output_height":s.pipeline.output_height,"encoder":s.pipeline.encoder,"offset":s.cmd.offset,"shared":s.pipeline.shared,"video":s.pipeline.video,"container":s.pipeline.container,"height":s.pipeline.height,"copy_audio":s.pipeline.copy_audio,"copy_video":s.pipeline.copy_video,"filters":s.pipeline.filters,"kbps":s.pipeline.video_kbps}));
        self.workers[&s.worker]
            .send
            .try_send(Ok(s.cmd.clone()))
            .is_ok()
    }
    fn stop(&self, s: &Session) {
        if let Some(w) = self.workers.get(&s.worker) {
            let _ = w.send.try_send(Ok(Command {
                job: s.job.clone(),
                playout: s.cmd.playout.clone(),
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
            s.log("worker_disconnected", json!({}));
            s.error = "Worker disconnected".into();
        }
    }
}
pub async fn play(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
    headers: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let user = viewer.user;
    let media = field(&v, "media");
    let (path, size, info): (String, i64, String) =
        sqlx::query_as("SELECT path,size,info FROM sourced_media WHERE id=? AND available=1")
            .bind(media)
            .fetch_optional(&a.db)
            .await?
            .ok_or(Error::Bad("File unavailable"))?;
    let m: Media = serde_json::from_str(&info)?;
    require(m.duration > 0., "No playable video")?;
    let audio = m
        .audio
        .get(v["audio"].as_u64().unwrap_or_default() as usize);
    require(
        audio.is_some() || m.audio.is_empty(),
        "Audio track unavailable",
    )?;
    let position = v["position"]
        .as_f64()
        .unwrap_or_default()
        .clamp(0., (m.duration - 0.1).max(0.));
    let player = diagnostics::player(&user.session, media, &v);
    let known: Option<(String, i64)> =
        sqlx::query_as("SELECT playout,started FROM player_sessions WHERE id=?")
            .bind(&player)
            .fetch_optional(&a.db)
            .await?;
    let saved: Option<String> = if position > 0. && v["resume"] == true {
        sqlx::query_scalar("SELECT playout FROM progress WHERE user=? AND media=? AND position>0 AND abs(position-?)<1 AND playout IS NOT NULL")
        .bind(&user.id).bind(media).bind(position).fetch_optional(&a.db).await?
    } else {
        None
    };
    let playout = id();
    let make = |height: u32, kbps: u32, copy_video: bool, copy_audio: bool| Command {
        playout: playout.clone(),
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
        player,
        generation: history::millis(),
        history: a.history.clone(),
        paused: false,
        handed_off: false,
        playout: playout.clone(),
        id: id(),
        job: id(),
        worker: String::new(),
        device: String::new(),
        name: user.name,
        media: media.into(),
        cover: m.cover.clone(),
        title: m.title.clone(),
        user: user.id,
        login: user.session,
        media_grant: viewer.tv.then(secret),
        mode: String::new(),
        pipeline: Pipeline::default(),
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
        upload_bytes: 0,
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
        if let Some(prior) = pool
            .sessions
            .get(previous)
            .filter(|x| x.media == s.media && !x.handed_off)
        {
            s.player.clone_from(&prior.player);
        }
    }
    // A suspended client may wake after another player has taken over.
    // Avoid reattaching it to a concurrently active viewing.
    let ongoing = pool
        .sessions
        .values()
        .find(|x| x.player == s.player && !x.handed_off)
        .map(|x| (x.playout.clone(), x.generation))
        .or_else(|| pool.recent_player(&s.player))
        .or(known);
    if let Some((pid, generation)) = ongoing {
        if pool
            .sessions
            .values()
            .any(|x| x.playout == pid && x.player != s.player && !x.paused && !x.handed_off)
        {
            // Derive a distinct player key for this branch. Its following
            // heartbeats refer to the new stream handle.
            s.player = id();
        } else {
            s.playout = pid;
            s.generation = generation;
        }
    } else if let Some(pid) = saved
        && !pool
            .sessions
            .values()
            .any(|x| x.playout == pid && !x.paused && !x.handed_off)
    {
        s.playout = pid;
    }
    s.cmd.playout.clone_from(&s.playout);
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
    // A replacement request flushes the previous player's pending events.
    // Attribute direct-play failures to the original job, before assigning a fallback.
    let reported = if let Some(prior) = pool.sessions.get(previous).filter(|prior| {
        prior.login == s.login && prior.player == s.player && prior.playout == s.playout
    }) {
        prior.client_events(&v);
        true
    } else {
        false
    };
    let mut label = m.title.clone();
    if let (Some(season), Some(ep)) = (m.season, m.episode) {
        label.push_str(&format!(" · S{season:02}E{ep:02}"));
    }
    if !m.episode_title.is_empty() {
        label.push_str(&format!(" · {}", m.episode_title))
    }
    s.history.record(&s.playout,&s.player,&s.job,s.position,"open",json!({"user":s.user,"media":media,"title":label,"device":diagnostics::device(viewer.tv,&headers),"duration":m.duration}));
    if chosen.is_none() {
        if !reported {
            s.client_events(&v);
        }
        s.log(
            "no_compatible_stream",
            json!({"media":media,"position":position,"tv":viewer.tv}),
        );
    }
    let (name, mode, mut cmd) = chosen.ok_or(Error::Bad(
        "No compatible stream. Check the browser, worker capacity and enabled encoders.",
    ))?;
    if let Some(old) = pool.sessions.remove(&s.id) {
        old.log("replaced", json!({"position":old.position}));
        pool.remember(&old);
        pool.stop(&old);
        cleanup(&a, &old.job);
        // A distinct session ID prevents late heartbeats from stopping a replacement.
        s.id = id();
    }
    // A handoff can use the paused decoder's slot even at capacity.
    let paused: Vec<_> = pool
        .sessions
        .values()
        .filter(|x| x.playout == s.playout && x.player != s.player && x.paused && !x.handed_off)
        .cloned()
        .collect();
    for other in paused {
        pool.stop(&other);
        other.log("handoff", json!({}));
        let old = pool.sessions.get_mut(&other.id).unwrap();
        old.handed_off = true;
        old.state = "stopped".into();
    }
    s.mode = mode.into();
    s.quality = name.into();
    s.pipeline = Pipeline::plan(&m, audio, &cmd, mode, &v);
    cmd.playout.clone_from(&s.playout);
    s.cmd = cmd;
    if mode != "Direct play" {
        if !pool.assign(&mut s, &cfg) {
            if !reported {
                s.client_events(&v);
            }
            s.log(
                "worker_unavailable",
                json!({"media":media,"position":position}),
            );
            return Err(Error::Bad("Worker unavailable"));
        }
    } else {
        s.reason = "The browser supports the original file".into();
    }
    let language = audio.map(|t| t.language.as_str()).filter(|lang| {
        matches!(lang.len(), 2 | 3) && lang.bytes().all(|c| c.is_ascii_alphabetic())
    });
    s.log(
        "play",
        json!({"media":media, "season":m.season, "episode":m.episode, "tmdb":m.tmdb,
        "tv":viewer.tv,"mode":mode,"quality":name,"auto":requested=="Auto","position":position,
        "video":m.video,"height":m.height,"audio":audio.map(|t|t.index),"codec":s.pipeline.audio,
        "language":language,"channels":s.pipeline.channels,"copy_audio":s.cmd.copy_audio,"output_height":s.cmd.height,
        "container":m.container,"worker_name":s.pipeline.worker_name,"kbps":s.cmd.kbps,"worker":s.worker,"encoder":s.pipeline.encoder}),
    );
    if !reported {
        s.client_events(&v);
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
pub async fn end_access(a: &App, user: &str, login: Option<&str>) {
    let mut pool = a.pool.lock().await;
    let ended: Vec<_> = pool
        .sessions
        .extract_if(.., |_, s| {
            s.user == user && login.is_none_or(|id| id == s.login)
        })
        .map(|(_, s)| s)
        .collect();
    for session in ended {
        session.log("access_ended", json!({}));
        pool.stop(&session);
        cleanup(a, &session.job);
    }
}
pub async fn heartbeat(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let u = viewer.user;
    let sid = field(&v, "id");
    let mut pool = a.pool.lock().await;
    let Some(s) = pool.sessions.get_mut(sid).filter(|s| s.login == u.session) else {
        pool.late_heartbeat(&u.session, &v);
        return Err(Error::Bad("Playback session expired"));
    };
    if s.handed_off {
        if v["stop"] == true {
            let old = pool.sessions.remove(sid).unwrap();
            pool.stop(&old);
            cleanup(&a, &old.job);
            return Ok(Json(json!({})));
        }
        let mut view = s.view();
        view["handedOff"] = json!(true);
        return Ok(Json(view));
    }
    s.last = now();
    if let Some(paused) = v["paused"].as_bool() {
        s.paused = paused;
    }
    s.position = v["position"]
        .as_f64()
        .unwrap_or(s.position)
        .clamp(0., s.duration);
    s.buffer = (s.seconds + s.cmd.offset - s.position).max(0.);
    s.client_events(&v);
    let finished = s.position > 0. && s.duration - s.position <= 1.0;
    s.log(
        if v["stop"] == true {
            "stop"
        } else {
            "heartbeat"
        },
        json!({
        "finished":finished,"position":s.position,"client_buffer":v["buffer"].as_f64(),"server_buffer":s.buffer,
        "speed":s.speed,"state":s.state,"bytes":s.bytes}),
    );
    let s = s.clone();
    if v["stop"] == true {
        pool.sessions.remove(sid);
        pool.remember(&s);
        pool.stop(&s);
        cleanup(&a, &s.job);
    } else if let Some(w) = pool.workers.get(&s.worker) {
        let _ = w.send.try_send(Ok(Command {
            job: s.job.clone(),
            playout: s.cmd.playout.clone(),
            action: Action::Window.into(),
            until: s.position - s.cmd.offset + a.settings.read().await.ahead as f64,
            ..Default::default()
        }));
    }
    drop(pool);
    let pos = if finished { 0. } else { s.position };
    // A paused player on another device can keep sending the same position.
    sqlx::query(
        "INSERT INTO progress(user,media,position,updated,watched,playout,generation) VALUES(?,?,?,unixepoch(),?,?,?)
         ON CONFLICT(user,media) DO UPDATE SET position=excluded.position, updated=excluded.updated,
         watched=progress.watched OR excluded.watched,playout=excluded.playout,generation=excluded.generation,
         dismissed=CASE WHEN progress.position=excluded.position THEN progress.dismissed ELSE 0 END WHERE excluded.generation>=progress.generation",
    )
    .bind(&s.user)
    .bind(&s.media)
    .bind(pos)
    .bind(finished)
    .bind((!finished).then_some(&s.playout))
    .bind(s.generation)
    .execute(&a.db)
    .await?;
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
    send_media(a, s, file, req).await
}
// A native video element cannot attach API authorization headers. Its random
// URL grants only this live stream and its relative HLS segments. It dies on
// stop, replacement, logout, or the normal missed-heartbeat timeout.
pub async fn tv_serve(
    State(a): State<App>,
    Param((grant, sid, job, file)): Param<(String, String, String, String)>,
    req: Request,
) -> Result<Response> {
    let s = a
        .pool
        .lock()
        .await
        .sessions
        .get(&sid)
        .filter(|s| s.job == job && s.media_grant.as_ref() == Some(&grant))
        .cloned()
        .ok_or(Error::Denied)?;
    send_media(a, s, file, req).await
}
async fn send_media(a: App, s: Session, file: String, req: Request) -> Result<Response> {
    let sid = s.id.clone();
    let job = s.job.clone();
    let path = if s.worker.is_empty() {
        require(file == "original", "Invalid stream")?;
        source(&a, &s.cmd.source)
            .await
            .inspect_err(|_| s.log("source_error", json!({})))?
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
    let expected = res
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok()?.parse().ok());
    let delivery = diagnostics::Delivery::new(&s, file, res.status().as_u16(), expected);
    let (parts, body) = res.into_parts();
    let mut stream = Body::new(body).into_data_stream();
    let bytes = async_stream::stream! {
        let mut delivery = delivery;
        while let Some(value) = stream.try_next().await.transpose() {
            if let Ok(b) = &value {
                let mut p = a.pool.lock().await;
                let Some(s) = p.sessions.get_mut(&sid).filter(|s| s.job == job) else { break; };
                s.bytes += b.len() as u64;
                delivery.bytes += b.len() as u64;
            } else { delivery.failed=true; }
            yield value;
        }
        delivery.complete=true;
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
                pool.remember(&s);
                if !s.handed_off {
                    s.log("expired", json!({"position":s.position}));
                }
                pool.stop(&s);
                cleanup(&a, &s.job);
                continue;
            }
            if s.working()
                && now() - s.last_output > 45
                && s.seconds < s.position - s.cmd.offset + cfg.ahead as f64 - 4.
            {
                s.state = "failed".into();
                s.log("worker_timeout", json!({}));
                s.error = "Worker timed out".into();
            }
            if s.state == "failed" {
                pool.stop(&s);
                cleanup(&a, &s.job);
                s.attempts.push((s.worker.clone(), s.device.clone()));
                if !pool.assign(&mut s, &cfg) {
                    s.log("worker_unavailable", json!({}));
                    s.state = "error".into();
                }
            }
            pool.sessions.insert(key, s);
        }
    }
}
