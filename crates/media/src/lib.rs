use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::Path, time::Duration};
use tokio::process::Command;
pub mod probe;
pub fn ffmpeg() -> Command {
    let mut c = Command::new(std::env::var("KINO_FFMPEG").unwrap_or("ffmpeg".into()));
    c.kill_on_drop(true).args([
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-filter_threads",
        "2",
        "-threads",
        "4",
    ]);
    c
}
pub const FORMATS: &str = "mov,matroska,webm,avi,mpegts,mpeg,flv,ogg,asf,mp4,m4a,3gp,3g2,mj2";
pub fn input(c: &mut Command, src: &Path) {
    c.args([
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        FORMATS,
        "-i",
    ])
    .arg(src);
}
pub async fn run(c: &mut Command, secs: u64) -> Result<Vec<u8>> {
    let o = tokio::time::timeout(Duration::from_secs(secs), c.kill_on_drop(true).output())
        .await
        .context("media command timed out")??;
    ensure!(
        o.status.success(),
        "{}",
        String::from_utf8_lossy(&o.stderr)
            .chars()
            .take(400)
            .collect::<String>()
    );
    Ok(o.stdout)
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Track {
    pub index: u32,
    pub codec: String,
    pub language: String,
    pub channels: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Media {
    pub title: String,
    pub identified: bool,
    #[serde(skip)]
    pub embedded: Vec<Track>,
    pub year: Option<u32>,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub overview: String,
    pub genres: Vec<String>,
    pub tmdb: Option<u64>,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub hdr: bool,
    pub bitrate: u64,
    pub video: String,
    pub video_index: u32,
    pub container: String,
    pub audio: Vec<Track>,
    pub subtitles: Vec<String>,
    pub art: bool,
    pub sheets: u32,
    pub issue: String,
}
fn number(v: &Value) -> u32 {
    v.as_u64().unwrap_or_default() as u32
}
fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().into()
}
pub fn naming(path: &Path) -> Media {
    let stem = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .replace(['.', '_'], " ");
    let re = regex::Regex::new(r"(?i)\bS(\d{1,3})[ .-]*E(\d{1,4})\b").unwrap();
    let date = regex::Regex::new(r"\b(19\d\d|20\d\d)\b").unwrap();
    let mut m = Media::default();
    let mut title = stem.as_str();
    if let Some(cap) = re.captures(title) {
        m.season = cap[1].parse().ok();
        m.episode = cap[2].parse().ok();
        title = &title[..cap.get(0).unwrap().start()];
    }
    if let Some(cap) = date
        .captures_iter(title)
        .filter(|c| c.get(0).unwrap().start() > 0)
        .last()
    {
        m.year = cap[1].parse().ok();
        title = &title[..cap.get(0).unwrap().start()];
    }
    title = title.trim_matches([' ', '-', '(', '[']);
    if title.is_empty() && m.episode.is_some() {
        title = path
            .parent()
            .and_then(Path::parent)
            .and_then(Path::file_name)
            .and_then(|p| p.to_str())
            .unwrap_or_default();
    }
    m.title = title.into();
    if m.title.is_empty() || (m.year.is_none() && m.episode.is_none()) {
        m.issue = "Check title and year".into();
    }
    m
}
pub fn ffprobe() -> Command {
    Command::new(std::env::var("KINO_FFPROBE").unwrap_or("ffprobe".into()))
}
pub async fn inspect(path: &Path) -> Result<Media> {
    let mut c = ffprobe();
    c.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        FORMATS,
        "-show_streams",
        "-show_format",
        "-of",
        "json",
    ])
    .arg(path);
    let v: Value = serde_json::from_slice(&run(&mut c, 45).await?)?;
    let mut m = naming(path);
    m.container = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let streams = v["streams"].as_array().context("No media streams")?;
    for s in streams {
        match s["codec_type"].as_str() {
            Some("video") if m.video.is_empty() && s["disposition"]["attached_pic"] != 1 => {
                m.video_index = number(&s["index"]);
                m.video = text(&s["codec_name"]);
                if m.video == "hevc" && text(&s["pix_fmt"]).contains("10") {
                    m.video = "hevc10".into();
                }
                m.width = number(&s["width"]);
                m.height = number(&s["height"]);
                m.hdr = matches!(
                    s["color_transfer"].as_str(),
                    Some("smpte2084" | "arib-std-b67")
                );
            }
            Some("subtitle")
                if matches!(
                    s["codec_name"].as_str(),
                    Some("subrip" | "ass" | "ssa" | "mov_text" | "webvtt" | "text")
                ) =>
            {
                m.embedded.push(Track {
                    index: number(&s["index"]),
                    codec: text(&s["codec_name"]),
                    language: text(&s["tags"]["language"]),
                    channels: 0,
                })
            }
            Some("audio") => m.audio.push(Track {
                index: number(&s["index"]),
                codec: text(&s["codec_name"]),
                language: text(&s["tags"]["language"]),
                channels: number(&s["channels"]),
            }),
            _ => {}
        }
    }
    m.duration = text(&v["format"]["duration"]).parse().unwrap_or(0.0);
    m.bitrate = text(&v["format"]["bit_rate"]).parse().unwrap_or_default();
    ensure!(
        m.duration.is_finite() && m.duration > 0.0 && m.width > 0 && m.height > 0,
        "No playable video or duration"
    );
    Ok(m)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn titles() {
        let m = naming(Path::new("Movies/2001 A Space Odyssey (1968).mkv"));
        assert_eq!(m.year, Some(1968));
        assert_eq!(m.title, "2001 A Space Odyssey");
        let e = naming(Path::new("Dark.S02E06.mkv"));
        assert_eq!(
            (e.season, e.episode, e.title),
            (Some(2), Some(6), "Dark".into())
        );
    }
}
