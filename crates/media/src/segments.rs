//! Segment detection uses episode-local times. Only durations and audio
//! alignments are compared across files, never absolute playback positions.
use super::*;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Chapter {
    pub start: f64,
    pub end: f64,
    pub title: String,
}

pub fn chapters(v: &Value, duration: f64) -> Vec<Chapter> {
    let origin: f64 = text(&v["format"]["start_time"]).parse().unwrap_or_default();
    let mut result = Vec::new();
    for item in v["chapters"].as_array().into_iter().flatten().take(1000) {
        let parse = |key: &str| text(&item[key]).parse::<f64>().ok().map(|n| n - origin);
        if let (Some(start), Some(end)) = (parse("start_time"), parse("end_time"))
            && start.is_finite()
            && end.is_finite()
            && start >= -1.
            && end <= duration + 1.
            && end.min(duration) > start.max(0.)
        {
            result.push(Chapter {
                start: start.max(0.),
                end: end.min(duration),
                title: text(&item["tags"]["title"]).chars().take(128).collect(),
            });
        }
    }
    result.sort_by(|a, b| a.start.total_cmp(&b.start));
    result
}

pub async fn read_chapters(path: &Path, duration: f64) -> Result<Vec<Chapter>> {
    let mut c = ffprobe();
    c.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        FORMATS,
        "-nofind_stream_info",
        "-show_chapters",
        "-show_entries",
        "chapter=start_time,end_time:chapter_tags=title:format=start_time",
        "-of",
        "json",
    ])
    .arg(path);
    Ok(chapters(
        &serde_json::from_slice(&run(&mut c, 45).await?)?,
        duration,
    ))
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub method: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Intro,
    Credits,
}

impl Kind {
    pub fn window(self, duration: f64) -> (f64, f64) {
        let length = (duration * 0.45).min(360.);
        (
            if self == Self::Intro {
                0.
            } else {
                duration - length
            },
            length,
        )
    }

    fn accepts(self, start: f64, end: f64, duration: f64) -> bool {
        start >= 0.
            && end <= duration
            && end - start >= 20.
            && match self {
                Self::Intro => {
                    start <= (duration / 4.).min(300.)
                        && end - start <= 150.
                        && end <= duration / 2.
                }
                Self::Credits => start >= duration / 2.,
            }
    }

    fn named(self, title: &str) -> bool {
        let lower = title.trim().to_lowercase();
        let name = lower
            .trim_end_matches(|c: char| c.is_ascii_digit() || matches!(c, ' ' | '#' | '-' | '.'));
        match self {
            Self::Intro => matches!(
                name,
                "intro"
                    | "opening"
                    | "opening credits"
                    | "opening theme"
                    | "opening song"
                    | "op"
                    | "オープニング"
            ),
            Self::Credits => matches!(
                name,
                "ending"
                    | "ending credits"
                    | "end credits"
                    | "closing credits"
                    | "ending theme"
                    | "ending song"
                    | "credits"
                    | "outro"
                    | "ed"
                    | "エンディング"
            ),
        }
    }

    fn candidates(
        self,
        chapters: &[Chapter],
        duration: f64,
    ) -> impl Iterator<Item = (usize, &Chapter)> {
        chapters
            .iter()
            .enumerate()
            .filter(move |(_, c)| self.accepts(c.start, c.end, duration))
    }

    // Repeated unlabeled cuts are weak evidence. Require a consistent
    // slot and duration near the edge and reject uniformly sliced files.
    fn generic(self, i: usize, ch: &[Chapter], duration: f64) -> bool {
        let c = &ch[i];
        let name = c.title.trim().to_ascii_lowercase();
        let number = name.strip_prefix("chapter").unwrap_or(&name).trim();
        if !number.chars().all(|c| c.is_ascii_digit()) || ch.len() < 3 {
            return false;
        }
        let len = c.end - c.start;
        if !(40.0..=150.0).contains(&len)
            || ch
                .iter()
                .filter(|x| (x.end - x.start - len).abs() < 1.)
                .count()
                > ch.len() / 2
        {
            return false;
        }
        match self {
            Self::Intro => i <= 2,
            Self::Credits => i + 3 >= ch.len() && duration - c.end <= 300.,
        }
    }

