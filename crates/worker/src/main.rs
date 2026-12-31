mod transcode;
use anyhow::{Context, Result, ensure};
use clap::Parser;
use kino_core::*;
use kino_protocol::{Csr, Report, command::Action, scheduler_client::SchedulerClient};
use openssl::{
    hash::MessageDigest,
    pkey::{PKey, Private},
    x509::X509Req,
};
use std::{collections::HashMap, path::PathBuf, time::Duration};
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
    time,
};
use tokio_stream::wrappers::ReceiverStream;
use tonic::transport::{Certificate, Channel, ClientTlsConfig, Endpoint, Identity};
type Client = SchedulerClient<Channel>;

#[derive(Parser)]
#[command(version)]
struct Args {
    #[arg(long, env = "KINO_SERVER", default_value = "http://localhost:3000")]
    server: String,
    #[arg(long, env = "KINO_WORKER_DATA", default_value = ".kino/worker")]
    data: PathBuf,
    #[arg(long, env = "KINO_WORKER_NAME", default_value = "local")]
    name: String,
    #[arg(long, env = "KINO_SHARED_MEDIA")]
    shared: Option<PathBuf>,
    #[arg(long)]
    probe: bool,
    #[arg(long)]
    enroll: bool,
    #[arg(long, env = "KINO_JOIN_FILE")]
    join_file: Option<PathBuf>,
    #[arg(long, env = "KINO_SERVER_CA")]
    ca: Option<PathBuf>,
}
fn csr(key: &PKey<Private>) -> Result<String> {
    let mut r = X509Req::builder()?;
    r.set_pubkey(key)?;
    r.sign(key, MessageDigest::sha256())?;
    Ok(String::from_utf8(r.build().to_pem()?)?)
}
async fn identity(a: &Args) -> Result<(Credentials, PKey<Private>)> {
    let path = a.data.join("identity.json");
    let file = a.data.join("worker.key");
    if path.exists() && !a.enroll {
        return Ok((
            serde_json::from_slice(&std::fs::read(path)?)?,
            PKey::private_key_from_pem(&std::fs::read(file)?)?,
        ));
    }
    let url = url::Url::parse(&a.server)?;
    ensure!(
        url.scheme() == "https"
            || matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        "Enrollment requires HTTPS"
    );
    let key = if file.exists() && !a.enroll {
        PKey::private_key_from_pem(&std::fs::read(&file)?)?
    } else {
        PKey::from_rsa(openssl::rsa::Rsa::generate(3072)?)?
    };
    let token = match &a.join_file {
        Some(p) => std::fs::read_to_string(p)?,
        None => rpassword::prompt_password("Worker join token: ")?,
    };
    let mut b = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30));
    if let Some(p) = &a.ca {
        b = b.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(p)?)?);
    }
    let res = b
        .build()?
        .post(url.join("/api/enroll")?)
        .json(&serde_json::json!({"token":token.trim(),"csr":csr(&key)?,"name":a.name}))
        .send()
        .await?
        .error_for_status()?;
    let cred: Credentials = res.json().await?;
    write_secret(&file, &key.private_key_to_pem_pkcs8()?)?;
    write_secret(&path, &serde_json::to_vec(&cred)?)?;
    Ok((cred, key))
}
async fn connect(
    a: &Args,
    cred: &mut Credentials,
    key: &PKey<Private>,
    inv: &mut Inventory,
) -> Result<()> {
    let tls = ClientTlsConfig::new()
        .ca_certificate(Certificate::from_pem(&cred.server_ca))
        .identity(Identity::from_pem(
            &cred.certificate,
            key.private_key_to_pem_pkcs8()?,
        ));
    let endpoint = Endpoint::from_shared(cred.url.clone())?
        .tls_config(tls)?
        .connect_timeout(Duration::from_secs(8))
        .http2_keep_alive_interval(Duration::from_secs(10))
        .keep_alive_timeout(Duration::from_secs(8));
    let mut client = SchedulerClient::new(endpoint.connect().await?);
    let (out, rx) = mpsc::channel(64);
    inv.shared = a.shared.is_some();
    out.send(Report {
        worker: cred.id.clone(),
        inventory_json: serde_json::to_string(inv)?,
        ..Default::default()
    })
    .await?;
    let mut stream = client.channel(ReceiverStream::new(rx)).await?.into_inner();
    tracing::info!("Connected to Kino as {}", cred.id);
    let mut tasks = JoinSet::new();
    let mut controls = HashMap::new();
    let mut monitor = Monitor::start();
    let mut interval = time::interval(Duration::from_secs(3));
    loop {
        tokio::select! {
            cmd = stream.message() => {
                let cmd = cmd?.context("Server closed the connection")?;
                match cmd.action() {
                    Action::Probe => {
                        if controls.is_empty() {
                            *inv = kino_media::probe::inventory(a.name.clone()).await?;
                            inv.shared = a.shared.is_some();
                        }
                        // A job can start in transit. Acknowledge even a skipped probe.
                        out.send(Report {
                            inventory_json: serde_json::to_string(inv)?,
                            ..Default::default()
                        }).await?;
                    }
                    Action::Start => {
                        let device = inv.devices.iter().find(|d| d.id == cmd.device)
                            .context("Device disappeared")?.clone();
                        let job = cmd.job.clone();
                        let playout = cmd.playout.clone();
                        playback::record(&playout,&job,"worker_start",serde_json::json!({
                            "offset":cmd.offset,"audio":cmd.audio_index,"copy_audio":cmd.copy_audio,
                            "copy_video":cmd.copy_video,"shared":a.shared.is_some()}));
                        let (tx, rx) = watch::channel(cmd.until);
                        let work = transcode::run(client.clone(),device,cmd,a.shared.clone(),rx,out.clone());
                        let name = job.clone();
                        let abort = tasks.spawn(async move {
                            let result = work.await;
                            playback::record(&playout,&job,if result.is_ok() {"worker_done"}else{"worker_failed"},serde_json::json!({}));
                            (job, result)
                        });
                        controls.insert(abort.id(), (name, abort, tx));
                    }
                    Action::Cancel | Action::Window => {
                        if let Some((_, abort, tx)) = controls.values().find(|(name,_,_)| *name == cmd.job) {
                            if cmd.action() == Action::Cancel {
                                playback::record(&cmd.playout,&cmd.job,"worker_cancel",serde_json::json!({}));
                                abort.abort();
                            } else {
                                tx.send_replace(cmd.until);
                            }
                        }
                    }
                }
            },
            Some(result) = tasks.join_next_with_id() => match result {
                Ok((tid,(job,res))) => {
                    controls.remove(&tid);
                    let (state,detail) = match res {
                        Ok(()) => ("done",String::new()),
                        Err(e) => {
                            tracing::warn!("Job failed: {e}");
                            ("failed",e.to_string())
                        }
                    };
                    out.send(Report { job,state:state.into(),detail,..Default::default() }).await?;
                },
                Err(e) => { controls.remove(&e.id()); }
            },
            _ = interval.tick() => {
                let mut usage = monitor.sample();
                usage.gpu = kino_media::probe::gpu().await;
                out.send(Report { usage_json:serde_json::to_string(&usage)?,..Default::default() }).await?;
                if cred.expires - now() < 6*86400 && controls.is_empty() {
                    let r = client.renew(Csr { pem:csr(key)? }).await?.into_inner();
                    let updated:Credentials = serde_json::from_str(&r.credentials_json)?;
                    write_secret(&a.data.join("identity.json"),&serde_json::to_vec(&updated)?)?;
                    *cred = updated;
                    return Ok(());
                }
            }
        }
    }
}
#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt().init();
    let a = Args::parse();
    if a.probe {
        println!(
            "{}",
            serde_json::to_string_pretty(&kino_media::probe::inventory(a.name).await?)?
        );
        return Ok(());
    }
    std::fs::create_dir_all(&a.data)?;
    let (cred, key) = identity(&a).await?;
    let _playback = playback::start(&a.data)?;
    tokio::select! {
        result = shutdown_signal() => Ok(result?),
        result = serve(a, cred, key) => result,
    }
}

async fn serve(a: Args, mut cred: Credentials, key: PKey<Private>) -> Result<()> {
    let mut inv = kino_media::probe::inventory(a.name.clone()).await?;
    loop {
        if let Err(e) = connect(&a, &mut cred, &key, &mut inv).await {
            tracing::warn!("Connection lost: {e:#}");
            time::sleep(Duration::from_secs(4)).await;
        }
    }
}
