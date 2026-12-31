use super::*;
use std::process::Stdio;
use tokio::process::{Child, Command};

impl Library {
    pub async fn cancel(&self, id: &str) -> Result<()> {
        let mut job = self.jobs.lock().await;
        // The queue may have advanced since the administrator's last snapshot.
        if job.running && job.id == id {
            job.cancel_requested = true;
            self.control.notify_one();
        } else {
            let index = job
                .queued
                .iter()
                .position(|j| j.id == id)
                .ok_or(Error::Bad("Library job finished"))?;
            job.queued.remove(index);
        }
        Ok(())
    }

    // Only the scanner listens to control. Pin the operation so pause notifications
    // don't restart a probe or provider request while waiting for cancellation.
    pub(super) async fn interruptible<T>(
        &self,
        work: impl Future<Output = T>,
    ) -> anyhow::Result<T> {
        tokio::pin!(work);
        loop {
            self.checkpoint().await?;
            tokio::select! {
                result = &mut work => return Ok(result),
                _ = self.control.notified() => {}
            }
        }
    }

    pub async fn set_paused(&self, paused: bool) -> Result<()> {
        let mut job = self.jobs.lock().await;
        require(job.running && !job.cancel_requested, "Library job finished")?;
        job.pause_requested = paused;
        self.control.notify_one();
        Ok(())
    }

    // Only one scan runs at a time. Between commands the scanner itself can wait.
    pub(super) async fn checkpoint(&self) -> anyhow::Result<()> {
        loop {
            let mut job = self.jobs.lock().await;
            anyhow::ensure!(!job.cancel_requested, "Library job cancelled");
            job.paused = job.pause_requested;
            if !job.paused {
                return Ok(());
            }
            drop(job);
            self.control.notified().await;
        }
    }

    pub(super) async fn run(&self, cmd: &mut Command, seconds: u64) -> anyhow::Result<bool> {
        self.checkpoint().await?;
        let success = self.execute(cmd, seconds).await.is_ok();
        // Keep ordinary FFmpeg failures recoverable, but never publish a cancelled job as a failure.
        self.checkpoint().await?;
        Ok(success)
    }

    // Drain FFmpeg concurrently so even output larger than the pipe buffer
    // stays pausable and cancellable through the normal child lifecycle.
    pub(super) async fn capture(&self, cmd: &mut Command) -> anyhow::Result<Vec<u8>> {
        use tokio::io::AsyncReadExt;
        self.checkpoint().await?;
        let mut child = cmd
            .kill_on_drop(true)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut stdout = child
            .stdout
            .take()
            .context("Missing FFmpeg output")?
            .take(65536);
        let mut bytes = Vec::new();
        tokio::try_join!(self.wait(&mut child, Duration::from_secs(120)), async {
            stdout.read_to_end(&mut bytes).await?;
            anyhow::ensure!(
                !bytes.is_empty() && bytes.len() < 65536 && bytes.len() % 4 == 0,
                "Invalid Chromaprint output"
            );
            Ok(())
        })?;
        Ok(bytes)
    }

    async fn execute(&self, cmd: &mut Command, seconds: u64) -> anyhow::Result<()> {
        let mut child = cmd
            .kill_on_drop(true)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        self.wait(&mut child, Duration::from_secs(seconds)).await
    }