    pub fn from_chapters(
        self,
        duration: f64,
        chapters: &[Chapter],
        peers: &[(f64, &[Chapter])],
    ) -> Option<Segment> {
        let mut named = self
            .candidates(chapters, duration)
            .filter(|(_, c)| self.named(&c.title));
        if let Some((_, c)) = named.next() {
            return named.next().is_none().then_some(Segment {
                start: c.start,
                end: c.end,
                method: "named",
            });
        }
        // A short recurring prologue can precede the opening. Prefer
        // a competing slot only when it has substantially more evidence.
        let mut matches: Vec<_> = self
            .candidates(chapters, duration)
            .filter(|(i, _)| self.generic(*i, chapters, duration))
            .filter_map(|(i, c)| {
                let votes = peers
                    .iter()
                    .filter(|(d, others)| {
                        self.candidates(others, *d).any(|(j, o)| {
                            let same_slot = i == j
                                || (self == Self::Credits
                                    && others.len() - j == chapters.len() - i);
                            same_slot
                                && (o.end - o.start - (c.end - c.start)).abs() <= 0.75
                                && (self.named(&o.title) || self.generic(j, others, *d))
                        })
                    })
                    .count();
                (votes >= 2).then_some((votes, c))
            })
            .collect();
        matches.sort_by_key(|(votes, _)| std::cmp::Reverse(*votes));
        let &(votes, c) = matches.first()?;
        if matches.get(1).is_some_and(|(other, _)| votes < 2 * other) {
            return None;
        }
        Some(Segment {
            start: c.start,
            end: c.end,
            method: "recurring",
        })
    }

    pub fn fingerprint(self, path: &Path, duration: f64, index: u32) -> Command {
        let (offset, length) = self.window(duration);
        let mut c = ffmpeg();
        c.args(["-ss", &offset.to_string(), "-threads", "1"]);
        input(&mut c, path);
        c.args([
            "-map",
            &format!("0:{index}"),
            "-t",
            &length.to_string(),
            "-ar",
            "11025",
            "-ac",
            "1",
            "-f",
            "chromaprint",
            "-fp_format",
            "raw",
            "pipe:1",
        ]);
        c
    }

    pub fn from_audio(
        self,
        duration: f64,
        chapters: &[Chapter],
        audio: &[u32],
        peers: &[&[u32]],
    ) -> Option<Segment> {
        let (offset, length) = self.window(duration);
        let ranges: Vec<_> = peers
            .iter()
            .filter_map(|other| align(audio, other))
            .collect();
        let mut best: Option<Segment> = None;
        for (i, &(s, e)) in ranges.iter().enumerate() {
            for &(s2, e2) in &ranges[..i] {
                if s.abs_diff(s2) > 24 || e.abs_diff(e2) > 24 {
                    continue;
                }
                let mut start = offset + s.max(s2) as f64 * STEP;
                let mut end = offset + (e.min(e2) as f64 * STEP + DELAY).min(length);
                for c in chapters {
                    // Shared audio sometimes spans both a repeated introduction
                    // and the opening. Stay inside the final matching chapter.
                    if (c.end - end).abs() <= 3.
                        && ((c.start - start).abs() <= 3.
                            || (self == Self::Intro && c.start > start && c.end - c.start >= 40.))
                    {
                        start = c.start;
                        end = c.end;
                        break;
                    }
                }
                if !self.accepts(start, end, duration) {
                    continue;
                }
                if let Some(p) = best.as_ref()
                    && ((p.start - start).abs() > 4. || (p.end - end).abs() > 4.)
                {
                    return None;
                }
                best = Some(Segment {
                    start,
                    end,
                    method: "audio",
                });
            }
        }
        best
    }
}

// Chromaprint algorithm 1 consumes overlapping 4096-sample frames.
// Account for its initial analysis window when locating the last sample.
const STEP: f64 = 1365. / 11025.;
const DELAY: f64 = 2.6;

pub fn decode(bytes: &[u8]) -> Vec<u32> {
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|w| u32::from_le_bytes(*w))
        .collect()
}

