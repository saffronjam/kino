use super::*;
use axum::response::sse::{Event, Sse};
use kino_protocol::{Command, command::Action};
use library::sources;
use std::convert::Infallible;
pub async fn events(State(a): State<App>, h: HeaderMap) -> Result<Response> {
    auth::user(&a, &h).await?.require_admin()?;
    let events = async_stream::stream! {
        loop {
            if !auth::user(&a, &h).await.is_ok_and(|u| u.admin) { break; }
            let mut snapshot = {
                let pool = a.pool.lock().await;
                let workers:Value = pool.workers.iter().map(|(id,w)| (
                    id.clone(), json!({"inventory":w.inventory,"usage":w.usage,"last":w.last,"probing":w.probing})
                )).collect();
                json!({"time":now(),"workers":workers,"sessions":pool.sessions.values().collect::<Vec<_>>()})
            };
            snapshot["server"] = json!(&*a.usage.read().await);
            snapshot["job"] = json!(&*a.library.jobs.lock().await);
            yield Ok::<_,Infallible>(Event::default().data(snapshot.to_string()));
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    };
    Ok(Sse::new(events).into_response())
}
fn invite_label(v: &Value) -> Result<&str> {
    let name = field(v, "name").trim();
    require(
        name.chars().count() <= 64 && !name.chars().any(char::is_control),
        "Use up to 64 characters on one line",
    )?;
    Ok(name)
}

pub async fn action(
    State(a): State<App>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::user(&a, &h).await?;
    user.require_admin()?;
    let key = field(&v, "id");
    let op = field(&v, "action");
    match op {
        "worker" | "invite" | "recover" => {
            let target = if op == "recover" { key } else { "" };
            let label = if op == "invite" {
                invite_label(&v)?
            } else {
                ""
            };
            let token = auth::ticket(&a.db, op, target, label).await?;
            let link = if op == "worker" {
                token
            } else {
                format!("{}/#{op}/{token}", a.origin)
            };
            return Ok(Json(json!({"link":link})));
        }
        "rename-invite" => {
            let updated = sqlx::query(
                "UPDATE tickets SET label=? WHERE id=? AND kind='invite' AND expires>unixepoch()",
            )
            .bind(invite_label(&v)?)
            .bind(key)
            .execute(&a.db)
            .await?;
            require(
                updated.rows_affected() == 1,
                "This invite is no longer pending",
            )?;
        }
        "cancel" => {
            sqlx::query("DELETE FROM tickets WHERE id=?")
                .bind(key)
                .execute(&a.db)
                .await?;
        }
        "role" | "suspend" => {
            require(key != user.id, "You cannot change your own access")?;
            let mut tx = a.db.begin().await?;
            let query = if op == "role" {
                "UPDATE users SET admin=NOT admin WHERE id=?"
            } else {
                "UPDATE users SET suspended=NOT suspended WHERE id=?"
            };
            sqlx::query(query).bind(key).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM sessions WHERE user=?")
                .bind(key)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM tickets WHERE target=?")
                .bind(key)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            stream::end_access(&a, key, None).await;
        }
        "policy" => {
            let p: Policy = serde_json::from_value(v["value"].clone())?;
            require(
                (1..=64).contains(&p.limit)
                    && p.devices.values().all(|d| (1..=64).contains(&d.limit)),
                "Capacity must be between 1 and 64",
            )?;
            sqlx::query("UPDATE workers SET policy=? WHERE id=? AND revoked=0")
                .bind(serde_json::to_string(&p)?)
                .bind(key)
                .execute(&a.db)
                .await?;
            if let Some(w) = a.pool.lock().await.workers.get_mut(key) {
                w.policy = p;
            }
        }
        "probe" => {
            let mut pool = a.pool.lock().await;
            require(
                !pool
                    .sessions
                    .values()
                    .any(|s| s.worker == key && s.working()),
                "Wait for playback to finish",
            )?;
            let w = pool
                .workers
                .get_mut(key)
                .ok_or(Error::Bad("Worker offline"))?;
            require(!w.probing, "Probe already running")?;
            w.send
                .try_send(Ok(Command {
                    action: Action::Probe.into(),
                    ..Default::default()
                }))
                .map_err(|_| Error::Bad("Worker busy"))?;
            w.probing = true;
        }
        "revoke" => {
            sqlx::query("UPDATE workers SET revoked=1 WHERE id=?")
                .bind(key)
                .execute(&a.db)
                .await?;
            a.pool.lock().await.disconnect(key);
        }
        "settings" => {
            let cfg: Settings = serde_json::from_value(v["value"].clone())?;
            require(
                (1..=64).contains(&cfg.streams)
                    && cfg.max_preparations <= 16
                    && (12..=300).contains(&cfg.ahead)
                    && (1..=1440).contains(&cfg.scan_minutes)
                    && cfg.history_days <= 36500
                    && cfg.event_days <= 36500
                    && ["en", "sv"].contains(&cfg.language.as_str())
                    && cfg.order.len() == 3
                    && Settings::default()
                        .order
                        .iter()
                        .all(|e| cfg.order.contains(e)),
                "Invalid settings",
            )?;
            sqlx::query("INSERT OR REPLACE INTO config VALUES('settings',?)")
                .bind(serde_json::to_string(&cfg)?)
                .execute(&a.db)
                .await?;
            *a.settings.write().await = cfg;
        }
        "folders" => {
            let folders = sources::folders(&a.media, key).await?;
            let sources = sources::load(&a.db).await?;
            return Ok(Json(json!({"folders":folders,"sources":sources})));
        }
        "source-health" => return Ok(Json(sources::health::list(&a).await?)),
        "sources" => sources::save(&a, &v["value"], false).await?,
        "add-source" => {
            sources::save(&a, &v["value"], true).await?;
            return Ok(Json(json!({})));
        }
        "scan" => a.library.enqueue(library::ScanAction::Scan).await,
        "refresh" => a.library.enqueue(library::ScanAction::Refresh).await,
        "scan-source" => {
            let path = v["id"]
                .as_str()
                .ok_or(Error::Bad("Choose a library source"))?;
            require(
                sources::load(&a.db)
                    .await?
                    .iter()
                    .any(|source| source.path == path),
                "Choose a configured library source",
            )?;
            a.library
                .enqueue(library::ScanAction::Source(path.to_owned()))
                .await;
        }
        "cancel-job" => a.library.cancel(key).await?,
        "pause" => {
            let paused = v["value"]
                .as_bool()
                .ok_or(Error::Bad("Expected pause state"))?;
            a.library.set_paused(paused).await?;
        }
        "numbering" | "reset-numbering" | "episode-options" => {
            if let Some(result) = library::numbering::change(&a, op, key, &v["value"]).await? {
                return Ok(Json(result));
            }
        }
        "matches" | "resolve" => {
            let (path, info): (String, String) =
                sqlx::query_as("SELECT path,info FROM sourced_media WHERE id=?")
                    .bind(key)
                    .fetch_one(&a.db)
                    .await?;
            let mut m: kino_media::Media = serde_json::from_str(&info)?;
            require(m.duration > 0., "Cannot identify unreadable video")?;
            let title = field(&v, "title").trim();
            require(!title.is_empty() && title.len() < 300, "Invalid title")?;
            m.title = title.into();
            m.year = v["year"].as_u64().map(|y| y as u32);
            if op == "matches" {
                let results = providers::tmdb::candidates(&a, &m)
                    .await
                    .map_err(|_| Error::Bad("Could not load TMDB matches"))?;
                return Ok(Json(json!(results)));
            }
            let _writing = a.library.artwork_writes.read().await;
            m.identified = true;
            m.backdrop = None;
            m.tmdb = v["tmdb"].as_u64();
            m.issue.clear();
            if m.tmdb.is_some() {
                require(
                    providers::status(&a).await["TMDB_TOKEN"]["set"] == true,
                    "TMDB is not configured",
                )?;
                providers::tmdb::Resolver::default()
                    .metadata(
                        &a,
                        &mut m,
                        &path,
                        &providers::tmdb::Rules::load(&a.db).await?,
                    )
                    .await
                    .map_err(|_| Error::Bad("Could not load this title from TMDB"))?;
                library::artwork::prepare(&a, &m, &mut Default::default(), None).await?;
            }
            let saved = sqlx::query("UPDATE media SET info=? WHERE id=? AND info=?")
                .bind(serde_json::to_string(&m)?)
                .bind(key)
                .bind(info)
                .execute(&a.db)
                .await?;
            require(
                saved.rows_affected() == 1,
                "The library changed. Try again.",
            )?;
        }
        "credential" => {
            providers::set(&a, key, field(&v, "value")).await?;
        }
        "test" => {
            require(providers::KEYS[..2].contains(&key), "Unknown provider")?;
            providers::test(&a, key).await?;
            return Ok(Json(json!({})));
        }
        "" => {}
        _ => return Err(Error::Bad("Unknown operation")),
    }
    let users: Vec<(String, String, bool, bool)> =
        sqlx::query_as("SELECT id,name,admin,suspended FROM users ORDER BY name")
            .fetch_all(&a.db)
            .await?;
    let tickets: Vec<(String, String, i64, String)> = sqlx::query_as(
        "SELECT id,kind,expires,label FROM tickets WHERE expires>unixepoch() ORDER BY rowid DESC",
    )
    .fetch_all(&a.db)
    .await?;
    let review: Vec<(String, String, String, bool)> = sqlx::query_as(
        "SELECT id,path,info,available FROM sourced_media
         WHERE available=1 AND json_extract(info,'$.issue')!=''",
    )
    .fetch_all(&a.db)
    .await?;
    let sources = sources::load(&a.db).await?;
    let rules: Vec<(String, String, String, String, bool)> =
        sqlx::query_as("SELECT id,label,source,mode,file='' FROM episode_rules ORDER BY label")
            .fetch_all(&a.db)
            .await?;
    let rows: Vec<(String, String, String, String, i64)> =
        sqlx::query_as("SELECT id,name,inventory,policy,expires FROM workers WHERE revoked=0")
            .fetch_all(&a.db)
            .await?;
    let mut workers = Vec::new();
    for (id, name, inv, p, expiry) in rows {
        workers.push(json!({"id":id,"name":name,"inventory":serde_json::from_str::<Value>(&inv)?,"policy":serde_json::from_str::<Policy>(&p)?,"expires":expiry}));
    }
    let integrations = providers::status(&a).await;
    Ok(Json(
        json!({"rules":rules,"users":users,"workers":workers,"tickets":tickets,"integrations":integrations,"review":review,"settings":&*a.settings.read().await,"media":a.media,"sources":sources}),
    ))
}
