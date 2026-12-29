//! The installed TV app runs outside the browser origin. These routes never
//! use browser cookies. Approval stays on the passkey-authenticated origin.
use super::*;
use axum::http::{Method, header};
use std::collections::{HashMap, VecDeque};
use tower_http::cors::{Any, CorsLayer};

const PAIR_TTL: i64 = 300;
const ACCESS_TTL: i64 = 900;
const DEVICE_TTL: i64 = 90 * 86400;

struct Pending {
    expires: i64,
    code: String,
    approved_by: Option<String>,
    last_poll: i64,
}

#[derive(Default)]
pub struct Pairings {
    pending: HashMap<String, Pending>,
    starts: VecDeque<i64>,
    attempts: VecDeque<i64>,
}

fn limit(events: &mut VecDeque<i64>, max: usize) -> Result<()> {
    let time = now();
    while events.front().is_some_and(|t| time - t >= 60) {
        events.pop_front();
    }
    require(
        events.len() < max,
        "Too many pairing attempts. Try again in a minute.",
    )?;
    events.push_back(time);
    Ok(())
}

pub fn routes(app: &App) -> Router<App> {
    viewer_routes()
        .route("/profile", get(profile))
        .route("/preferences", post(preferences))
        .route("/logout", post(logout))
        .route_layer(axum::middleware::from_fn_with_state(
            app.clone(),
            authenticate,
        ))
        .route("/pair/start", post(start))
        .route("/pair/poll", post(poll))
        .route("/refresh", post(refresh))
        .route("/media/{grant}/{sid}/{job}/{file}", get(stream::tv_serve))
        // Packaged file origins vary by firmware. Do not allow credentials.
        .layer(
            CorsLayer::new()
                .allow_origin(Any)
                .allow_methods([Method::GET, Method::HEAD, Method::POST])
                .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::RANGE]),
        )
}

async fn start(State(a): State<App>, Json(_): Json<Value>) -> Result<Json<Value>> {
    let mut state = a.pairing.lock().await;
    limit(&mut state.starts, 12)?;
    state.pending.retain(|_, p| p.expires > now());
    let code = loop {
        const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let mut bytes = [0; 8];
        openssl::rand::rand_bytes(&mut bytes)?;
        let value: String = bytes
            .iter()
            .map(|b| ALPHABET[(b & 31) as usize] as char)
            .collect();
        if !state.pending.values().any(|p| p.code == value) {
            break value;
        }
    };
    let device = secret();
    state.pending.insert(
        digest(&device),
        Pending {
            expires: now() + PAIR_TTL,
            code: code.clone(),
            approved_by: None,
            last_poll: 0,
        },
    );
    Ok(Json(
        json!({"code":code,"device":device,"expires":PAIR_TTL,"interval":2,"version":1}),
    ))
}

pub async fn approve(
    State(a): State<App>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let u = auth::user(&a, &h).await?;
    let code = field(&v, "code")
        .trim()
        .replace('-', "")
        .to_ascii_uppercase();
    let mut state = a.pairing.lock().await;
    limit(&mut state.attempts, 20)?;
    let p = state
        .pending
        .values_mut()
        .find(|p| p.code == code && p.approved_by.is_none() && p.expires > now())
        .ok_or(Error::Bad(
            "Code expired or invalid. Check the TV and try again.",
        ))?;
    p.approved_by = Some(u.session);
    Ok(Json(json!({})))
}

fn credentials(access: String, refresh: String) -> Json<Value> {
    Json(json!({"access":access,"refresh":refresh,"expires":ACCESS_TTL,"version":1}))
}

async fn poll(State(a): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    let key = digest(field(&v, "device"));
    let login = {
        let mut state = a.pairing.lock().await;
        let Some(p) = state.pending.get_mut(&key).filter(|p| p.expires > now()) else {
            return Ok(Json(json!({"expired":true})));
        };
        let Some(login) = p.approved_by.take() else {
            let slow = now() - p.last_poll < 2;
            p.last_poll = now();
            return Ok(Json(
                json!({"pending":true,"interval":if slow {5} else {2}}),
            ));
        };
        state.pending.remove(&key);
        login
    };
    let session = id();
    let access = secret();
    let refresh = secret();
    let mut tx = a.db.begin().await?;
    // Invalidate outstanding approvals on account recovery, suspension or logout.
    let inserted = sqlx::query(
        "INSERT INTO sessions(id,user,agent,expires)
        SELECT ?,user,'Samsung TV',? FROM sessions JOIN users ON sessions.user=users.id
        WHERE sessions.id=? AND expires>unixepoch() AND suspended=0",
    )
    .bind(&session)
    .bind(now() + DEVICE_TTL)
    .bind(login)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() != 1 {
        return Err(Error::Login);
    }
    sqlx::query(
        "INSERT INTO tv_devices(session,access_hash,refresh_hash,access_expires) VALUES(?,?,?,?)",
    )
    .bind(session)
    .bind(digest(&access))
    .bind(digest(&refresh))
    .bind(now() + ACCESS_TTL)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(credentials(access, refresh))
}

