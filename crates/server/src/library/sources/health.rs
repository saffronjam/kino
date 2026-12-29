use super::*;
use std::{ffi::CString, io, time::Instant};
use walkdir::WalkDir;

#[derive(Serialize)]
pub struct Issue {
    pub path: String,
    message: String,
}

#[derive(Serialize)]
pub struct Check {
    #[serde(skip)]
    checked: Instant,
    pub issues: Vec<Issue>,
}

impl Check {
    fn stale(&self) -> bool {
        // Scans publish their own results. Recheck failures promptly even when
        // the file provider doesn't send notifications for permission changes.
        self.checked.elapsed() >= Duration::from_secs(if self.issues.is_empty() { 15 } else { 2 })
    }
}

// Use the server's actual access, including ACLs and supplemental groups.
// Checking read access doesn't open or read every video on a remote mount.
fn readable(path: &Path, directory: bool) -> io::Result<()> {
    let path = CString::new(path.as_os_str().as_encoded_bytes())?;
    let mode = if directory {
        libc::R_OK | libc::X_OK
    } else {
        libc::R_OK
    };
    // SAFETY: path is a NUL-terminated string valid for this call.
    if unsafe { libc::access(path.as_ptr(), mode) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

// Both the scanner and the live status check walk exactly the same files.
// Never follow an alternate path if a configured folder becomes a symlink.
pub fn inspect(root: &Path, source: &str, mut visit: impl FnMut(&Path, bool)) -> Check {
    let folder = root.join(source);
    let mut issues = Vec::new();
    let mut report = |path: &Path, err: io::Error| {
        let path = path.strip_prefix(root).unwrap_or(Path::new(source));
        let message = match err.kind() {
            io::ErrorKind::PermissionDenied => "Permission denied".into(),
            io::ErrorKind::NotFound => "Path not found".into(),
            _ => err.to_string(),
        };
        issues.push(Issue {
            path: path.to_string_lossy().into_owned(),
            message,
        });
    };
    let check = || -> io::Result<()> {
        let canonical = folder.canonicalize()?;
        if canonical != folder || !canonical.starts_with(root) {
            return Err(io::Error::other(
                "Choose a folder inside the media directory without symbolic links",
            ));
        }
        if !canonical.metadata()?.is_dir() {
            return Err(io::Error::other("Expected a folder"));
        }
        Ok(())
    };
    if let Err(e) = check() {
        report(&folder, e);
    } else {
        let mut walk = WalkDir::new(&folder).follow_root_links(false).into_iter();
        while let Some(entry) = walk.next() {
            let entry = match entry {
                Ok(entry) => entry,
                Err(err) => {
                    let path = err.path().unwrap_or(&folder).to_owned();
                    report(&path, err.into());
                    continue;
                }
            };
            let path = entry.path();
            let directory = entry.file_type().is_dir();
            if entry.depth() != 0 && entry.file_name().to_string_lossy().starts_with('.') {
                if directory {
                    walk.skip_current_dir();
                }
                continue;
            }
            if directory {
                if let Err(err) = readable(path, true) {
                    report(path, err);
                    walk.skip_current_dir();
                }
                continue;
            }
            if !entry.file_type().is_file() {
                continue;
            }
            let ext = path
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            let video = match ext.as_str() {
                "mkv" | "mp4" | "webm" | "m4v" | "mov" | "avi" | "mpg" | "mpeg" | "ts" | "m2ts"
                | "ogv" => true,
                "vtt" | "srt" | "jpg" | "jpeg" => false,
                _ => continue,
            };
            if path.to_str().is_none() {
                report(path, io::Error::other("Filename is not valid UTF-8"));
            } else if let Err(err) = readable(path, false) {
                report(path, err);
            } else {
                visit(path, video);
            }
        }
    }
    issues.sort_by(|a, b| a.path.cmp(&b.path));
    Check {
        checked: Instant::now(),
        issues,
    }
}

pub async fn list(a: &App) -> Result<Value> {
    let sources = load(&a.db).await?;
    let mut checks = a.library.checks.lock().await;
    checks.retain(|path, _| sources.iter().any(|s| s.path == *path));
    let pending: Vec<_> = sources
        .into_iter()
        .filter(|s| checks.get(&s.path).is_none_or(Check::stale))
        .collect();
    if !pending.is_empty() {
        // A slow provider must not hold up the scanner or saving sources.
        let started = Instant::now();
        drop(checks);
        let root = a.media.clone();
        let results = tokio::task::spawn_blocking(move || {
            pending
                .into_iter()
                .map(|s| {
                    let check = inspect(&root, &s.path, |_, _| {});
                    (s.path, check)
                })
                .collect::<Vec<_>>()
        })
        .await?;
        checks = a.library.checks.lock().await;
        for (path, result) in results {
            if checks.get(&path).is_none_or(|old| old.checked < started) {
                checks.insert(path, result);
            }
        }
    }
    Ok(json!(&*checks))
}
