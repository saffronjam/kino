use super::*;
use axum::http::HeaderMap;
use serde::Serialize;
use std::collections::HashMap;
use tokio::sync::Mutex;
use webauthn_rs::prelude::*;

#[derive(Clone, Serialize, sqlx::FromRow)]
pub struct User {
    pub id: String,
    pub name: String,
    pub admin: bool,
    #[serde(skip)]
    pub session: String,
}
impl User {
    pub fn require_admin(&self) -> Result<()> {
        if !self.admin {
            return Err(Error::Denied);
        }
        Ok(())
    }
}
enum Challenge {
    Register {
        uid: String,
        name: String,
        kind: String,
        ticket: String,
        session: String,
        state: PasskeyRegistration,
    },
    Login(DiscoverableAuthentication),
}
pub struct Auth {
    web: Webauthn,
    pending: Mutex<HashMap<String, (i64, Challenge)>>,
}
impl Auth {
    pub fn new(origin: &str) -> anyhow::Result<Self> {
        let url = Url::parse(origin)?;
        let domain = url
            .domain()
            .context("Use a DNS name or localhost for passkeys")?;
        anyhow::ensure!(
            url.scheme() == "https" || domain == "localhost",
            "Configure HTTPS"
        );
        Ok(Self {
            web: WebauthnBuilder::new(domain, &url)?
                .rp_name("Kino")
                .build()?,
            pending: Default::default(),
        })
    }
}
#[derive(Clone)]
pub struct Viewer {
    pub user: User,
    pub tv: bool,
}
pub async fn browser(
    State(a): State<App>,
    mut req: Request,
    next: axum::middleware::Next,
) -> Result<Response> {
    let user = user(&a, req.headers()).await?;
    req.extensions_mut().insert(Viewer { user, tv: false });
    Ok(next.run(req).await)
}
pub async fn user(a: &App, h: &HeaderMap) -> Result<User> {
    let cookie = if a.origin.starts_with("https:") {
        "__Host-kino="
    } else {
        "kino="
    };
    let token = h
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').find_map(|s| s.trim().strip_prefix(cookie)))
        .ok_or(Error::Login)?;
    sqlx::query_as("SELECT users.id,name,admin,sessions.id session FROM users JOIN sessions ON users.id=sessions.user WHERE sessions.id=? AND expires>unixepoch() AND suspended=0 AND NOT EXISTS (SELECT 1 FROM tv_devices WHERE session=sessions.id)").bind(digest(token)).fetch_optional(&a.db).await?.ok_or(Error::Login)
}
pub async fn ticket(
    db: &SqlitePool,
    kind: &str,
    target: &str,
    label: &str,
) -> anyhow::Result<String> {
    let token = secret();
    let ttl = match kind {
        "worker" => 600,
        "recover" => 1800,
        _ => 86400,
    };
    let mut tx = db.begin().await?;
    if matches!(kind, "recover" | "bootstrap") {
        sqlx::query("DELETE FROM tickets WHERE kind=? AND target=?")
            .bind(kind)
            .bind(target)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("INSERT INTO tickets (id,kind,target,expires,label) VALUES(?,?,?,?,?)")
        .bind(digest(&token))
        .bind(kind)
        .bind(target)
        .bind(now() + ttl)
        .bind(label)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(token)
}
fn validate(name: &str) -> Result<()> {
    require(
        (2..=40).contains(&name.len())
            && name
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')),
        "Use 2–40 letters, numbers, dots, underscores or hyphens",
    )
}
fn invalid<T>(_: T) -> Error {
    Error::Bad("Passkey verification failed. Try again.")
}
async fn initialized(a: &App) -> Result<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users)")
        .fetch_one(&a.db)
        .await?)
}
pub async fn session(State(a): State<App>, h: HeaderMap) -> Result<Json<Value>> {
    match user(&a, &h).await {
        Ok(u) => Ok(Json(
            json!({"account": account_info(&a,&u).await?, "bootstrapRequired":false}),
        )),
        Err(Error::Login) => Ok(Json(
            json!({"account":null, "bootstrapRequired":!initialized(&a).await?}),
        )),
        Err(e) => Err(e),
    }
}
async fn registration_link(a: &App, ticket: &str) -> Result<Option<(String, String, i64)>> {
    Ok(sqlx::query_as(
        "SELECT kind,target,expires-unixepoch() FROM tickets
         WHERE id=? AND expires>unixepoch() AND (
           kind='invite' OR
           (kind='bootstrap' AND NOT EXISTS(SELECT 1 FROM users)) OR
           (kind='recover' AND EXISTS(SELECT 1 FROM users WHERE id=tickets.target AND suspended=0))
         )",
    )
    .bind(ticket)
    .fetch_optional(&a.db)
    .await?)
}