async fn refresh(State(a): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    let access = secret();
    let refresh = secret();
    let mut tx = a.db.begin().await?;
    // Atomic consume-and-rotate. Keep the stable login ID for in-flight playback.
    let session: String = sqlx::query_scalar(
        "UPDATE tv_devices SET access_hash=?,refresh_hash=?,access_expires=?
        WHERE refresh_hash=? AND session IN (
            SELECT sessions.id FROM sessions JOIN users ON users.id=sessions.user
            WHERE suspended=0 AND expires>unixepoch()
        ) RETURNING session",
    )
    .bind(digest(&access))
    .bind(digest(&refresh))
    .bind(now() + ACCESS_TTL)
    .bind(digest(field(&v, "refresh")))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Error::Login)?;
    sqlx::query("UPDATE sessions SET expires=? WHERE id=?")
        .bind(now() + DEVICE_TTL)
        .bind(session)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(credentials(access, refresh))
}

async fn authenticate(
    State(a): State<App>,
    mut req: Request,
    next: axum::middleware::Next,
) -> Result<Response> {
    let access = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(Error::Login)?;
    let user = sqlx::query_as::<_, auth::User>(
        "SELECT users.id,name,0 admin,session
        FROM tv_devices JOIN sessions ON sessions.id=session JOIN users ON users.id=sessions.user
        WHERE access_hash=? AND access_expires>unixepoch() AND expires>unixepoch() AND suspended=0",
    )
    .bind(digest(access))
    .fetch_optional(&a.db)
    .await?
    .ok_or(Error::Login)?;
    req.extensions_mut().insert(auth::Viewer { user, tv: true });
    Ok(next.run(req).await)
}

async fn profile(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
) -> Result<Json<Value>> {
    let (prefs, device): (String, String) = sqlx::query_as(
        "SELECT prefs,agent FROM sessions JOIN users ON user=users.id WHERE sessions.id=?",
    )
    .bind(viewer.user.session)
    .fetch_one(&a.db)
    .await?;
    Ok(Json(json!({
        "version": 1,
        "serverVersion": SERVER_VERSION,
        "name": viewer.user.name,
        "device": device,
        "prefs": serde_json::from_str::<Value>(&prefs)?,
        "canSavePreferences": true,
    })))
}

// This grant permits playback settings only. Account management, including
// the choice of user, stays outside the paired-device API.
async fn preferences(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
    Json(settings): Json<Value>,
) -> Result<Json<Value>> {
    let valid = settings.as_object().is_some_and(|fields| {
        !fields.is_empty()
            && fields.iter().all(|(key, value)| {
                let text = value.as_str().unwrap_or_default();
                match key.as_str() {
                    "quality" => matches!(
                        text,
                        "Auto" | "Original" | "2160p" | "1080p" | "720p" | "480p"
                    ),
                    "subtitles" => matches!(text, "Off" | "English" | "Swedish"),
                    "font" => matches!(text, "Sans serif" | "Serif" | "Monospace"),
                    "size" => matches!(text, "Small" | "Medium" | "Large" | "Extra large"),
                    "weight" => matches!(text, "Regular" | "Medium" | "Bold"),
                    "edge" => matches!(text, "None" | "Shadow" | "Outline"),
                    "overlap" => {
                        matches!(text, "Stack both" | "Trim brief overlaps" | "Newest only")
                    }
                    "color" | "background" => {
                        text.len() == 7
                            && text.starts_with('#')
                            && text[1..].bytes().all(|b| b.is_ascii_hexdigit())
                    }
                    "position" => matches!(value.as_u64(), Some(5..=40)),
                    "opacity" => matches!(value.as_u64(), Some(0..=100)),
                    _ => false,
                }
            })
    });
    require(valid, "Invalid playback preferences")?;
    sqlx::query("UPDATE users SET prefs=json_patch(prefs,?) WHERE id=?")
        .bind(settings.to_string())
        .bind(viewer.user.id)
        .execute(&a.db)
        .await?;
    Ok(Json(json!({})))
}

async fn logout(
    State(a): State<App>,
    Extension(viewer): Extension<auth::Viewer>,
) -> Result<Json<Value>> {
    let u = viewer.user;
    sqlx::query("DELETE FROM sessions WHERE id=?")
        .bind(&u.session)
        .execute(&a.db)
        .await?;
    stream::end_access(&a, &u.id, Some(&u.session)).await;
    Ok(Json(json!({})))
}
