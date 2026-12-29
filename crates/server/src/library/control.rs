use super::*;
use std::process::Stdio;
use tokio::process::{Child, Command};

impl Library {
    pub async fn set_paused(&self, paused: bool) -> Result<()> {
        let mut job = self.jobs.lock().await;
        require(job.running, "Library job finished")?;
        job.pause_requested = paused;
        self.control.notify_one();
        Ok(())
    }

    // Only one scan runs at a time. Between commands the scanner itself can wait.
    pub(super) async fn checkpoint(&self) {
        loop {
            let mut job = self.jobs.lock().await;
            job.paused = job.pause_requested;
            if !job.paused {
                return;
            }
            drop(job);
            self.control.notified().await;
        }
    }

    pub(super) async fn run(&self, cmd: &mut Command, seconds: u64) -> anyhow::Result<()> {
        self.checkpoint().await;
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
        assert_eq!(
            library.jobs.lock().await.queued,
            [movies.clone(), series.clone()]
        );
        library.enqueue(ScanAction::Scan).await;
        library.enqueue(series).await;
        assert_eq!(library.jobs.lock().await.queued, [ScanAction::Scan]);
        library.enqueue(ScanAction::Refresh).await;
        library.enqueue(movies).await;
        library.enqueue(ScanAction::Scan).await;
        assert_eq!(library.jobs.lock().await.queued, [ScanAction::Refresh]);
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
