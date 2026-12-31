use super::*;
pub(crate) mod artwork;
mod control;
pub(crate) mod numbering;
pub(crate) mod segments;
pub(crate) mod sources;
use kino_media::{Media, SourceKind, ffmpeg, input, inspect, naming};
use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use sources::health;
use std::collections::{HashMap, HashSet, VecDeque};
use tokio::{
    fs,
    sync::{Mutex, Notify},
    time,
};

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ScanAction {
    #[default]
    Scan,
    Refresh,
    Source(String),
}

impl ScanAction {
    fn label(&self) -> &'static str {
        match self {
            Self::Source(_) => "Scan folder",
            Self::Scan | Self::Refresh => "Scan entire library",
        }
    }
}

#[derive(Serialize)]
pub struct QueuedJob {
    id: String,
    action: ScanAction,
}

impl QueuedJob {
    fn new(action: ScanAction) -> Self {
        Self { id: id(), action }
    }
}

#[derive(Default, Serialize)]
pub struct Jobs {
    pub queued: VecDeque<QueuedJob>,
    pub id: String,
    pub cancel_requested: bool,
    pub action: ScanAction,
    pub running: bool,
    pub pause_requested: bool,
    pub paused: bool,
    pub stage: String,
    pub done: usize,
    pub total: usize,
    pub current: String,
    pub error: String,
}
#[derive(Default)]
pub struct Library {
    pub jobs: Mutex<Jobs>,
    pub artwork_writes: RwLock<()>,
    checks: Mutex<HashMap<String, health::Check>>,
    requested: Notify,
    changed: Notify,
    control: Notify,
}
impl Library {
    pub async fn enqueue(&self, action: ScanAction) {
        self.queue(action, false).await;
    }
    async fn queue(&self, action: ScanAction, rules_changed: bool) {
        let mut jobs = self.jobs.lock().await;
        // A pending refresh already covers a full scan, and either covers every folder.
        let queued = |action: &ScanAction| jobs.queued.iter().any(|j| &j.action == action);
        if queued(&ScanAction::Refresh) {
            return;
        }
        match &action {
            ScanAction::Source(_) => {
                if (!rules_changed && jobs.running && jobs.action == action)
                    || queued(&action)
                    || queued(&ScanAction::Scan)
                {
                    return;
                }
            }
            ScanAction::Scan | ScanAction::Refresh => jobs.queued.clear(),
        }
        jobs.queued.push_back(QueuedJob::new(action));
        self.requested.notify_one();
    }
}

pub async fn watch(a: App) {
    let trigger = a.clone();
    let mut watcher = notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
        if let Ok(e) = ev
            && !e.kind.is_access()
        {
            trigger.library.changed.notify_one();
        }
    })
    .ok();
    let mut watched = HashSet::new();
    let mut next_full = time::Instant::now();
    loop {
        let action = {
            let mut job = a.library.jobs.lock().await;
            let QueuedJob { id, action } = if let Some(next) = job.queued.pop_front() {
                next
            } else if time::Instant::now() >= next_full {
                QueuedJob::new(ScanAction::Scan)
            } else {
                drop(job);
                tokio::select! {
                    _ = a.library.requested.notified() => {},
                    _ = a.library.changed.notified() => {
                        next_full = next_full.min(time::Instant::now() + Duration::from_secs(2));
                    }
                    _ = time::sleep_until(next_full) => {},
                }
                continue;
            };
            *job = Jobs {
                id,
                queued: std::mem::take(&mut job.queued),
                action: action.clone(),
                running: true,
                stage: action.label().into(),
                ..Default::default()
            };
            action
        };
        let result = scan(&a, &action, &mut watcher, &mut watched).await;
        {
            let mut job = a.library.jobs.lock().await;
            job.running = false;
            job.pause_requested = false;
            job.paused = false;
            job.current.clear();
            job.stage = "Idle".into();
            if job.cancel_requested {
                job.cancel_requested = false;
                job.done = 0;
                job.total = 0;
            } else if let Err(e) = result {
                job.error = e.to_string();
                tracing::warn!("{e}");
            }
        }
        // A manual folder scan must not postpone the next full scan.
        if !matches!(action, ScanAction::Source(_)) {
            let minutes = a.settings.read().await.scan_minutes.max(1);
            next_full = time::Instant::now() + Duration::from_secs(u64::from(minutes) * 60);
        }
    }
}
async fn stage(a: &App, label: &str, i: usize, path: &str) -> anyhow::Result<()> {
    {
        let mut job = a.library.jobs.lock().await;
        job.stage = label.into();
        job.done = i;
        job.current = path.into();
    }
    a.library.checkpoint().await
}
fn stamp(path: &Path) -> String {
    let Ok(m) = path.metadata() else {
        return String::new();
    };
    format!("{}-{:?}", m.len(), m.modified().ok())
}
type Files = HashMap<String, Vec<PathBuf>>;
#[derive(Default)]
struct Discovery {
    paths: Vec<(String, SourceKind)>,
    files: Files,
    checks: HashMap<String, health::Check>,
    blocked: HashSet<PathBuf>,
}