    async fn wait(&self, child: &mut Child, mut remaining: Duration) -> anyhow::Result<()> {
        let pid = child.id().context("Missing FFmpeg process")? as libc::pid_t;
        let mut paused = false;
        loop {
            {
                let mut job = self.jobs.lock().await;
                if job.cancel_requested {
                    drop(job);
                    child.kill().await?;
                    anyhow::bail!("Library job cancelled");
                }
                if job.pause_requested != paused {
                    let signal = if paused { libc::SIGCONT } else { libc::SIGSTOP };
                    // We own this child and have not reaped it, so its PID cannot be reused.
                    if unsafe { libc::kill(pid, signal) } != 0 {
                        job.pause_requested = false;
                        job.paused = false;
                        return Err(std::io::Error::last_os_error().into());
                    }
                    paused = job.pause_requested;
                    job.paused = paused;
                }
            }
            let start = time::Instant::now();
            tokio::select! {
                status = child.wait() => {
                    anyhow::ensure!(status?.success(), "FFmpeg failed");
                    return Ok(());
                }
                _ = time::sleep(remaining), if !paused => anyhow::bail!("FFmpeg timed out"),
                _ = self.control.notified() => {
                    if !paused {
                        remaining = remaining.saturating_sub(start.elapsed());
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn folder_scans_keep_their_scope_and_coalesce_duplicate_work() {
        let library = Library::default();
        let movies = ScanAction::Source("Films".into());
        let series = ScanAction::Source("Shows".into());
        library.enqueue(movies.clone()).await;
        library.enqueue(series.clone()).await;
        library.enqueue(movies.clone()).await;
        async fn actions(library: &Library) -> Vec<ScanAction> {
            library
                .jobs
                .lock()
                .await
                .queued
                .iter()
                .map(|j| j.action.clone())
                .collect()
        }
        assert_eq!(actions(&library).await, [movies.clone(), series.clone()]);
        library.enqueue(ScanAction::Scan).await;
        library.enqueue(series).await;
        assert_eq!(actions(&library).await, [ScanAction::Scan]);
        library.enqueue(ScanAction::Refresh).await;
        library.enqueue(movies).await;
        library.enqueue(ScanAction::Scan).await;
        assert_eq!(actions(&library).await, [ScanAction::Refresh]);
    }

    #[tokio::test]
    async fn cancellation_is_scoped_to_one_job_even_if_its_replacement_has_the_same_action() {
        let library = Library::default();
        let films = ScanAction::Source("Films".into());
        library.enqueue(films.clone()).await;
        library.enqueue(ScanAction::Source("Shows".into())).await;
        let old = library.jobs.lock().await.queued[0].id.clone();
        library.cancel(&old).await.unwrap();
        library.enqueue(films).await;
        assert!(library.cancel(&old).await.is_err());
        let job = library.jobs.lock().await;
        assert_eq!(job.queued.len(), 2);
        assert_ne!(job.queued[1].id, old);
        assert_eq!(job.queued[0].action, ScanAction::Source("Shows".into()));
        assert!(!job.cancel_requested);
    }

    #[tokio::test]
    async fn cancellation_reaps_running_and_stopped_children_and_wakes_checkpoints() {
        for paused in [false, true] {
            let library = Library::default();
            {
                let mut job = library.jobs.lock().await;
                job.id = id();
                job.running = true;
            }
            let mut child = Command::new("sleep")
                .arg("60")
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let control = async {
                let id = library.jobs.lock().await.id.clone();
                assert!(library.cancel("old").await.is_err());
                if paused {
                    library.set_paused(true).await.unwrap();
                    while !library.jobs.lock().await.paused {
                        tokio::task::yield_now().await;
                    }
                }
                library.cancel(&id).await.unwrap();
                assert!(library.set_paused(false).await.is_err());
            };
            time::timeout(Duration::from_secs(3), async {
                let (result, ()) =
                    tokio::join!(library.wait(&mut child, Duration::from_secs(60)), control);
                assert!(result.is_err());
                assert!(child.id().is_none());
                assert!(library.checkpoint().await.is_err());
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn cancel_interrupts_pending_probes_and_paused_scans() {
        for paused in [false, true] {
            let library = Library::default();
            {
                let mut job = library.jobs.lock().await;
                job.id = "current".into();
                job.running = true;
                job.pause_requested = paused;
            }
            time::timeout(Duration::from_secs(2), async {
                let (result, cancel) = tokio::join!(
                    library.interruptible(std::future::pending::<()>()),
                    library.cancel("current"),
                );
                cancel.unwrap();
                assert!(result.is_err());
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn pause_stops_and_resumes_the_same_process_without_using_its_timeout() {
        let library = Library::default();
        assert!(library.set_paused(true).await.is_err());
        library.jobs.lock().await.running = true;
        let mut child = Command::new("sleep")
            .arg("0.3")
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let status = format!("/proc/{}/status", child.id().unwrap());
        let control = async {
            time::sleep(Duration::from_millis(20)).await;
            library.set_paused(true).await.unwrap();
            library.set_paused(true).await.unwrap();
            time::timeout(Duration::from_secs(2), async {
                loop {
                    if library.jobs.lock().await.paused
                        && fs::read_to_string(&status)
                            .await
                            .unwrap()
                            .contains("T (stopped)")
                    {
                        break;
                    }
                    time::sleep(Duration::from_millis(5)).await;
                }
            })
            .await
            .unwrap();
            time::sleep(Duration::from_millis(600)).await;
            assert!(
                fs::read_to_string(status)
                    .await
                    .unwrap()
                    .contains("T (stopped)")
            );
            library.set_paused(false).await.unwrap();
        };
        let (result, ()) = tokio::join!(
            library.wait(&mut child, Duration::from_millis(500)),
            control
        );
        result.unwrap();
        assert!(!library.jobs.lock().await.paused);
    }
}
