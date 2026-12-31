use anyhow::{Context, Result, ensure};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::Path, sync::LazyLock, time::Duration};
use tokio::process::Command;
pub mod probe;
pub mod segments;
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
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Movies,
    Series,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Media {
    pub title: String,
    pub identified: bool,
    pub source_kind: Option<SourceKind>,
    #[serde(skip)]
    pub embedded: Vec<Track>,
    #[serde(skip)]
    pub chapters: Vec<segments::Chapter>,
    pub year: Option<u32>,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub episode_title: String,
    #[serde(skip)]
    pub explicit_episode: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episode_match: Option<String>,
    pub backdrop: Option<String>,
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
    pub cover: Option<String>,
    pub sheets: u32,
    pub issue: String,
}
fn number(v: &Value) -> u32 {
    v.as_u64().unwrap_or_default() as u32
}
fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().into()
}
impl Media {
    pub fn is_series(&self) -> bool {
        self.source_kind == Some(SourceKind::Series)
    }
}

pub fn naming(path: &Path, kind: SourceKind) -> Media {
    let stem = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .replace(['.', '_'], " ");
    static EPISODE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\bS(\d{1,3})[ .-]*E(\d{1,4})\b").unwrap());
    static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(19\d\d|20\d\d)\b").unwrap());
    static TECHNICAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?ix)\b(?:
        \d{3,4}[pi]|4k|uhd|web[\s-]?(?:rip|dl)|blu[\s-]?ray|b[dr]rip|hdtv|remux|hdr10?|dv|
        [xh][\s-]?26[45]|hevc|av1|aac|ddp?\d*|dts|atmos|10bit|proper|repack|amzn|nf
    )\b",
        )
        .unwrap()
    });
    static GROUP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:\[[^\]]+\]\s*)+").unwrap());
    static TAGS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?:\s*\[[^\]]+\])+\s*$").unwrap());
    static SEASON: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^(?:season[ ._-]*|s)(\d{1,3})$").unwrap());
    static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:^| +[-–] *| +)(?:ep?(?:isode)? *)?(\d{1,3})(?:v\d+)?(?: *[-–] *| *$)")
            .unwrap()
    });
    let mut m = Media {
        source_kind: Some(kind),
        ..Media::default()
    };
    let mut title = stem.as_str();
    if let Some(group) = GROUP.find(title) {
        title = &title[group.end()..];
    }
    if let Some(tags) = TAGS.find(title) {
        title = &title[..tags.start()];
    }
    let series = kind == SourceKind::Series;
    let parent = path.parent().unwrap_or(Path::new(""));
    let folder = parent
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    let season = SEASON.captures(folder).and_then(|c| c[1].parse().ok());
    let show = if season.is_some() {
        parent
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            .unwrap_or_default()
    } else {
        folder
    };
    if series && let Some(cap) = EPISODE.captures(title) {
        m.explicit_episode = true;
        m.season = cap[1].parse().ok();
        m.episode = cap[2].parse().ok();
        let tag = cap.get(0).unwrap();
        m.episode_title = TECHNICAL
            .split(&title[tag.end()..])
            .next()
            .unwrap_or_default()
            .trim_matches([' ', '-', '[', '('])
            .to_owned();
        title = title[..tag.start()].trim_matches([' ', '-']);
        if title.is_empty() {
            title = show;
        }
    } else if series {
        // With no season folder the number is absolute. Resolve it against
        // the show's regular seasons only after TMDB identifies the show.
        m.season = season;
        let name = TECHNICAL
            .split(title)
            .next()
            .unwrap_or_default()
            .trim_end_matches([' ', '[', '(']);
        if let Some(cap) = NUMBER.captures(name) {
            let tag = cap.get(0).unwrap();
            m.episode = cap[1].parse().ok();
            m.episode_title = name[tag.end()..].trim().to_owned();
            title = name[..tag.start()].trim_matches([' ', '-']);
        } else {
            m.episode_title = name.to_owned();
            title = "";
        }
        if title.is_empty() {
            title = show;
        }
    }
    if let Some(cap) = DATE
        .captures_iter(title)
        .filter(|c| c.get(0).unwrap().start() > 0)
        .last()
    {
        m.year = cap[1].parse().ok();
        title = &title[..cap.get(0).unwrap().start()];
    }
    title = title.trim_matches([' ', '-', '(', '[']);
    m.title = title.into();
    if series && m.episode.is_none() {
        m.issue = "Check episode number".into();
    } else if m.title.is_empty() || (m.year.is_none() && m.episode.is_none()) {
        m.issue = "Check title and year".into();
    }
    m
}
pub fn ffprobe() -> Command {
    Command::new(std::env::var("KINO_FFPROBE").unwrap_or("ffprobe".into()))
}
pub async fn inspect(path: &Path, kind: SourceKind) -> Result<Media> {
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
        "-show_chapters",
        "-of",
        "json",
    ])
    .arg(path);
    let v: Value = serde_json::from_slice(&run(&mut c, 45).await?)?;
    let mut m = naming(path, kind);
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
    if m.is_series() {
        m.chapters = segments::chapters(&v, m.duration);
    }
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
    fn typed_folders() {
        let path =
            Path::new("[Anime Time] Fairy Tail - 001 - The Fairy Tail [Dual Audio] [1080p].mkv");
        assert!(!naming(path, SourceKind::Movies).is_series());
        let m = naming(path, SourceKind::Series);
        assert_eq!(
            (
                m.title.as_str(),
                m.episode_title.as_str(),
                m.season,
                m.episode
            ),
            ("Fairy Tail", "The Fairy Tail", None, Some(1))
        );
        let m = naming(
            Path::new("Island (2024)/Season 02/03 - Beach.mkv"),
            SourceKind::Series,
        );
        assert_eq!(
            (m.title.as_str(), m.year, m.season, m.episode),
            ("Island", Some(2024), Some(2), Some(3))
        );
        let m = naming(
            Path::new("Island/Behind the scenes (2024).mkv"),
            SourceKind::Series,
        );
        assert!(m.is_series());
        assert_eq!(m.episode, None);
        assert_eq!(m.title, "Island");
        assert!(!naming(Path::new("Film S02E03.mkv"), SourceKind::Movies).is_series());
    }
    #[test]
    fn episode_filenames() {
        for (path, show, year, title) in [
            (
                "Chernobyl.2019.S01E04.The.Happiness.of.All.Mankind.1080p.WEB-DL.mkv",
                "Chernobyl",
                Some(2019),
                "The Happiness of All Mankind",
            ),
            ("Island.S01E03.1080p.WEBRip.x264.mkv", "Island", None, ""),
            (
                "Chernobyl - S01E04 - The Happiness of All Mankind.mkv",
                "Chernobyl",
                None,
                "The Happiness of All Mankind",
            ),
            (
                "Series/Island (2024)/Season 01/S01E02 - Cold Water.mkv",
                "Island",
                Some(2024),
                "Cold Water",
            ),
        ] {
            let m = naming(Path::new(path), SourceKind::Series);
            assert_eq!(m.title, show);
            assert_eq!(m.year, year);
            assert_eq!(m.episode_title, title);
        }
    }
    #[test]
    fn titles() {
        let m = naming(
            Path::new("Movies/2001 A Space Odyssey (1968).mkv"),
            SourceKind::Movies,
        );
        assert_eq!(m.year, Some(1968));
        assert_eq!(m.title, "2001 A Space Odyssey");
        let e = naming(Path::new("Dark.S02E06.mkv"), SourceKind::Series);
        assert_eq!(
            (e.season, e.episode, e.title),
            (Some(2), Some(6), "Dark".into())
        );
    }
}