fn discover(root: PathBuf, sources: Vec<sources::Source>) -> Discovery {
    let mut found = Discovery::default();
    for source in sources {
        let check = health::inspect(&root, &source.path, |path, video| {
            if video {
                let name = path
                    .strip_prefix(&root)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                found.paths.push((name, source.kind));
            } else {
                let parent = path.parent().unwrap().display().to_string();
                found.files.entry(parent).or_default().push(path.into());
            }
        });
        found
            .blocked
            .extend(check.issues.iter().map(|i| PathBuf::from(&i.path)));
        found.checks.insert(source.path, check);
    }
    found.paths.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    for subs in found.files.values_mut() {
        subs.sort();
    }
    found
}
async fn assets_present(a: &App, dir: &Path, m: &Media) -> anyhow::Result<bool> {
    if m.duration == 0. {
        return Ok(true);
    }
    if !artwork::present(&a.dir, m).await? {
        return Ok(false);
    }
    for i in 0..m.subtitles.len() {
        if !fs::try_exists(dir.join(format!("sub{i}.vtt"))).await? {
            return Ok(false);
        }
    }
    Ok(true)
}
async fn previews_present(dir: &Path, m: &Media) -> anyhow::Result<bool> {
    for i in 1..=m.sheets {
        if !fs::try_exists(dir.join(format!("sheet{i}.jpg"))).await? {
            return Ok(false);
        }
    }
    Ok(m.sheets > 0)
}
async fn scan(
    a: &App,
    action: &ScanAction,
    watcher: &mut Option<notify::RecommendedWatcher>,
    watched: &mut HashSet<PathBuf>,
) -> anyhow::Result<()> {
    let root = a.media.clone();
    let refresh = *action == ScanAction::Refresh;
    let mut selected = sources::load(&a.db).await?;
    let scope = match action {
        ScanAction::Source(path) => {
            // A queued source can be removed or moved before its turn.
            selected.retain(|source| source.path == *path);
            if selected.is_empty() {
                return Ok(());
            }
            Some(path.as_str())
        }
        _ => None,
    };
    let mut folders = Vec::new();
    for source in &selected {
        // A mount can disappear or be replaced by a symlink after setup.
        if let Ok(folder) = sources::directory(&root, &source.path).await {
            folders.push(folder);
        }
    }
    if let Some(w) = watcher {
        watched.retain(|path| {
            if scope.is_some() || folders.contains(path) {
                return true;
            }
            let _ = w.unwatch(path);
            false
        });
        for folder in &folders {
            if !watched.contains(folder) {
                match w.watch(folder, RecursiveMode::Recursive) {
                    Ok(()) => {
                        watched.insert(folder.clone());
                    }
                    Err(e) => tracing::warn!("Watcher unavailable: {e}"),
                }
            }
        }
    }
    if selected.is_empty() {
        return Ok(());
    }
    let Discovery {
        paths,
        files,
        checks,
        blocked,
    } = tokio::task::spawn_blocking(move || discover(root, selected)).await?;
    a.library.checkpoint().await?;
    a.library.checks.lock().await.extend(checks);
    // Only rows inside the scanned subtree can be marked missing below.
    let rows: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT path,id,stamp,info FROM media
         WHERE ?1 IS NULL OR ?1='' OR instr(path, ?1 || '/')=1",
    )
    .bind(scope)
    .fetch_all(&a.db)
    .await?;
    let mut old: HashMap<_, _> = rows
        .into_iter()
        .map(|(p, id, stamp, info)| (p, (id, stamp, info)))
        .collect();
    let total = paths.len();
    a.library.jobs.lock().await.total = total;
    let mut work = Vec::new();
    let cfg = a.settings.read().await.clone();
    let mut previews = Vec::new();
    let mut chapters = HashMap::new();
    let mut resolver = providers::tmdb::Resolver::default();
    let rules = providers::tmdb::Rules::load(&a.db).await?;
    let tmdb = providers::status(a).await["TMDB_TOKEN"]["set"] == true;
    let mut prepared = HashSet::new();
    for (i, (p, kind)) in paths.iter().enumerate() {
        let kind = *kind;
        stage(a, action.label(), i, p).await?;
        let path = stream::source(a, p).await?;
        let stem = path.file_stem().unwrap().to_string_lossy().to_string();
        let extras: Vec<_> = files
            .get(&path.parent().unwrap().display().to_string())
            .into_iter()
            .flatten()
            .filter(|s| {
                s.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(&format!("{stem}."))
            })
            .collect();
        let version = digest(&format!(
            "{}{:?}",
            stamp(&path),
            extras.iter().map(|s| (s, stamp(s))).collect::<Vec<_>>()
        ));
        let (uid, last, info) = old
            .remove(p)
            .unwrap_or_else(|| (id(), String::new(), String::new()));
        let dir = a.dir.join("assets").join(&uid);
        fs::create_dir_all(&dir).await?;
        let current: Option<Media> = serde_json::from_str(&info).ok();
        if let Some(m) = &current
            && version == last
            && m.source_kind == Some(kind)
            && !refresh
            && assets_present(a, &dir, m).await?
        {
            sqlx::query("UPDATE media SET available=1 WHERE id=? AND available=0")
                .bind(&uid)
                .execute(&a.db)
                .await?;
            if tmdb && rules.pending(p, m) {
                work.push((uid, path, dir, m.clone(), version, Some(info)));
                continue;
            }
            artwork::prepare(a, m, &mut prepared, Some((i, p))).await?;
            if cfg.previews && m.duration > 0. && !previews_present(&dir, m).await? {
                previews.push((uid, path, dir, m.clone(), p.clone()));
            }
            continue;
        }
        let mut m = match a.library.interruptible(inspect(&path, kind)).await? {
            Ok(m) => m,
            Err(e) => {
                tracing::warn!("{p}: {e}");
                let mut m = naming(&path, kind);
                m.issue = "Cannot read video or duration".into();
                m
            }
        };
        if m.is_series() && cfg.detect_segments {
            chapters.insert(uid.clone(), std::mem::take(&mut m.chapters));
        }
        // Folder changes don't invalidate previews of an unchanged file.
        if !refresh
            && version == last
            && let Some(previous) = &current
        {
            m.sheets = previous.sheets;
        }
        if let Some(previous) = current
            .as_ref()
            .filter(|old| old.identified && old.source_kind == Some(kind) && m.duration > 0.0)
        {
            m.title.clone_from(&previous.title);
            m.year = previous.year;
            m.tmdb = previous.tmdb;
            m.identified = true;
            m.issue.clear();
        }
        // Publish fresh technical facts without erasing a confirmed identification during a refresh.
        if let Some(prev) = current
            .as_ref()
            .filter(|x| x.source_kind == Some(kind) && x.tmdb.is_some() && m.duration > 0.)
        {
            m.title.clone_from(&prev.title);
            m.year = prev.year;
            m.tmdb = prev.tmdb;
            m.season = prev.season;
            m.episode = prev.episode;
            m.episode_title.clone_from(&prev.episode_title);
            m.overview.clone_from(&prev.overview);
            m.genres.clone_from(&prev.genres);
            m.cover.clone_from(&prev.cover);
            m.backdrop.clone_from(&prev.backdrop);
            m.issue.clone_from(&prev.issue);
        }
        for s in extras {
            let sub =
                stream::source(a, s.strip_prefix(&a.media)?.to_str().unwrap_or_default()).await?;
            let ext = sub
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            if ext.starts_with('j') {
                if sub.metadata()?.len() < 16_000_000 {
                    m.cover = Some(artwork::store(&a.dir, &fs::read(sub).await?).await?);
                }
                continue;
            }
            let lang = sub.file_stem().unwrap().to_string_lossy();
            let lang = lang
                .strip_prefix(&stem)
                .unwrap_or_default()
                .trim_matches('.');
            let lang = if lang.is_empty() { "Default" } else { lang };
            convert(a, &sub, &dir, &mut m, lang).await?;
        }
        // Publish playable files early. Only a completed metadata/subtitle pass earns the stamp.
        let stamp = if m.duration > 0. { "" } else { &version };
        save(a, &uid, p, stamp, &m, path.metadata()?.len()).await?;
        if m.duration > 0. {
            work.push((uid, path, dir, m, version, None));
        }
    }
    if !a.media.is_dir() {
        return Ok(());
    }
    for (path, (uid, _, _)) in old {
        a.library.checkpoint().await?;
        // A failed access check is not evidence that the file was removed.
        if Path::new(&path).ancestors().any(|p| blocked.contains(p)) {
            continue;
        }
        sqlx::query("UPDATE media SET available=0 WHERE id=? AND available=1")
            .bind(uid)
            .execute(&a.db)
            .await?;
    }
    let count = work.len();
    a.library.jobs.lock().await.total = count;
    for (i, (uid, path, dir, mut m, version, original)) in work.into_iter().enumerate() {
        let label = path.strip_prefix(&a.media)?.display().to_string();
        stage(a, "Match metadata", i, &label).await?;
        if a.library
            .interruptible(resolver.metadata(a, &mut m, &label, &rules))
            .await?
            .is_err()
        {
            m.episode_match = None;
            if m.tmdb.is_none() {
                m.issue = "Metadata lookup failed".into();
            }
        }
        if let Some(original) = original {
            artwork::prepare(a, &m, &mut prepared, Some((i, &label))).await?;
            let saved = sqlx::query("UPDATE media SET info=? WHERE id=? AND info=?")
                .bind(serde_json::to_string(&m)?)
                .bind(&uid)
                .bind(original)
                .execute(&a.db)
                .await?;
            if saved.rows_affected() == 1 && cfg.previews && !previews_present(&dir, &m).await? {
                previews.push((uid, path, dir, m, label));
            }
            continue;
        }
        if m.cover.is_none() {
            stage(a, "Extract cover", i, &label).await?;
            let mut c = ffmpeg();
            let frame = a.dir.join("artwork-tmp").join(format!("{}.jpg", id()));
            c.args(["-ss", &(m.duration * 0.2).min(300.).to_string()]);
            input(&mut c, &path);
            c.args([
                "-map",
                &format!("0:{}", m.video_index),
                "-vf",
                "scale=1280:-2",
                "-frames:v",
                "1",
                "-q:v",
                "3",
                "-update",
                "1",
            ])
            .arg(&frame);
            let result = a.library.run(&mut c, 45).await;
            if matches!(result, Ok(true)) && fs::try_exists(&frame).await? {
                m.cover = Some(artwork::store(&a.dir, &fs::read(&frame).await?).await?);
            }
            let _ = fs::remove_file(frame).await;
            result?;
        }
        artwork::prepare(a, &m, &mut prepared, Some((i, &label))).await?;
        update(a, &uid, &m).await?;
        if !m.embedded.is_empty() {
            stage(a, "Extract subtitle tracks", i, &label).await?;
            let mut c = ffmpeg();
            input(&mut c, &path);
            for (index, t) in m.embedded.iter().enumerate() {
                c.args(["-map", &format!("0:{}", t.index), "-c:s", "webvtt"])
                    .arg(dir.join(format!("sub{}.vtt", m.subtitles.len() + index)));
            }
            if a.library.run(&mut c, 900).await? {
                for t in &m.embedded {
                    let lang = match t.language.as_str() {
                        "eng" => "en",
                        "swe" => "sv",
                        "" | "und" => "Embedded",
                        x => x,
                    };
                    m.subtitles.push(format!("{lang} · track {}", t.index));
                }
            } else if m.issue.is_empty() {
                m.issue = "Could not extract embedded subtitles".into();
            }
        }
        if cfg.subtitles
            && (!m.is_series() || (m.season.is_some() && m.episode.is_some()))
            && !m.subtitles.iter().any(|s| s.starts_with(&cfg.language))
        {
            stage(a, "Find subtitles", i, &label).await?;
            let remote = dir.join(format!("remote-{}.srt", cfg.language));
            if remote.exists()
                || a.library
                    .interruptible(providers::subtitle(a, &m, &cfg.language, &dir))
                    .await?
                    .unwrap_or_default()
            {
                convert(a, &remote, &dir, &mut m, &cfg.language).await?;
            } else if m.issue.is_empty() {
                m.issue = format!("No {} subtitles found", cfg.language);
            }
        }
        update(a, &uid, &m).await?;
        sqlx::query("UPDATE media SET stamp=? WHERE id=?")
            .bind(version)
            .bind(&uid)
            .execute(&a.db)
            .await?;
        if cfg.previews && !previews_present(&dir, &m).await? {
            previews.push((uid, path, dir, m, label));
        }
    }
    if cfg.detect_segments
        && let Err(e) = segments::analyze(a, scope, chapters).await
    {
        a.library.checkpoint().await?;
        tracing::warn!("Episode analysis: {e}");
    }
    a.library.jobs.lock().await.total = previews.len();
    for (i, (uid, path, dir, mut m, label)) in previews.into_iter().enumerate() {
        stage(a, "Generate seek previews", i, &label).await?;
        // A long queue can outlive a move. Never launch FFmpeg for the stale path.
        if !fs::try_exists(&path).await? {
            continue;
        }
        m.sheets = 0;
        // Generate a fresh set so an older, longer video cannot inflate the sheet count.
        let pending = dir.join("previews");
        if fs::try_exists(&pending).await? {
            fs::remove_dir_all(&pending).await?;
        }
        fs::create_dir(&pending).await?;
        let mut c = ffmpeg();
        input(&mut c, &path);
        c.args(["-map",&format!("0:{}",m.video_index),"-vf","fps=1/10:start_time=0:round=up,scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile=10x10","-q:v","4"]).arg(pending.join("sheet%d.jpg"));
        let generated = a.library.run(&mut c, 7200).await;
        if matches!(generated, Ok(true)) {
            loop {
                let name = format!("sheet{}.jpg", m.sheets + 1);
                if !fs::try_exists(pending.join(&name)).await? {
                    break;
                }
                fs::rename(pending.join(&name), dir.join(name)).await?;
                m.sheets += 1;
            }
        }
        fs::remove_dir_all(pending).await?;
        generated?;
        if m.sheets == 0 && m.issue.is_empty() {
            m.issue = "Could not generate seek previews".into();
        } else if m.sheets > 0 && m.issue == "Could not generate seek previews" {
            m.issue.clear();
        }
        update(a, &uid, &m).await?;
    }
    if !matches!(action, ScanAction::Source(_)) {
        artwork::collect(a).await?;
    }
    let mut job = a.library.jobs.lock().await;
    job.total = total;
    job.done = total;
    Ok(())
}
async fn convert(
    a: &App,
    path: &Path,
    dir: &Path,
    m: &mut Media,
    label: &str,
) -> anyhow::Result<()> {
    let mut c = ffmpeg();
    c.args([
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "srt,webvtt",
        "-i",
    ])
    .arg(path)
    .arg(dir.join(format!("sub{}.vtt", m.subtitles.len())));
    if a.library.run(&mut c, 12).await? {
        m.subtitles.push(label.into());
    }
    Ok(())
}
async fn save(
    a: &App,
    uid: &str,
    path: &str,
    stamp: &str,
    m: &Media,
    size: u64,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO media VALUES(?,?,?,?,?,unixepoch(),1)
        ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp,size=excluded.size,info=excluded.info,available=1"
    ).bind(uid).bind(path).bind(stamp).bind(size as i64).bind(serde_json::to_string(m)?).execute(&a.db).await?;
    Ok(())
}
pub async fn update(a: &App, uid: &str, m: &Media) -> anyhow::Result<()> {
    sqlx::query("UPDATE media SET info=CASE
        WHEN json_extract(info,'$.identified')=1 AND json_extract(?1,'$.identified')=0
        THEN json_set(info,'$.sheets',json_extract(?1,'$.sheets'),'$.subtitles',json_extract(?1,'$.subtitles'))
        ELSE ?1 END WHERE id=?2")
        .bind(serde_json::to_string(m)?)
        .bind(uid)
        .execute(&a.db)
        .await?;
    Ok(())
}
pub async fn dismiss(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let u = viewer.user;
    let media = field(&v, "media");
    require(!media.is_empty(), "Missing media ID")?;
    sqlx::query("UPDATE progress SET dismissed=1 WHERE user=? AND media=?")
        .bind(u.id)
        .bind(media)
        .execute(&a.db)
        .await?;
    Ok(Json(json!({})))
}
pub async fn set_watched(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let watched = v["watched"]
        .as_bool()
        .ok_or(Error::Bad("Missing watched state"))?;
    let media = v["media"]
        .as_array()
        .ok_or(Error::Bad("Missing media IDs"))?;
    require(
        !media.is_empty() && media.iter().all(Value::is_string),
        "Invalid media IDs",
    )?;

    // Apply the whole selection or none of it if the library changed since it was opened.
    let mut tx = a.db.begin().await?;
    let result = sqlx::query(
        "INSERT INTO progress(user,media,position,updated,watched)
         SELECT ?,id,0,unixepoch(),? FROM sourced_media
         WHERE available=1 AND id IN (SELECT value FROM json_each(?))
         ON CONFLICT(user,media) DO UPDATE SET watched=excluded.watched",
    )
    .bind(viewer.user.id)
    .bind(watched)
    .bind(v["media"].to_string())
    .execute(&mut *tx)
    .await?;
    require(
        result.rows_affected() == media.len() as u64,
        "Refresh the library and try again",
    )?;
    tx.commit().await?;
    Ok(Json(json!({})))
}
pub async fn list(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
) -> Result<Json<Value>> {
    let u = viewer.user;
    let rows: Vec<(String, String, i64, f64, i64, bool, bool)> = sqlx::query_as(
        "SELECT id,info,added,coalesce(position,0.0),coalesce(updated,0),coalesce(dismissed,0),coalesce(watched,0)
         FROM sourced_media LEFT JOIN progress ON sourced_media.id=progress.media AND progress.user=?
         WHERE available=1 ORDER BY added DESC,insertion_order DESC",
    )
    .bind(u.id)
    .fetch_all(&a.db)
    .await?;
    let mut items = Vec::new();
    for (uid, info, added, pos, updated, dismissed, watched) in rows {
        let mut m: Value = serde_json::from_str(&info)?;
        if m["duration"] == 0.0 {
            continue;
        }
        m["id"] = json!(uid);
        m["added"] = json!(added);
        m["position"] = json!(pos);
        m["updated"] = json!(updated);
        m["dismissed"] = json!(dismissed);
        m["watched"] = json!(watched);
        items.push(m);
    }
    let kinds: Vec<String> = sqlx::query_scalar("SELECT DISTINCT kind FROM library_sources")
        .fetch_all(&a.db)
        .await?;
    let jobs = a.library.jobs.lock().await;
    Ok(Json(
        json!({"items":items,"sourceKinds":kinds,"busy":jobs.running || !jobs.queued.is_empty()}),
    ))
}
pub async fn asset(
    State(a): State<App>,
    Param((uid, file)): Param<(String, String)>,
) -> Result<Response> {
    let valid = uuid::Uuid::parse_str(&uid).is_ok()
        && [("sheet", ".jpg"), ("sub", ".vtt")].iter().any(|(s, e)| {
            file.strip_prefix(s)
                .and_then(|x| x.strip_suffix(e))
                .is_some_and(|n| n.parse::<u32>().is_ok())
        });
    require(valid, "Unknown asset")?;
    let path = a.dir.join("assets").join(uid).join(&file);
    let Ok(bytes) = fs::read(path).await else {
        return Ok(StatusCode::NOT_FOUND.into_response());
    };
    let mime = if file.ends_with("vtt") {
        "text/vtt"
    } else {
        "image/jpeg"
    };
    Ok(([("content-type", mime)], bytes).into_response())
}
