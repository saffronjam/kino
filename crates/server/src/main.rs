mod admin;
mod auth;
mod history;
mod library;
mod pki;
mod providers;
mod stream;
mod tv;
use anyhow::Context;
use axum::{
    Extension, Json, Router,
    extract::{Path as Param, Request, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use clap::{Parser, Subcommand};
use kino_core::*;
use kino_protocol::scheduler_server::SchedulerServer;
use rust_embed::RustEmbed;
use serde_json::{Value, json};
use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode},
};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::sync::RwLock;

const SERVER_VERSION: &str = match option_env!("KINO_VERSION") {
    Some(tag) if !tag.is_empty() => tag,
    _ => "local",
};

#[derive(Debug)]
enum Error {
    Login,
    UnknownPasskey,
    PlaybackExpired,
    Denied,
    Bad(&'static str),
    Internal(anyhow::Error),
}
impl<E: Into<anyhow::Error>> From<E> for Error {
    fn from(e: E) -> Self {
        Self::Internal(e.into())
    }
}
type Result<T> = std::result::Result<T, Error>;
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let (status, msg) = match self {
            Self::Login => (401, "Sign in again"),
            Self::UnknownPasskey => (401, "Passkey not recognized"),
            Self::PlaybackExpired => (410, "Playback session expired"),
            Self::Denied => (403, "Access denied"),
            Self::Bad(m) => (400, m),
            Self::Internal(e) => {
                tracing::error!("{e:#}");
                (500, "Kino could not complete this request")
            }
        };
        (
            StatusCode::from_u16(status).unwrap(),
            Json(json!({"error":msg})),
        )
            .into_response()
    }
}
fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}
fn require(ok: bool, msg: &'static str) -> Result<()> {
    if !ok {
        return Err(Error::Bad(msg));
    }
    Ok(())
}
#[derive(Parser)]
#[command(version)]
struct Args {
    #[arg(long, env = "KINO_BIND", default_value = "127.0.0.1:8080")]
    bind: std::net::SocketAddr,
    #[arg(long, env = "KINO_WORKER_BIND", default_value = "127.0.0.1:7443")]
    worker_bind: std::net::SocketAddr,
    #[arg(
        long,
        env = "KINO_WORKER_URL",
        default_value = "https://localhost:7443"
    )]
    worker_url: String,
    #[arg(long, env = "KINO_DATA", default_value = ".kino/server")]
    data: PathBuf,
    #[arg(long, env = "KINO_MEDIA", default_value = ".kino/media")]
    media: PathBuf,
    #[arg(long, env = "KINO_ORIGIN", default_value = "http://localhost:8080")]
    origin: String,
    #[command(subcommand)]
    cmd: Option<Operation>,
}
#[derive(Subcommand)]
enum Operation {
    Bootstrap,
    Recover { name: String },
    JoinToken,
}
struct Server {
    history: history::Recorder,
    db: SqlitePool,
    dir: PathBuf,
    media: PathBuf,
    origin: String,
    auth: auth::Auth,
    pairing: tokio::sync::Mutex<tv::Pairings>,
    pki: pki::Pki,
    pool: tokio::sync::Mutex<stream::Pool>,
    settings: RwLock<Settings>,
    library: library::Library,
    usage: RwLock<Usage>,
    http: reqwest::Client,
}
type App = Arc<Server>;
#[derive(RustEmbed)]
#[folder = "../../web/dist/"]
struct Assets;
async fn assets(uri: axum::http::Uri) -> Response {
    let file = match uri.path() {
        "/" => "index.html",
        p => p.trim_start_matches('/'),
    };
    if let Some(asset) = Assets::get(file) {
        return (
            [(
                "content-type",
                mime_guess::from_path(file)
                    .first_or_octet_stream()
                    .to_string(),
            )],
            asset.data,
        )
            .into_response();
    }
    StatusCode::NOT_FOUND.into_response()
}
// Only these viewer operations are shared with paired TVs.
fn viewer_routes() -> Router<App> {
    Router::new()
        .route("/library", get(library::list))
        .route("/library/dismiss", post(library::dismiss))
        .route("/library/watched", post(library::set_watched))
        .route("/assets/{id}/{file}", get(library::asset))
        .route("/artwork/{key}/{file}", get(library::artwork::serve))
        .route("/prepare", post(stream::prepare))
        .route("/play", post(stream::play))
        .route("/heartbeat", post(stream::heartbeat))
}