// Inspect the fragment token without creating a challenge or consuming the link.
pub async fn check_link(State(a): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    let remaining = registration_link(&a, &digest(field(&v, "token")))
        .await?
        .filter(|(kind, _, _)| kind == field(&v, "kind"))
        .map_or(0, |(_, _, seconds)| seconds);
    Ok(Json(json!({"remaining": remaining})))
}

pub async fn start(
    State(a): State<App>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let web = &a.auth.web;
    let (mut opts, state) = if v["login"] == true {
        require(initialized(&a).await?, "Run just bootstrap first")?;
        let (opts, state) = web.start_discoverable_authentication().map_err(invalid)?;
        (json!(opts), Challenge::Login(state))
    } else {
        let mut name = field(&v, "name").trim().to_owned();
        let ticket = digest(field(&v, "token"));
        let (uid, kind, session) = if v["add"] == true {
            let u = user(&a, &h).await?;
            name = u.name;
            (u.id, "add".to_string(), u.session)
        } else {
            let (kind, target, _) = registration_link(&a, &ticket)
                .await?
                .ok_or(Error::Bad("This link has expired or was used."))?;
            let uid = if kind == "recover" {
                name = sqlx::query_scalar("SELECT name FROM users WHERE id=? AND suspended=0")
                    .bind(&target)
                    .fetch_one(&a.db)
                    .await?;
                target
            } else {
                validate(&name)?;
                require(
                    sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users WHERE name=?")
                        .bind(&name)
                        .fetch_one(&a.db)
                        .await?
                        == 0,
                    "Username taken",
                )?;
                id()
            };
            (uid, kind, String::new())
        };
        let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM credentials WHERE user=?")
            .bind(&uid)
            .fetch_all(&a.db)
            .await?;
        let exclude = ids.iter().filter_map(|s| hex::decode(s).ok()).collect();
        let (opts, state) = web
            .start_passkey_registration(
                Uuid::parse_str(&uid).map_err(invalid)?,
                &name,
                &name,
                (kind == "add").then_some(exclude),
            )
            .map_err(invalid)?;
        let mut opts = json!(opts);
        opts["publicKey"]["authenticatorSelection"]["residentKey"] = json!("required");
        opts["publicKey"]["authenticatorSelection"]["requireResidentKey"] = json!(true);
        opts["publicKey"]["authenticatorSelection"]["userVerification"] = json!("required");
        (
            opts,
            Challenge::Register {
                uid,
                name,
                kind,
                ticket,
                session,
                state,
            },
        )
    };
    let key = secret();
    let mut pending = a.auth.pending.lock().await;
    pending.retain(|_, (expiry, _)| *expiry > now());
    require(pending.len() < 256, "Too many pending requests")?;
    pending.insert(key.clone(), (now() + 180, state));
    opts["challengeId"] = json!(key);
    Ok(Json(opts))
}
pub async fn finish(State(a): State<App>, h: HeaderMap, Json(v): Json<Value>) -> Result<Response> {
    let (_, state) = a
        .auth
        .pending
        .lock()
        .await
        .remove(field(&v, "challengeId"))
        .filter(|(t, _)| *t > now())
        .ok_or(Error::Bad("Request expired"))?;
    let web = &a.auth.web;
    let mut tx = a.db.begin().await?;
    let recovery = matches!(&state,Challenge::Register{kind,..} if kind=="recover");
    let user_id = match state {
        Challenge::Login(state) => {
            let response: PublicKeyCredential =
                serde_json::from_value(v["credential"].clone()).map_err(invalid)?;
            let (uid, cred) = web
                .identify_discoverable_authentication(&response)
                .map_err(invalid)?;
            let uid = uid.to_string();
            let cid = hex::encode(cred);
            let record: String =
                sqlx::query_scalar("SELECT secret FROM credentials WHERE user=? AND id=?")
                    .bind(&uid)
                    .bind(&cid)
                    .fetch_optional(&mut *tx)
                    .await?
                    .ok_or(Error::UnknownPasskey)?;
            let mut passkey: Passkey = serde_json::from_str(&record)?;
            let result = web
                .finish_discoverable_authentication_v2(&response, state, &passkey)
                .map_err(invalid)?;
            passkey.update_credential(&result);
            sqlx::query("UPDATE credentials SET secret=? WHERE id=?")
                .bind(serde_json::to_string(&passkey)?)
                .bind(cid)
                .execute(&mut *tx)
                .await?;
            uid
        }
        Challenge::Register {
            uid,
            name,
            kind,
            ticket,
            session,
            state,
        } => {
            let response = serde_json::from_value(v["credential"].clone()).map_err(invalid)?;
            require(
                v["credential"]["clientExtensionResults"]["credProps"]["rk"] != false,
                "This passkey is not discoverable",
            )?;
            let key = web
                .finish_passkey_registration(&response, &state)
                .map_err(invalid)?;
            if kind == "add" {
                require(user(&a, &h).await?.session == session, "Session changed")?;
            } else {
                require(
                    sqlx::query(
                        "DELETE FROM tickets WHERE id=? AND kind=? AND expires>unixepoch()",
                    )
                    .bind(ticket)
                    .bind(&kind)
                    .execute(&mut *tx)
                    .await?
                    .rows_affected()
                        == 1,
                    "Link already used",
                )?;
                if kind == "recover" {
                    for table in ["credentials", "sessions"] {
                        sqlx::query(&format!("DELETE FROM {table} WHERE user=?"))
                            .bind(&uid)
                            .execute(&mut *tx)
                            .await?;
                    }
                } else {
                    if kind == "bootstrap" {
                        require(
                            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users")
                                .fetch_one(&mut *tx)
                                .await?
                                == 0,
                            "Already initialized",
                        )?;
                    }
                    sqlx::query("INSERT INTO users(id,name,admin) VALUES(?,?,?)")
                        .bind(&uid)
                        .bind(name)
                        .bind(kind == "bootstrap")
                        .execute(&mut *tx)
                        .await?;
                }
            }
            sqlx::query("INSERT INTO credentials VALUES(?,?,?,?,unixepoch())")
                .bind(hex::encode(key.cred_id()))
                .bind(&uid)
                .bind("Passkey")
                .bind(serde_json::to_string(&key)?)
                .execute(&mut *tx)
                .await?;
            if kind == "add" {
                tx.commit().await?;
                return Ok(Json(json!({})).into_response());
            }
            uid
        }
    };
    let token = secret();
    if sqlx::query("INSERT INTO sessions SELECT ?,id,?,unixepoch()+2592000 FROM users WHERE id=? AND suspended=0").bind(digest(&token)).bind(h.get("user-agent").and_then(|u|u.to_str().ok()).unwrap_or("Browser").chars().take(180).collect::<String>()).bind(&user_id).execute(&mut *tx).await?.rows_affected()==0{return Err(Error::Denied);}
    tx.commit().await?;
    if recovery {
        stream::end_access(&a, &user_id, None).await;
    }
    Ok((
        [("set-cookie", session_cookie(&a, &token, 2592000))],
        Json(json!({})),
    )
        .into_response())
}
fn session_cookie(a: &App, token: &str, max_age: u32) -> String {
    let (prefix, secure) = if a.origin.starts_with("https:") {
        ("__Host-", "; Secure")
    } else {
        ("", "")
    };
    format!("{prefix}kino={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age}{secure}")
}
pub async fn account(State(a): State<App>, h: HeaderMap, Json(v): Json<Value>) -> Result<Response> {
    let u = user(&a, &h).await?;
    let mut headers = HeaderMap::new();
    let key = field(&v, "id");
    let label = field(&v, "name").trim();
    match field(&v, "action") {
        "rename" => {
            validate(label)?;
            sqlx::query("UPDATE users SET name=? WHERE id=?")
                .bind(label)
                .bind(&u.id)
                .execute(&a.db)
                .await?;
        }
        "label" => {
            require(!label.is_empty() && label.len() < 80, "Invalid label")?;
            sqlx::query("UPDATE credentials SET label=? WHERE id=? AND user=?")
                .bind(label)
                .bind(key)
                .bind(&u.id)
                .execute(&a.db)
                .await?;
        }
        "remove" => {
            require(sqlx::query("DELETE FROM credentials WHERE user=? AND id=? AND (SELECT count(*) FROM credentials WHERE user=?)>1").bind(&u.id).bind(key).bind(&u.id).execute(&a.db).await?.rows_affected()==1,"Keep one passkey")?;
        }
        "device" => {
            require(!label.is_empty() && label.len() < 80, "Invalid device name")?;
            sqlx::query("UPDATE sessions SET agent=? WHERE id=? AND user=? AND id IN (SELECT session FROM tv_devices)")
                .bind(label).bind(key).bind(&u.id).execute(&a.db).await?;
        }
        "logout" | "revoke" => {
            let login = if v["action"] == "logout" {
                &u.session
            } else {
                key
            };
            sqlx::query("DELETE FROM sessions WHERE user=? AND id=?")
                .bind(&u.id)
                .bind(login)
                .execute(&a.db)
                .await?;
            stream::end_access(&a, &u.id, Some(login)).await;
            // Drop this session's cache key as well as revoking the session.
            if login == u.session {
                headers.insert("set-cookie", session_cookie(&a, "", 0).parse().unwrap());
            }
        }
        "prefs" => {
            sqlx::query("UPDATE users SET prefs=? WHERE id=?")
                .bind(v["prefs"].to_string())
                .bind(&u.id)
                .execute(&a.db)
                .await?;
        }
        _ => {}
    }
    Ok((headers, Json(account_info(&a, &u).await?)).into_response())
}
async fn account_info(a: &App, u: &User) -> Result<Value> {
    let keys: Vec<(String, String, i64)> =
        sqlx::query_as("SELECT id,label,created FROM credentials WHERE user=?")
            .bind(&u.id)
            .fetch_all(&a.db)
            .await?;
    let sessions: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id,agent,expires FROM sessions WHERE user=? AND expires>unixepoch() AND id NOT IN (SELECT session FROM tv_devices)",
    )
    .bind(&u.id)
    .fetch_all(&a.db)
    .await?;
    let devices: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id,agent,expires FROM sessions JOIN tv_devices ON id=session WHERE user=? AND expires>unixepoch()",
    ).bind(&u.id).fetch_all(&a.db).await?;
    let prefs: String = sqlx::query_scalar("SELECT prefs FROM users WHERE id=?")
        .bind(&u.id)
        .fetch_one(&a.db)
        .await?;
    Ok(json!({
        "serverVersion": SERVER_VERSION,
        "user": u,
        "keys": keys,
        "sessions": sessions,
        "devices": devices,
        "current": u.session,
        "prefs": serde_json::from_str::<Value>(&prefs)?,
    }))
}