fn align(a: &[u32], b: &[u32]) -> Option<(usize, usize)> {
    // Vote for time shifts with partial words, ignoring repeated keys
    // (especially digital silence). Verify candidates using all 32 bits.
    let mut votes = HashMap::<isize, usize>::new();
    for shift in [0, 16] {
        let mut index = HashMap::<u16, Vec<usize>>::new();
        for (j, w) in b.iter().enumerate() {
            let hits = index.entry((w >> shift) as u16).or_default();
            if hits.len() < 9 {
                hits.push(j);
            }
        }
        for (i, w) in a.iter().enumerate() {
            if let Some(hits) = index.get(&((w >> shift) as u16))
                && hits.len() <= 8
            {
                for j in hits {
                    *votes.entry(*j as isize - i as isize).or_default() += 1;
                }
            }
        }
    }
    let mut shifts: Vec<_> = votes.into_iter().filter(|(_, n)| *n >= 6).collect();
    shifts.sort_unstable_by_key(|&(shift, n)| (std::cmp::Reverse(n), shift));
    let mut best = None;
    let mut longest = 0;
    for (shift, _) in shifts.into_iter().take(4) {
        let lo = (-shift).max(0) as usize;
        let hi = a.len().min((b.len() as isize - shift) as usize);
        let mut start = lo;
        let mut matches = 0;
        let mut end = lo;
        for i in lo..hi {
            if (a[i] ^ b[(i as isize + shift) as usize]).count_ones() <= 6 {
                matches += 1;
                end = i + 1;
            }
            if i + 1 - end >= 8 || i + 1 == hi {
                let size = end - start;
                if size >= 140
                    && size > longest
                    && matches * 100 >= size * 85
                    && a[start..end].iter().collect::<HashSet<_>>().len() >= size / 3
                {
                    best = Some((start, end));
                    longest = size;
                }
                start = i + 1;
                end = start;
                matches = 0;
            }
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use Kind::*;

    fn cuts(times: &[f64]) -> Vec<Chapter> {
        times
            .windows(2)
            .map(|p| Chapter {
                start: p[0],
                end: p[1],
                title: String::new(),
            })
            .collect()
    }

    #[test]
    fn named_chapters_use_media_time_and_exclude_short_or_ambiguous_intros() {
        let mut ch = chapters(
            &serde_json::json!({
                "format":{"start_time":"3"},
                "chapters":[
                    {"start_time":"3","end_time":"8","tags":{"title":"Intro"}},
                    {"start_time":"20","end_time":"110","tags":{"title":"Opening"}},
                    {"start_time":"930","end_time":"980","tags":{"title":"Credits"}},
                    {"start_time":"-10","end_time":"66","tags":{"title":"Opening"}}
                ]
            }),
            1000.,
        );
        assert_eq!(ch.len(), 3);
        assert!(Intro.from_chapters(1000., &ch[..1], &[]).is_none());
        let op = Intro.from_chapters(1000., &ch, &[]).unwrap();
        assert_eq!((op.start, op.end, op.method), (17., 107., "named"));
        assert_eq!(Credits.from_chapters(1000., &ch, &[]).unwrap().end, 977.);
        ch[0].end = 25.;
        assert!(Intro.from_chapters(1000., &ch, &[]).is_none());
    }

    #[test]
    fn intro_start_is_limited_to_the_first_quarter_and_five_minutes() {
        for (duration, limit) in [(480., 120.), (1440., 300.)] {
            let mut opening = cuts(&[limit, limit + 60.]);
            opening[0].title = "Opening".into();
            assert!(Intro.from_chapters(duration, &opening, &[]).is_some());
            opening[0].start += 0.1;
            assert!(Intro.from_chapters(duration, &opening, &[]).is_none());
            let late = cuts(&[0., limit + 1., limit + 61., duration]);
            let peer = cuts(&[0., 10., 70., duration]);
            let peers = [(duration, peer.as_slice()); 2];
            assert!(Intro.from_chapters(duration, &late, &peers).is_none());
        }
        assert!(!Intro.accepts(30., 70., 120.));
        assert!(Credits.accepts(1300., 1400., 1440.));
    }

    #[test]
    fn chapter_consensus_needs_two_peers_and_a_single_best_slot() {
        let a = cuts(&[0., 56., 146., 1200.]);
        let b = cuts(&[0., 18., 108., 1200.]);
        let c = cuts(&[0., 101., 191., 1200.]);
        let peers = [(1200., b.as_slice()), (1200., c.as_slice())];
        assert!(Intro.from_chapters(1200., &a, &peers[..1]).is_none());
        let op = Intro.from_chapters(1200., &a, &peers).unwrap();
        assert_eq!((op.start, op.end, op.method), (56., 146., "recurring"));
        assert!(
            Intro
                .from_chapters(1200., &a, &[(1200., a.as_slice()); 2])
                .is_none()
        );
    }

    #[test]
    fn shifted_noisy_audio_matches_while_silence_does_not() {
        let words: Vec<u32> = (0..480u32).map(|n| n.wrapping_mul(2654435761)).collect();
        let other: Vec<_> = words.iter().map(|n| n ^ 3).collect();
        let mut shifted = vec![0; 100];
        shifted.extend_from_slice(&words);
        assert!(Intro.from_audio(1200., &[], &shifted, &[&words]).is_none());
        let op = Intro
            .from_audio(1200., &[], &shifted, &[&words, &other])
            .unwrap();
        assert!((op.start - 100. * STEP).abs() < 1.0);
        assert!((op.end - (580. * STEP + DELAY)).abs() < 1.0);
        let mut late = vec![0; 1100];
        late.extend_from_slice(&words);
        assert!(
            Intro
                .from_audio(480., &[], &late, &[&words, &other])
                .is_none()
        );
        assert!(align(&[0; 500], &[0; 500]).is_none());
    }
}