async fn security(State(a): State<App>, req: Request, next: axum::middleware::Next) -> Response {
    if !req.uri().path().starts_with("/api/tv/")
        && !matches!(
            *req.method(),
            axum::http::Method::GET | axum::http::Method::HEAD
        )
        && !(req.uri().path() == "/api/enroll" && !req.headers().contains_key("origin"))
        && req.headers().get("origin").and_then(|v| v.to_str().ok()) != Some(&a.origin)
    {
        return Error::Denied.into_response();
    }
    let api = req.uri().path().starts_with("/api/");
    let mut response = next.run(req).await;
    let h = response.headers_mut();
    if api && !h.contains_key("cache-control") {
        h.insert("cache-control", "private, no-store".parse().unwrap());
    }
    h.insert("x-content-type-options", "nosniff".parse().unwrap());
    h.insert("referrer-policy", "no-referrer".parse().unwrap());
    h.insert("x-frame-options", "DENY".parse().unwrap());
    h.insert("content-security-policy","default-src 'self'; font-src 'self' data:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'".parse().unwrap());
    response
}
async fn database(dir: &Path) -> anyhow::Result<SqlitePool> {
    let db = SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(dir.join("kino.db"))
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .busy_timeout(Duration::from_secs(8)),
    )
    .await?;
    sqlx::migrate!().run(&db).await?;
    Ok(db)
}
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "kino_server=info".into()),
        )
        .init();
    let args = Args::parse();
    std::fs::create_dir_all(&args.data)?;
    let dir = args.data.canonicalize()?;
    let db = database(&dir).await?;
    if let Some(command) = args.cmd {
        let (kind, target) = match command {
            Operation::JoinToken => ("worker", String::new()),
            Operation::Bootstrap => {
                anyhow::ensure!(
                    sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users")
                        .fetch_one(&db)
                        .await?
                        == 0,
                    "Kino already has an administrator"
                );
                ("bootstrap", String::new())
            }
            Operation::Recover { name } => (
                "recover",
                sqlx::query_scalar("SELECT id FROM users WHERE name=? AND suspended=0")
                    .bind(name)
                    .fetch_one(&db)
                    .await?,
            ),
        };
        let token = auth::ticket(&db, kind, &target, "").await?;
        if kind == "worker" {
            println!("{token}");
        } else {
            println!("{}/#{kind}/{token}", args.origin);
        }
        return Ok(());
    }
    let lock = std::fs::File::create(dir.join("server.lock"))?;
    lock.try_lock()
        .context("Another server is using this state directory")?;
    let _playback = playback::start(&dir)?;
    let media = args
        .media
        .canonicalize()
        .context("Set KINO_MEDIA to an existing media directory")?;
    anyhow::ensure!(
        media.is_dir() && !dir.starts_with(&media) && !media.starts_with(&dir),
        "Keep media separate from Kino state"
    );
    let auth = auth::Auth::new(&args.origin)?;
    let pki = pki::Pki::load(&dir, &db, args.worker_url).await?;
    let settings =
        sqlx::query_scalar::<_, String>("SELECT value FROM config WHERE name='settings'")
            .fetch_optional(&db)
            .await?
            .map(|v| serde_json::from_str(&v))
            .transpose()?
            .unwrap_or_default();
    let cache = dir.join("streams");
    if cache.exists() {
        std::fs::remove_dir_all(&cache)?;
    }
    std::fs::create_dir_all(cache)?;
    let app = Arc::new(Server {
        history: history::start(db.clone()).await?,
        db,
        dir,
        media,
        auth,
        pairing: Default::default(),
        pki,
        origin: args.origin,
        pool: Default::default(),
        settings: RwLock::new(settings),
        library: Default::default(),
        usage: Default::default(),
        http: reqwest::Client::builder()
            .timeout(Duration::from_secs(18))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
    });
    library::artwork::initialize(&app.dir, &app.db).await?;
    let router = Router::new()
        .route("/api/session", get(auth::session))
        .route("/api/link", post(auth::check_link))
        .route("/api/start", post(auth::start))
        .route("/api/finish", post(auth::finish))
        .route("/api/account", post(auth::account))
        .route("/api/enroll", post(stream::enroll))
        .route("/api/pair", post(tv::approve))
        .nest(
            "/api",
            viewer_routes().route_layer(axum::middleware::from_fn_with_state(
                app.clone(),
                auth::browser,
            )),
        )
        .route("/api/stream/{sid}/{job}/{file}", get(stream::serve))
        .route("/api/admin", post(admin::action))
        .route("/api/admin/history", post(history::query))
        .route("/api/events", get(admin::events))
        .nest("/api/tv", tv::routes(&app))
        .fallback(get(assets))
        .layer(axum::extract::DefaultBodyLimit::max(128 * 1024))
        .layer(axum::middleware::from_fn_with_state(app.clone(), security))
        .with_state(app.clone());
    let listener = tokio::net::TcpListener::bind(args.bind).await?;
    tokio::spawn(history::retention(app.clone()));
    tokio::spawn(library::watch(app.clone()));
    tokio::spawn(stream::maintenance(app.clone()));
    tracing::info!(
        "Kino listening on {} · worker mTLS on {}",
        args.bind,
        args.worker_bind
    );
    let history = app.history.clone();
    let rpc = tonic::transport::Server::builder()
        .tls_config(app.pki.tls.clone())?
        .add_service(SchedulerServer::new(stream::Rpc(app)))
        .serve(args.worker_bind);
    tokio::select! {
        result = rpc => result?,
        result = axum::serve(listener, router) => result?,
        result = shutdown_signal() => result?,
    }
    history.flush().await;
    Ok(())
}
