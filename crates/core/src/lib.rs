pub mod playback;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

// Both images run as PID 1, which needs an explicit handler for container stops.
pub async fn shutdown_signal() -> std::io::Result<()> {
    use tokio::signal::unix::{SignalKind, signal};
    let mut terminate = signal(SignalKind::terminate())?;
    tokio::select! {
        result = tokio::signal::ctrl_c() => result,
        _ = terminate.recv() => Ok(()),
    }
}

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn secret() -> String {
    use base64::Engine;
    let mut b = [0; 32];
    openssl::rand::rand_bytes(&mut b).expect("OS entropy");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}
pub fn digest(text: &str) -> String {
    hex::encode(openssl::sha::sha256(text.as_bytes()))
}
pub fn write_secret(path: &Path, data: &[u8]) -> Result<()> {
    let tmp = path.with_extension(id());
    let mut f = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Inventory {
    pub name: String,
    #[serde(default)]
    pub shared: bool,
    pub ffmpeg: String,
    pub devices: Vec<Device>,
    pub notes: Vec<String>,
    pub audio: bool,
    pub hdr: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub locator: String,
    pub encode: Vec<String>,
    pub decode: Vec<String>,
    pub scaling: bool,
    #[serde(default)]
    pub hardware_scale: bool,
    pub issues: Vec<String>,
}
impl Device {
    pub fn hardware_filters(&self, codec: &str, hdr: bool) -> bool {
        !hdr && self.hardware_scale && self.decode.iter().any(|c| c == codec)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct DeviceRule {
    pub enabled: bool,
    pub limit: u32,
    pub disabled: Vec<String>,
}
impl Default for DeviceRule {
    fn default() -> Self {
        Self {
            enabled: false,
            limit: 2,
            disabled: vec![],
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Policy {
    pub priority: i32,
    pub accepting: bool,
    pub limit: u32,
    pub devices: BTreeMap<String, DeviceRule>,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            priority: 100,
            accepting: true,
            limit: 2,
            devices: BTreeMap::new(),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub order: Vec<String>,
    pub streams: u32,
    pub max_preparations: u32,
    pub ahead: u32,
    pub scan_minutes: u32,
    pub history_days: u32,
    pub event_days: u32,
    pub previews: bool,
    pub detect_segments: bool,
    pub subtitles: bool,
    pub language: String,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            order: vec!["NVENC".into(), "QSV".into(), "CPU".into()],
            streams: 4,
            max_preparations: 1,
            ahead: 60,
            scan_minutes: 60,
            history_days: 0,
            event_days: 30,
            previews: true,
            detect_segments: true,
            subtitles: false,
            language: "sv".into(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Credentials {
    pub id: String,
    pub url: String,
    pub certificate: String,
    pub server_ca: String,
    pub expires: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Usage {
    pub cpu: f32,
    pub memory: u64,
    pub total: u64,
    pub read: u64,
    pub sent: u64,
    pub received: u64,
    pub gpu: Vec<GpuUsage>,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GpuUsage {
    pub id: String,
    pub encode: Option<f32>,
    pub decode: Option<f32>,
}

pub struct Monitor {
    system: sysinfo::System,
    network: sysinfo::Networks,
    disks: sysinfo::Disks,
}
impl Monitor {
    pub fn start() -> Self {
        Self {
            system: sysinfo::System::new(),
            network: sysinfo::Networks::new_with_refreshed_list(),
            disks: sysinfo::Disks::new_with_refreshed_list(),
        }
    }
    pub fn sample(&mut self) -> Usage {
        self.system.refresh_cpu_usage();
        self.system.refresh_memory();
        self.network.refresh(true);
        self.disks.refresh(true);
        let mut result = Usage {
            cpu: self.system.global_cpu_usage(),
            memory: self.system.used_memory(),
            total: self.system.total_memory(),
            read: self
                .disks
                .list()
                .iter()
                .map(|d| d.usage().total_read_bytes)
                .sum(),
            ..Usage::default()
        };
        for (name, n) in &self.network {
            if name != "lo" {
                result.sent += n.total_transmitted();
                result.received += n.total_received();
            }
        }
        result
    }
}
