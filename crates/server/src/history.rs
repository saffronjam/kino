//! Viewing history is independent of volatile transport IDs, authentication and log rotation.
use super::*;
use tokio::sync::mpsc;

pub fn millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Default, Clone)]
pub struct Recorder(Option<mpsc::Sender<Write>>);
enum Write {
    Event(Entry),
    Flush(tokio::sync::oneshot::Sender<()>),
}
struct Entry {
    late: bool,
    playout: String,
    session: String,
    job: String,
    time: i64,
    position: f64,
    kind: String,
    data: Value,
    seq: Option<i64>,
}

pub async fn start(db: SqlitePool) -> anyhow::Result<Recorder> {
    // A restart is a problem even when the viewer subsequently resumes
    // and completes the title. The last sample is our last known time.
    let mut tx = db.begin().await?;
    sqlx::raw_sql(
        "INSERT INTO playback_events(session,job,time,position,kind,details)
         SELECT id,(SELECT j.id FROM playback_jobs j WHERE j.session=s.id ORDER BY j.started DESC,j.rowid DESC LIMIT 1),
                updated,position,'server_interrupted','{}'
         FROM player_sessions s WHERE status IN ('Playing','Paused','Starting');
         UPDATE playouts SET problems=problems+1
         WHERE id IN (SELECT playout FROM player_sessions WHERE status IN ('Playing','Paused','Starting'));
         UPDATE player_sessions SET status='Interrupted',problems=problems+1
         WHERE status IN ('Playing','Paused','Starting');"
    ).execute(&mut *tx).await?;
    tx.commit().await?;
    let (tx, mut rx) = mpsc::channel::<Write>(2048);
    tokio::spawn(async move {
        let mut batch = Vec::with_capacity(64);
        while rx.recv_many(&mut batch, 64).await > 0 {
            if let Err(e) = save_batch(&db, &batch).await {
                tracing::warn!("Playback history write failed: {e}");
            }
            for item in batch.drain(..) {
                if let Write::Flush(reply) = item {
                    let _ = reply.send(());
                }
            }
        }
    });
    Ok(Recorder(Some(tx)))
}

async fn save_batch(db: &SqlitePool, batch: &[Write]) -> anyhow::Result<()> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    for item in batch {
        if let Write::Event(entry) = item
            && let Err(e) = entry.save(&mut tx).await
        {
            tracing::warn!("Playback history event failed: {e}");
        }
    }
    tx.commit().await?;
    Ok(())
}

impl Recorder {
    pub async fn flush(&self) {
        if let Some(tx) = &self.0 {
            let (send, received) = tokio::sync::oneshot::channel();
            if tx.send(Write::Flush(send)).await.is_ok() {
                let _ = received.await;
            }
        }
    }

    pub fn record(
        &self,
        playout: &str,
        session: &str,
        job: &str,
        position: f64,
        kind: &str,
        data: Value,
    ) {
        let Some(tx) = &self.0 else { return };
        let late = kind == "late_client";
        let client = late || kind == "client";
        let seq = client.then(|| data["seq"].as_i64()).flatten();
        let kind = if client { field(&data, "kind") } else { kind };
        let position = if client {
            data["position"].as_f64().unwrap_or(position)
        } else {
            position
        };
        if tx
            .try_send(Write::Event(Entry {
                late,
                playout: playout.into(),
                session: session.into(),
                job: job.into(),
                time: if kind == "prepare" {
                    data["started_ms"].as_i64().unwrap_or_else(millis)
                } else {
                    millis()
                },
                position,
                kind: kind.into(),
                data,
                seq,
            }))
            .is_err()
        {
            tracing::warn!("Playback history queue full, dropped event");
        }
    }
}

