use super::*;
use kino_media::segments::{Chapter, Kind, decode, read_chapters};
use std::collections::BTreeMap;

const VERSION: i32 = 2;
const KINDS: [Kind; 2] = [Kind::Intro, Kind::Credits];

fn series(m: &Media) -> String {
    m.tmdb
        .map(|id| format!("tmdb-{id}"))
        .unwrap_or_else(|| json!([m.title.to_lowercase(), m.year]).to_string())
}

fn identity(m: &Media) -> String {
    json!([series(m), m.season, m.episode]).to_string()
}

// Only expose finalized ranges valid for the current file and identification.
pub(crate) async fn markers(db: &SqlitePool, id: &str, m: &Media) -> anyhow::Result<Option<Value>> {
    let json:Option<String>=sqlx::query_scalar("SELECT a.segments FROM episode_analysis a JOIN media m ON m.id=a.media AND a.stamp=m.stamp WHERE a.media=? AND a.version=? AND a.identity=? AND a.segments IS NOT NULL")
        .bind(id).bind(VERSION).bind(identity(m)).fetch_optional(db).await?;
    Ok(json.map(|s| serde_json::from_str(&s)).transpose()?)
}

#[derive(sqlx::FromRow)]
struct Item {
    id: String,
    path: String,
    stamp: String,
    info: sqlx::types::Json<Media>,
    chapters: Option<sqlx::types::Json<Vec<Chapter>>>,
    cohort: Option<String>,
    source: String,
}
impl Item {
    fn chapters(&self) -> &[Chapter] {
        self.chapters.as_ref().map_or(&[], |x| x.0.as_slice())
    }
    async fn probe(&mut self, a: &App, fresh: Option<Vec<Chapter>>) -> anyhow::Result<()> {
        if self.chapters.is_some() {
            return Ok(());
        }
        let ch = match fresh {
            Some(ch) => ch,
            None => {
                let path = stream::source(a, &self.path).await?;
                a.library
                    .interruptible(read_chapters(&path, self.info.duration))
                    .await??
            }
        };
        sqlx::query(
            "INSERT OR REPLACE INTO episode_analysis(media,stamp,version,chapters) VALUES(?,?,?,?)",
        )
        .bind(&self.id)
        .bind(&self.stamp)
        .bind(VERSION)
        .bind(sqlx::types::Json(&ch))
        .execute(&a.db)
        .await?;
        self.chapters = Some(sqlx::types::Json(ch));
        Ok(())
    }

    async fn audio(&self, a: &App, kind: Kind) -> anyhow::Result<Vec<u32>> {
        let Some(track) = self.info.audio.first() else {
            return Ok(Vec::new());
        };
        let column = match kind {
            Kind::Intro => "opening",
            Kind::Credits => "ending",
        };
        let cached: Option<Vec<u8>> = sqlx::query_scalar(&format!(
            "SELECT {column} FROM episode_analysis WHERE media=?"
        ))
        .bind(&self.id)
        .fetch_one(&a.db)
        .await?;
        let bytes = if let Some(bytes) = cached {
            bytes
        } else {
            let path = stream::source(a, &self.path).await?;
            let mut cmd = kind.fingerprint(&path, self.info.duration, track.index);
            let bytes = a.library.capture(&mut cmd).await?;
            sqlx::query(&format!(
                "UPDATE episode_analysis SET {column}=? WHERE media=?"
            ))
            .bind(&bytes)
            .bind(&self.id)
            .execute(&a.db)
            .await?;
            bytes
        };
        Ok(decode(&bytes))
    }
}

