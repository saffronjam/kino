//! Private, bounded playout diagnostics. Only structured, selected fields belong
//! here. Raw player messages, HTTP URLs and ffmpeg stderr can carry credentials.
use serde_json::{Value, json};
use std::fs::{File, OpenOptions, rename};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, mpsc};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

const LIMIT: u64 = 8 * 1024 * 1024;
const ARCHIVES: usize = 4;
static QUEUE: OnceLock<mpsc::SyncSender<Option<Value>>> = OnceLock::new();

pub struct Guard(Option<thread::JoinHandle<()>>);

impl Drop for Guard {
    fn drop(&mut self) {
        if let Some(tx) = QUEUE.get() {
            let _ = tx.send(None);
            // The thread closes its own file after draining pending events.
            if let Some(handle) = self.0.take() {
                let _ = handle.join();
            }
        }
    }
}

pub fn start(state: &Path) -> io::Result<Guard> {
    let dir = state.join("logs");
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    let mut log = Files::open(dir, LIMIT)?;
    let (tx, rx) = mpsc::sync_channel(1024);
    let handle = thread::Builder::new()
        .name("playback-log".into())
        .spawn(move || {
            while let Ok(Some(row)) = rx.recv() {
                if let Err(e) = log.write(&row) {
                    eprintln!("Cannot write playback log: {e}");
                }
            }
        })?;
    QUEUE
        .set(tx)
        .map_err(|_| io::Error::other("Playback log already open"))?;
    Ok(Guard(Some(handle)))
}

pub fn record(playout: &str, job: &str, event: &'static str, data: Value) {
    let Some(tx) = QUEUE.get() else { return };
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let row = json!({"time_ms":ms,"playout":playout,"job":job,"event":event,"data":data});
    if tx.try_send(Some(row)).is_err() {
        eprintln!("Playback log queue unavailable, dropping event");
    }
}

struct Files {
    dir: PathBuf,
    file: File,
    bytes: u64,
    limit: u64,
}
impl Files {
    fn open(dir: PathBuf, limit: u64) -> io::Result<Self> {
        let file = OpenOptions::new()
            .append(true)
            .create(true)
            .mode(0o600)
            .open(dir.join("playback.jsonl"))?;
        let bytes = file.metadata()?.len();
        Ok(Self {
            dir,
            file,
            bytes,
            limit,
        })
    }
    fn write(&mut self, row: &Value) -> io::Result<()> {
        let mut line = serde_json::to_vec(row)?;
        line.push(b'\n');
        if line.len() as u64 > self.limit {
            return Err(io::Error::other("Playback event too large"));
        }
        if self.bytes + line.len() as u64 > self.limit {
            let archive = |i| self.dir.join(format!("playback.{i}.jsonl"));
            for i in (1..ARCHIVES).rev() {
                if archive(i).try_exists()? {
                    rename(archive(i), archive(i + 1))?;
                }
            }
            rename(self.dir.join("playback.jsonl"), archive(1))?;
            *self = Self::open(self.dir.clone(), self.limit)?;
        }
        self.file.write_all(&line)?;
        self.bytes += line.len() as u64;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rotates_across_restarts_and_keeps_complete_private_records() {
        let dir = std::env::temp_dir().join(crate::id());
        std::fs::create_dir(&dir).unwrap();
        for n in 0..8 {
            let mut writer = Files::open(dir.clone(), 10).unwrap();
            writer.write(&json!({"n":n})).unwrap();
        }
        assert_eq!(dir.read_dir().unwrap().count(), 5);
        for n in 0..=4 {
            let path = dir.join(if n == 0 {
                "playback.jsonl".into()
            } else {
                format!("playback.{n}.jsonl")
            });
            let bytes = std::fs::read(&path).unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&bytes).unwrap(),
                json!({"n":7-n})
            );
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