impl Entry {
    async fn save(&self, c: &mut sqlx::SqliteConnection) -> anyhow::Result<()> {
        let v = &self.data;
        let k = self.kind.as_str();
        let t = self.time;
        let sid = &self.session;
        if k == "open" {
            sqlx::query("INSERT INTO playouts(id,viewer,media,title,duration,started,latest,updated) VALUES(?,?,?,?,?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET latest=excluded.latest,updated=excluded.updated")
                .bind(&self.playout).bind(field(v,"user")).bind(field(v,"media")).bind(field(v,"title")).bind(v["duration"].as_f64()).bind(t).bind(sid).bind(t).execute(&mut *c).await?;
            sqlx::query("INSERT INTO player_sessions(id,playout,device,started,updated,position,status) VALUES(?,?,?,?,?,?,'Starting')
              ON CONFLICT(id) DO UPDATE SET status='Starting',updated=excluded.updated,position=excluded.position")
                .bind(sid).bind(&self.playout).bind(field(v,"device")).bind(t).bind(t).bind(self.position).execute(&mut *c).await?;
            return Ok(());
        }
        let job = if matches!(k, "prepare" | "assign" | "play") {
            sqlx::query("INSERT INTO playback_jobs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET details=json_patch(details,excluded.details)")
                .bind(&self.job).bind(sid).bind(t).bind(v.to_string()).execute(&mut *c).await?;
            Some(&self.job)
        } else {
            None
        };
        let problem = k.ends_with("_error")
            || k == "av_http"
            || matches!(
                k,
                "expired"
                    | "stalled"
                    | "worker_disconnected"
                    | "worker_failed"
                    | "worker_timeout"
                    | "worker_unavailable"
                    | "no_compatible_stream"
                    | "delivery_failed"
            );
        if k != "heartbeat" {
            let inserted=sqlx::query("INSERT INTO playback_events(session,job,time,position,kind,details,seq)
                VALUES(?,coalesce(?,(SELECT id FROM playback_jobs WHERE id=? AND session=?)),?,?,?,?,?) ON CONFLICT(session,seq) DO NOTHING")
                .bind(sid).bind(job).bind(&self.job).bind(sid).bind(t).bind(self.position).bind(k).bind(v.to_string()).bind(self.seq).execute(&mut *c).await?;
            if inserted.rows_affected() == 0 {
                return Ok(());
            }
        }
        let status = match k {
            _ if self.late => None,
            "stop" if v["finished"] == true => Some("Completed"),
            _ if v["fatal"] == true => Some("Interrupted"),
            "playing" | "progressing" | "resume" => Some("Playing"),
            "pause" => Some("Paused"),
            "ended" => Some("Completed"),
            "expired" | "player_error" | "worker_unavailable" | "no_compatible_stream" => {
                Some("Interrupted")
            }
            "stop" | "suspend" | "handoff" | "access_ended" => Some("In progress"),
            _ => None,
        };
        // Account only for playback between samples. A seek or prolonged absence isn't viewing time.
        // Client actions arrive in heartbeat batches. Account for the initial
        // playing interval too, without trusting a skewed device clock.
        let sample_time = v["at"]
            .as_i64()
            .filter(|at| (t - 6000..=t).contains(at))
            .unwrap_or(t);
        let sample = !self.late
            && (k == "heartbeat"
                || status.is_some()
                || matches!(k, "seek" | "skip_intro" | "seeked"));
        sqlx::query("UPDATE player_sessions SET
            seconds=seconds+CASE WHEN status='Playing' AND ? THEN max(0,min(?-position,(?-updated)*0.001,6)) ELSE 0 END,
            position=CASE WHEN ? THEN ? ELSE position END,updated=CASE WHEN ? THEN max(updated,?) ELSE updated END,
            status=CASE WHEN status='Completed' OR (status='Interrupted' AND ?='In progress') THEN status ELSE coalesce(?,status) END,
            problems=problems+? WHERE id=?")
            .bind(sample && !matches!(k, "seek" | "skip_intro" | "seeked")).bind(self.position).bind(sample_time).bind(sample).bind(self.position).bind(sample).bind(sample_time).bind(status).bind(status).bind(problem).bind(sid).execute(&mut *c).await?;
        sqlx::query("UPDATE playouts SET updated=CASE WHEN latest=? THEN max(updated,?) ELSE updated END,problems=problems+? WHERE id=?")
            .bind(sid).bind(t).bind(problem).bind(&self.playout).execute(&mut *c).await?;
        Ok(())
    }
}

async fn prune(db: &SqlitePool, cfg: &Settings) -> anyhow::Result<()> {
    let cutoff = |days: u32| millis() - i64::from(days) * 86_400_000;
    if cfg.event_days > 0 {
        let t = cutoff(cfg.event_days);
        sqlx::query("DELETE FROM playback_events WHERE time<?")
            .bind(t)
            .execute(db)
            .await?;
        sqlx::query("DELETE FROM playback_jobs WHERE started<? AND NOT EXISTS(SELECT 1 FROM playback_events WHERE job=playback_jobs.id) AND session IN (SELECT id FROM player_sessions WHERE updated<?)").bind(t).bind(t).execute(db).await?;
    }
    if cfg.history_days > 0 {
        sqlx::query("DELETE FROM playouts WHERE updated<? AND NOT EXISTS(SELECT 1 FROM player_sessions WHERE playout=playouts.id AND status IN ('Starting','Playing','Paused'))").bind(cutoff(cfg.history_days)).execute(db).await?;
    }
    Ok(())
}
pub async fn retention(a: App) {
    loop {
        let cfg = a.settings.read().await.clone();
        if let Err(e) = prune(&a.db, &cfg).await {
            tracing::warn!("History retention: {e}")
        }
        tokio::time::sleep(Duration::from_secs(3600)).await;
    }
}

async fn rows<'a>(
    q: sqlx::query::QueryScalar<'a, sqlx::Sqlite, String, sqlx::sqlite::SqliteArguments<'a>>,
    db: &SqlitePool,
) -> Result<Vec<Value>> {
    q.fetch_all(db)
        .await?
        .iter()
        .map(|s| Ok(serde_json::from_str(s)?))
        .collect()
}

pub async fn query(
    State(a): State<App>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    auth::user(&a, &h).await?.require_admin()?;
    let db = &a.db;
    let sid = field(&v, "session");
    let id = field(&v, "id");
    if !sid.is_empty() {
        let events=rows(sqlx::query_scalar("SELECT json_object('id',e.id,'time',e.time,'kind',e.kind,'position',e.position,
            'data',json(e.details),'job',e.job,'settings',json(j.details)) FROM playback_events e LEFT JOIN playback_jobs j ON j.id=e.job
            WHERE e.session=? AND e.id>? ORDER BY e.id LIMIT 100").bind(sid).bind(v["after"].as_i64().unwrap_or(0)),db).await?;
        return Ok(Json(json!(events)));
    }
    const SUMMARY: &str = "SELECT json_object('id',p.id,'title',p.title,'viewer',u.name,'cover',json_extract(m.info,'$.cover'),
        'device',s.device,'updated',p.updated,'position',s.position,'duration',p.duration,'status',s.status,'problems',p.problems,
        'devices',(SELECT count(DISTINCT device) FROM player_sessions WHERE playout=p.id),
        'seconds',(SELECT sum(seconds) FROM player_sessions WHERE playout=p.id))
        FROM playouts p JOIN users u ON u.id=p.viewer JOIN player_sessions s ON s.id=p.latest
        LEFT JOIN sourced_media m ON m.id=p.media AND m.available=1";
    if !id.is_empty() {
        let detail = format!("{SUMMARY} WHERE p.id=?");
        let items = rows(sqlx::query_scalar(&detail).bind(id), db).await?;
        let sessions=rows(sqlx::query_scalar("SELECT json_object('id',id,'device',device,'started',started,'updated',updated,'seconds',seconds,'status',status,'problems',problems) FROM player_sessions WHERE playout=? ORDER BY started DESC,rowid DESC").bind(id),db).await?;
        return Ok(Json(json!({"item":items.first(),"sessions":sessions})));
    }
    let list = format!(
        "{SUMMARY}
        WHERE instr(lower(p.title),lower(?1))>0 AND (?2='' OR u.name=?2)
        AND (?3='' OR EXISTS(SELECT 1 FROM player_sessions WHERE playout=p.id AND device=?3))
        AND p.updated>=?4 AND (?5=0 OR p.problems>0 OR s.status='Interrupted')
        ORDER BY p.updated DESC,p.id LIMIT 31 OFFSET ?6"
    );
    let items = rows(
        sqlx::query_scalar(&list)
            .bind(field(&v, "search"))
            .bind(field(&v, "viewer"))
            .bind(field(&v, "device"))
            .bind(v["since"].as_i64().unwrap_or_default())
            .bind(v["issues"] == true)
            .bind(v["offset"].as_i64().unwrap_or_default().max(0)),
        db,
    )
    .await?;
    let devices: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT device FROM player_sessions ORDER BY device")
            .fetch_all(db)
            .await?;
    Ok(Json(json!({"items":items,"devices":devices})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rotation_and_restart_leave_resume_and_watched_state_intact() -> anyhow::Result<()> {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await?;
        sqlx::migrate!().run(&db).await?;
        let recorder = start(db.clone()).await?;
        recorder.record(
            "p",
            "s",
            "j",
            0.,
            "open",
            json!({"user":"u","media":"m","title":"Sample","device":"TV","duration":100}),
        );
        recorder.record("p", "s", "j", 0., "play", json!({"mode":"Direct play"}));
        recorder.record(
            "p",
            "s",
            "j",
            4.,
            "client",
            json!({"kind":"playing","seq":1}),
        );
        recorder.record(
            "p",
            "s",
            "j",
            0.,
            "late_client",
            json!({"kind":"pause","seq":2}),
        );
        recorder.flush().await;
        let session = || {
            sqlx::query_as::<_, (String, f64)>("SELECT status,position FROM player_sessions")
                .fetch_one(&db)
        };
        assert_eq!(session().await?, ("Playing".into(), 4.));
        drop(recorder);
        let _restart = start(db.clone()).await?;
        assert_eq!(session().await?, ("Interrupted".into(), 4.));
        let issue: (i64,String) = sqlx::query_as(
            "SELECT p.problems,e.kind FROM playouts p JOIN playback_events e ON e.session=p.latest ORDER BY e.id DESC LIMIT 1"
        ).fetch_one(&db).await?;
        assert_eq!(issue, (1, "server_interrupted".into()));
        sqlx::raw_sql("INSERT INTO users(id,name,admin) VALUES('u','Viewer',0);
            INSERT INTO media VALUES('m','Movie','',1,'{}',0,1);
            INSERT INTO progress(user,media,position,updated,watched,playout) VALUES('u','m',4,0,1,'p');
            UPDATE player_sessions SET updated=0;
            UPDATE playouts SET updated=0;
            UPDATE playback_events SET time=0;
            UPDATE playback_jobs SET started=0;").execute(&db).await?;
        prune(&db, &Settings::default()).await?;
        let counts:(i64,i64,i64)=sqlx::query_as("SELECT (SELECT count(*) FROM playback_events),(SELECT count(*) FROM playback_jobs),(SELECT count(*) FROM playouts)").fetch_one(&db).await?;
        assert_eq!(counts, (0, 0, 1));
        prune(
            &db,
            &Settings {
                history_days: 1,
                ..Default::default()
            },
        )
        .await?;
        assert!(session().await.is_err());
        let progress: (f64, bool, Option<String>) =
            sqlx::query_as("SELECT position,watched,playout FROM progress")
                .fetch_one(&db)
                .await?;
        assert_eq!(progress, (4., true, None));
        Ok(())
    }
}
