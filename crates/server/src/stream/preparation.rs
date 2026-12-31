use super::*;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

// A reservation has a job, but no playback grant, history recorder or
// viewing progress. Only Play can turn it into a viewer session.
#[derive(Clone, Serialize)]
pub struct Preparation {
    #[serde(skip)]
    ticket: String,
    #[serde(skip)]
    stamp: String,
    pub started: i64,
    pub ready: bool,
    #[serde(skip)]
    reader: Option<tokio::task::AbortHandle>,
}

impl Pool {
    fn reservation(&self, login: &str, ticket: &str) -> Option<String> {
        self.sessions
            .values()
            .find(|s| {
                s.login == login && s.preparation.as_ref().is_some_and(|p| p.ticket == ticket)
            })
            .map(|s| s.id.clone())
    }
    pub(super) fn discard(&mut self, a: &App, key: &str) {
        if let Some(s) = self.sessions.remove(key) {
            self.stop(&s);
            cleanup(a, &s.job);
        }
    }

    pub(super) fn trim(&mut self, a: &App, limit: u32) {
        let mut jobs: Vec<_> = self
            .sessions
            .values()
            .filter_map(|s| s.preparation.as_ref().map(|p| (p.started, s.id.clone())))
            .collect();
        jobs.sort_unstable_by(|a, b| b.cmp(a));
        for (_, key) in jobs.into_iter().skip(limit as usize) {
            self.discard(a, &key);
        }
    }

    pub(super) fn claim(
        &mut self,
        a: &App,
        request: &Session,
        ticket: &str,
        stamp: &str,
        cfg: &Settings,
    ) -> Option<Session> {
        let key = self.reservation(&request.login, ticket)?;
        let s = self.sessions.remove(&key)?;
        if cfg.max_preparations > 0
            && s.media == request.media
            && s.position == request.position
            && s.preparation.as_ref()?.stamp == stamp
            && s.mode == request.mode
            && s.quality == request.quality
            && s.cmd.audio_index == request.cmd.audio_index
            && s.cmd.copy_audio == request.cmd.copy_audio
            && now() - s.last <= 30
            && !matches!(s.state.as_str(), "failed" | "error")
            && (s.worker.is_empty() || self.choose(&s, cfg).is_some())
        {
            return Some(s);
        }
        self.stop(&s);
        cleanup(a, &s.job);
        None
    }
    pub(super) fn prepare(&mut self, a: &App, mut s: Session, cfg: &Settings) -> Json<Value> {
        let busy = || Json(json!({"accepted":false}));
        if self
            .sessions
            .values()
            .filter(|x| x.preparation.is_some())
            .count()
            >= cfg.max_preparations as usize
            || self
                .sessions
                .values()
                .any(|x| x.login == s.login && x.media == s.media && !x.handed_off)
        {
            return busy();
        }
        if s.mode == "Direct play" {
            s.reason = "The browser supports the original file".into();
            let app = a.clone();
            let id = s.id.clone();
            let path = s.cmd.source.clone();
            let offset = (s.position / s.duration * s.cmd.size as f64) as u64;
            let reader = tokio::spawn(async move {
                let ready = warm_file(&app, &path, offset).await.is_ok();
                let mut pool = app.pool.lock().await;
                if let Some(s) = pool.sessions.get_mut(&id)
                    && let Some(p) = s.preparation.as_mut()
                {
                    p.ready = ready;
                    if !ready {
                        s.state = "failed".into();
                    }
                }
            });
            s.preparation.as_mut().unwrap().reader = Some(reader.abort_handle());
        } else if !self.assign(a, &mut s, cfg) {
            return busy();
        }
        let result = Json(json!({"accepted":true,"job":s.job}));
        self.sessions.insert(s.id.clone(), s);
        result
    }
}

// Read through the server OS page cache. The normal authenticated Range
// handler then serves these same pages without loading a second player.
async fn warm_file(a: &App, path: &str, offset: u64) -> anyhow::Result<()> {
    let mut f = tokio::fs::File::open(source(a, path).await?).await?;
    let mut sink = tokio::io::sink();
    let chunk = 2 * 1024 * 1024;
    tokio::io::copy(&mut (&mut f).take(chunk), &mut sink).await?;
    if offset > chunk {
        f.seek(std::io::SeekFrom::Start(offset - chunk / 2)).await?;
        tokio::io::copy(&mut f.take(chunk), &mut sink).await?;
    }
    Ok(())
}

pub async fn prepare(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
    headers: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let ticket = field(&v, "ticket");
    require(
        ticket.len() == 32 && ticket.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid preparation ticket",
    )?;
    let limit = a.settings.read().await.max_preparations;
    let mut pool = a.pool.lock().await;
    pool.trim(&a, limit);
    if let Some(key) = pool.reservation(&viewer.user.session, ticket) {
        let s = pool.sessions.get_mut(&key).unwrap();
        if v["release"] == true || now() - s.last > 30 || s.state == "failed" {
            pool.discard(&a, &key);
            return Ok(Json(json!({"accepted":false})));
        }
        s.last = now();
        return Ok(Json(json!({"accepted":true,"job":s.job})));
    }
    if limit == 0 || v["release"] == true || v["renew"] == true {
        return Ok(Json(json!({"accepted":false})));
    }
    drop(pool);
    let intent = Preparation {
        ticket: ticket.into(),
        stamp: String::new(),
        started: history::millis(),
        ready: false,
        reader: None,
    };
    start(a, viewer, headers, v, Some(intent)).await
}

impl Preparation {
    pub(super) fn bind(&mut self, stamp: &str) {
        self.stamp = stamp.into();
    }
    pub(super) fn abort(&self) {
        if let Some(reader) = &self.reader {
            reader.abort();
        }
    }
}

impl Session {
    pub(super) fn attach(&mut self, pool: &Pool, mut prepared: Session, cfg: &Settings) {
        let p = prepared.preparation.take().unwrap();
        // Keep the worker, its files and keyframe offset. Viewer identity,
        // heartbeat lifetime and access grants belong to this fresh Play.
        self.job = prepared.job;
        self.cmd = prepared.cmd;
        self.cmd.playout.clone_from(&self.playout);
        self.worker = prepared.worker;
        self.device = prepared.device;
        self.pipeline = prepared.pipeline;
        self.reason = prepared.reason;
        self.seconds = prepared.seconds;
        self.speed = prepared.speed;
        self.buffer = prepared.buffer;
        self.source_bytes = prepared.source_bytes;
        self.upload_bytes = prepared.upload_bytes;
        self.state = prepared.state;
        self.last_output = now();
        self.log("prepare",json!({"started_ms":p.started,"mode":self.mode,"quality":self.quality,"worker_name":self.pipeline.worker_name}));
        if let Some(w) = pool.workers.get(&self.worker) {
            self.log_assignment();
            let _ = w.send.try_send(Ok(Command {
                job: self.job.clone(),
                playout: self.playout.clone(),
                action: Action::Window.into(),
                until: self.position - self.cmd.offset + cfg.ahead as f64,
                ..Default::default()
            }));
        }
        self.log("attach",json!({"elapsed_ms":history::millis()-p.started,"ready":p.ready,"server_buffer":self.buffer}));
    }
}