pub(super) async fn analyze(
    a: &App,
    scope: Option<&str>,
    mut fresh: HashMap<String, Vec<Chapter>>,
) -> anyhow::Result<()> {
    let items=sqlx::query_as::<_,Item>("SELECT m.id,m.path,m.info,m.stamp,a.chapters,a.cohort,s.path AS source
        FROM sourced_media m JOIN library_sources s ON s.kind='series' AND (s.path='' OR instr(m.path,s.path||'/')=1)
        LEFT JOIN episode_analysis a ON a.media=m.id AND a.stamp=m.stamp AND a.version=?
        WHERE m.available=1 AND m.stamp<>'' AND json_extract(m.info,'$.duration')>0 AND (?2 IS NULL OR s.path=?2)
        ORDER BY json_extract(m.info,'$.episode'),m.id").bind(VERSION).bind(scope).fetch_all(&a.db).await?;
    let mut groups = BTreeMap::<_, Vec<Item>>::new();
    for item in items {
        let key = (item.source.clone(), series(&item.info), item.info.season);
        groups.entry(key).or_default().push(item);
    }
    let mut changed = Vec::new();
    for (key, items) in groups {
        let members: Vec<_> = items
            .iter()
            .map(|m| (&m.id, &m.stamp, m.info.episode))
            .collect();
        let cohort = digest(&serde_json::to_string(&(key, members))?);
        if items.iter().any(|m| m.cohort.as_ref() != Some(&cohort)) {
            changed.push((items, cohort));
        }
    }
    if changed.is_empty() {
        return Ok(());
    }
    a.library.jobs.lock().await.total = changed.iter().map(|(v, _)| v.len()).sum();
    let mut done = 0;
    for (mut group, cohort) in changed {
        let mut retry = false;
        for item in &mut group {
            stage(a, "Detect intros and credits", done, &item.path).await?;
            if let Err(e) = item.probe(a, fresh.remove(&item.id)).await {
                a.library.checkpoint().await?;
                tracing::warn!("Chapters for {}: {e}", item.path);
                retry = true;
            }
        }
        let mut prints = HashMap::new();
        let mut results = Vec::new();
        for (i, item) in group.iter().enumerate() {
            stage(a, "Detect intros and credits", done, &item.path).await?;
            let peers = neighbors(&group, i);
            let cuts: Vec<_> = peers
                .iter()
                .map(|&j| (group[j].info.duration, group[j].chapters()))
                .collect();
            let mut ranges = json!({});
            for (k, kind) in KINDS.into_iter().enumerate() {
                let mut segment = kind.from_chapters(item.info.duration, item.chapters(), &cuts);
                if segment.is_none()
                    && peers.len() >= 2
                    && item.info.duration >= 50.
                    && !item.info.audio.is_empty()
                {
                    let peers = &peers[..peers.len().min(8)];
                    for &j in std::iter::once(&i).chain(peers) {
                        if let std::collections::hash_map::Entry::Vacant(slot) =
                            prints.entry((j, k))
                        {
                            let other = &group[j];
                            stage(a, "Detect intros and credits", done, &other.path).await?;
                            let words = match other.audio(a, kind).await {
                                Ok(v) => v,
                                Err(e) => {
                                    a.library.checkpoint().await?;
                                    tracing::warn!("Audio analysis for {}: {e}", other.path);
                                    retry = true;
                                    Vec::new()
                                }
                            };
                            slot.insert(words);
                        }
                    }
                    let samples: Vec<_> =
                        peers.iter().map(|&j| prints[&(j, k)].as_slice()).collect();
                    segment = kind.from_audio(
                        item.info.duration,
                        item.chapters(),
                        &prints[&(i, k)],
                        &samples,
                    );
                }
                if let Some(s) = segment {
                    ranges[["intro", "credits"][k]] = json!(s);
                }
            }
            results.push(ranges);
            done += 1;
        }
        // Publish a season together. An interrupted scan can reuse the raw
        // evidence but will never advertise half of a new comparison.
        a.library.checkpoint().await?;
        let mut tx = a.db.begin().await?;
        for (item, ranges) in group.iter().zip(results) {
            sqlx::query("UPDATE episode_analysis SET cohort=?,identity=?,segments=? WHERE media=? AND stamp=?")
                .bind((!retry).then_some(&cohort)).bind(identity(&item.info)).bind(ranges.to_string()).bind(&item.id).bind(&item.stamp).execute(&mut *tx).await?;
        }
        tx.commit().await?;
    }
    Ok(())
}

// The group is ordered by episode number. Exclude alternate encodes of
// the same episode and bound comparisons even for long-running shows.
fn neighbors(group: &[Item], index: usize) -> Vec<usize> {
    let Some(number) = group[index].info.episode else {
        return Vec::new();
    };
    let mut seen = HashSet::from([number]);
    (1..group.len())
        .flat_map(|d| [index.checked_sub(d), Some(index + d)])
        .flatten()
        .filter(|&j| {
            group
                .get(j)
                .and_then(|m| m.info.episode)
                .is_some_and(|n| seen.insert(n))
        })
        .take(32)
        .collect()
}
