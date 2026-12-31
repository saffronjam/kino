use super::*;
use kino_protocol::{Ack, Block, Csr, Renewal, Report, Source, scheduler_server::Scheduler};
use openssl::x509::X509;
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};
use tokio_stream::wrappers::ReceiverStream;
use tonic::{Request as Call, Response as Reply, Status, Streaming};

pub async fn enroll(State(a): State<App>, Json(v): Json<Value>) -> Result<Json<Credentials>> {
    let token = digest(field(&v, "token"));
    let worker = id();
    let name = field(&v, "name");
    require(!name.is_empty() && name.len() < 80, "Invalid worker name")?;
    let check = "DELETE FROM tickets WHERE id=? AND kind='worker' AND expires>unixepoch()";
    require(
        sqlx::query(check)
            .bind(token)
            .execute(&a.db)
            .await?
            .rows_affected()
            == 1,
        "Invalid or expired join token",
    )?;
    let (cred, fp) = a.pki.sign(&worker, field(&v, "csr"), None).await?;
    sqlx::query("INSERT INTO workers(id,name,public_key,expires) VALUES(?,?,?,?)")
        .bind(worker)
        .bind(name)
        .bind(fp)
        .bind(cred.expires)
        .execute(&a.db)
        .await?;
    Ok(Json(cred))
}
pub struct Rpc(pub App);
type RpcResult<T> = std::result::Result<T, Status>;
fn denied() -> Status {
    Status::permission_denied("Worker is not authorized")
}
fn fault(e: impl std::fmt::Display) -> Status {
    tracing::warn!("RPC: {e}");
    Status::internal("Worker operation failed")
}
impl Rpc {
    async fn peer<T>(&self, r: &Call<T>) -> RpcResult<(String, String)> {
        let certs = r.peer_certs().ok_or_else(denied)?;
        let cert = X509::from_der(certs.first().ok_or_else(denied)?).map_err(fault)?;
        let fp = pki::fingerprint(&cert).map_err(fault)?;
        let id: String = sqlx::query_scalar(
            "SELECT id FROM workers WHERE public_key=? AND revoked=0 AND expires>unixepoch()",
        )
        .bind(&fp)
        .fetch_optional(&self.0.db)
        .await
        .map_err(fault)?
        .ok_or_else(denied)?;
        Ok((id, fp))
    }
}
fn assigned<'a>(pool: &'a mut Pool, w: &str, job: &str) -> RpcResult<&'a mut Session> {
    pool.sessions
        .values_mut()
        .find(|s| s.job == job && s.worker == w && s.working())
        .ok_or_else(denied)
}
#[tonic::async_trait]
impl Scheduler for Rpc {
    type ChannelStream = ReceiverStream<RpcResult<Command>>;
    type ReadStream = ReceiverStream<RpcResult<Block>>;
    async fn channel(&self, r: Call<Streaming<Report>>) -> RpcResult<Reply<Self::ChannelStream>> {
        let (wid, _) = self.peer(&r).await?;
        let a = self.0.clone();
        let mut stream = r.into_inner();
        let first = time::timeout(Duration::from_secs(8), stream.message())
            .await
            .map_err(fault)??
            .ok_or_else(denied)?;
        if first.worker != wid {
            return Err(denied());
        }
        let inventory: Inventory = serde_json::from_str(&first.inventory_json).map_err(fault)?;
        let config: String = sqlx::query_scalar(
            "UPDATE workers SET inventory=? WHERE id=? AND revoked=0 RETURNING policy",
        )
        .bind(&first.inventory_json)
        .bind(&wid)
        .fetch_one(&a.db)
        .await
        .map_err(fault)?;
        let (tx, rx) = mpsc::channel(64);
        let generation = id();
        let mut pool = a.pool.lock().await;
        pool.disconnect(&wid);
        pool.workers.insert(
            wid.clone(),
            Worker {
                inventory,
                probing: false,
                policy: serde_json::from_str(&config).map_err(fault)?,
                send: tx,
                last: now(),
                connection: generation.clone(),
                usage: Default::default(),
            },
        );
        drop(pool);
        tracing::info!("Worker {wid} registered");
        tokio::spawn(async move {
            while let Ok(Ok(Some(msg))) =
                time::timeout(Duration::from_secs(20), stream.message()).await
            {
                let mut pool = a.pool.lock().await;
                let Some(w) = pool
                    .workers
                    .get_mut(&wid)
                    .filter(|w| w.connection == generation)
                else {
                    break;
                };
                w.last = now();
                if let Ok(usage) = serde_json::from_str(&msg.usage_json) {
                    w.usage = usage;
                }
                if let Ok(inv) = serde_json::from_str(&msg.inventory_json) {
                    w.inventory = inv;
                    w.probing = false;
                }
                if let Ok(s) = assigned(&mut pool, &wid, &msg.job) {
                    if matches!(
                        msg.diagnostic.as_str(),
                        "audio" | "video" | "timestamp" | "io" | "other" | "cuda_memory"
                    ) {
                        let mut details = json!({"class":msg.diagnostic});
                        if msg.diagnostic == "cuda_memory" {
                            details["code"] = json!("CUDA_ERROR_OUT_OF_MEMORY");
                        }
                        s.log("ffmpeg_error", details);
                    }
                    if let Some(start) = msg.keyframe
                        && s.cmd.copy_video
                        && s.state == "starting"
                        && (0.0..=s.cmd.offset).contains(&start)
                    {
                        s.cmd.offset = start;
                        s.log("keyframe", json!({"offset":start}));
                    }
                    match msg.state.as_str() {
                        "failed" => {
                            s.log("worker_failed", json!({}));
                            s.error = msg.detail.chars().take(200).collect();
                            s.state = "failed".into();
                        }
                        "done" => {
                            s.log("worker_done", json!({}));
                            s.state = "done".into();
                            if let Some(p) = &mut s.preparation {
                                p.ready = true;
                            }
                        }
                        "running" => {
                            if s.state == "starting" {
                                s.log("stream_ready", json!({"seconds":msg.seconds}));
                            }
                            s.state = msg.state;
                            s.seconds = msg.seconds;
                            s.buffer = (s.seconds + s.cmd.offset - s.position).max(0.);
                            if let Some(p) = &mut s.preparation {
                                p.ready = s.buffer >= 2.;
                            }
                            s.speed = msg.speed;
                            s.last_output = now();
                        }
                        _ => {}
                    }
                }
            }
            let mut pool = a.pool.lock().await;
            if pool
                .workers
                .get(&wid)
                .is_some_and(|w| w.connection == generation)
            {
                pool.disconnect(&wid);
            }
        });
        Ok(Reply::new(ReceiverStream::new(rx)))
    }
    async fn read(&self, r: Call<Source>) -> RpcResult<Reply<Self::ReadStream>> {
        let (wid, _) = self.peer(&r).await?;
        let src = r.into_inner();
        let a = self.0.clone();
        let cmd = assigned(&mut *a.pool.lock().await, &wid, &src.job)?
            .cmd
            .clone();
        if src.start > src.end || src.end >= cmd.size {
            return Err(denied());
        }
        let open = async {
            let mut file = fs::File::open(source(&a, &cmd.source).await?).await?;
            file.seek(std::io::SeekFrom::Start(src.start)).await?;
            Ok::<_, anyhow::Error>(file)
        };
        let mut file = open.await.map_err(|e| {
            playback::record(
                &cmd.playout,
                &src.job,
                "source_error",
                json!({"start":src.start}),
            );
            fault(e)
        })?;
        let (tx, rx) = mpsc::channel(4);
        tokio::spawn(async move {
            let mut left = src.end - src.start + 1;
            let start = std::time::Instant::now();
            while left > 0 {
                let mut buf = vec![0; left.min(128 * 1024) as usize];
                if let Err(e) = file.read_exact(&mut buf).await {
                    playback::record(
                        &cmd.playout,
                        &src.job,
                        "source_error",
                        json!({"offset":src.end+1-left}),
                    );
                    let _ = tx.send(Err(fault(e))).await;
                    break;
                }
                let n = buf.len() as u64;
                left -= n;
                {
                    let mut pool = a.pool.lock().await;
                    let Ok(s) = assigned(&mut pool, &wid, &src.job) else {
                        break;
                    };
                    s.source_bytes += n;
                }
                if tx
                    .send(Ok(Block {
                        data: buf,
                        ..Default::default()
                    }))
                    .await
                    .is_err()
                {
                    break;
                }
            }
            playback::record(
                &cmd.playout,
                &src.job,
                "source_read",
                json!({"start":src.start,"bytes":src.end-src.start+1-left,"elapsed_ms":start.elapsed().as_millis(),"complete":left==0}),
            );
        });
        Ok(Reply::new(ReceiverStream::new(rx)))
    }
    async fn upload(&self, r: Call<Streaming<Block>>) -> RpcResult<Reply<Ack>> {
        let (wid, _) = self.peer(&r).await?;
        let mut body = r.into_inner();
        let first = body.message().await?.ok_or_else(denied)?;
        let playout = assigned(&mut *self.0.pool.lock().await, &wid, &first.job)?
            .cmd
            .playout
            .clone();
        let start = std::time::Instant::now();
        let name = if first.name == "published.m3u8" {
            "index.m3u8"
        } else {
            first.name.as_str()
        };
        if !output(name) {
            return Err(denied());
        }
        let dir = self.0.dir.join("streams").join(&first.job);
        fs::create_dir_all(&dir).await.map_err(fault)?;
        let tmp = dir.join(id());
        let mut file = fs::File::create(&tmp).await.map_err(fault)?;
        let mut bytes = first.data.len();
        file.write_all(&first.data).await.map_err(fault)?;
        while let Some(block) = body.message().await? {
            bytes += block.data.len();
            if bytes > 128 * 1024 * 1024 {
                return Err(Status::resource_exhausted("Segment too large"));
            }
            file.write_all(&block.data).await.map_err(fault)?;
        }
        file.flush().await.map_err(fault)?;
        if name == "index.m3u8" {
            let list = fs::read_to_string(&tmp).await.map_err(fault)?;
            if list.len() > 1024 * 1024
                || !list.starts_with("#EXTM3U")
                || list.lines().any(|l| {
                    (!l.starts_with('#') && !output(l))
                        || (l.contains("URI") && l != "#EXT-X-MAP:URI=\"init.mp4\"")
                })
            {
                return Err(denied());
            }
        }
        assigned(&mut *self.0.pool.lock().await, &wid, &first.job)?.upload_bytes += bytes as u64;
        fs::rename(tmp, dir.join(name)).await.map_err(fault)?;
        playback::record(
            &playout,
            &first.job,
            "upload",
            json!({"file":name,"bytes":bytes,"elapsed_ms":start.elapsed().as_millis()}),
        );
        Ok(Reply::new(Ack {}))
    }
    async fn renew(&self, r: Call<Csr>) -> RpcResult<Reply<Renewal>> {
        let (wid, fp) = self.peer(&r).await?;
        let (creds, _) = self
            .0
            .pki
            .sign(&wid, &r.into_inner().pem, Some(&fp))
            .await
            .map_err(fault)?;
        sqlx::query("UPDATE workers SET expires=? WHERE id=? AND revoked=0")
            .bind(creds.expires)
            .bind(wid)
            .execute(&self.0.db)
            .await
            .map_err(fault)?;
        Ok(Reply::new(Renewal {
            credentials_json: serde_json::to_string(&creds).map_err(fault)?,
        }))
    }
}
