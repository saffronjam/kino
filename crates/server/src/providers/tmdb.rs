use super::*;
use crate::library::artwork;
use base64::{Engine, engine::general_purpose::STANDARD};
use futures::{StreamExt, TryStreamExt, stream};
use std::collections::HashMap;

const API: &str = "https://api.themoviedb.org/3";
const LIMIT: usize = 6;

// Some releases number episodes across seasons. Season zero is specials.
fn absolute_number(mut number: u32, show: &Value) -> Option<(u32, u32)> {
    let mut seasons: Vec<_> = show["seasons"]
        .as_array()?
        .iter()
        .map(|s| {
            Some((
                u32::try_from(s["season_number"].as_u64()?).ok()?,
                s["episode_count"].as_u64(),
            ))
        })
        .collect::<Option<_>>()?;
    seasons.sort_unstable();
    for (expected, (season, count)) in seasons.into_iter().filter(|(s, _)| *s != 0).enumerate() {
        if expected + 1 != season as usize {
            return None;
        }
        let count = u32::try_from(count?).ok()?;
        if number <= count {
            return (number > 0).then_some((season, number));
        }
        number -= count;
    }
    None
}

#[derive(Clone, Debug)]
struct Candidate {
    mode: &'static str,
    season: u32,
    number: u32,
    data: Value,
}
fn numbers(m: &Media, show: &Value) -> Vec<(&'static str, u32, u32)> {
    let mut choices = Vec::new();
    if let Some(n) = m.episode {
        if let Some(s) = m.season {
            choices.push(("Season-relative", s, n));
        }
        if !m.explicit_episode
            && m.season != Some(0)
            && let Some((s, e)) = absolute_number(n, show)
        {
            choices.push(("Absolute", s, e));
        }
    }
    choices
}
fn choose<'a>(m: &Media, options: &'a [Candidate], mode: &str) -> Option<&'a Candidate> {
    if m.explicit_episode || m.season == Some(0) {
        return options.first();
    }
    if mode != "Automatic" {
        return options.iter().find(|c| c.mode == mode);
    }
    let mut matching = options
        .iter()
        .filter(|c| episode_matches(&m.episode_title, field(&c.data, "name")));
    if let Some(hit) = matching.next() {
        return matching
            .all(|c| (c.season, c.number) == (hit.season, hit.number))
            .then_some(hit);
    }
    let first = options.first()?;
    if !m.episode_title.is_empty() {
        return None;
    }
    options
        .iter()
        .all(|c| (c.season, c.number) == (first.season, first.number))
        .then_some(first)
}

#[derive(Default)]
pub struct Rules(Vec<(String, i64, String, String)>);
impl Rules {
    pub async fn load(db: &SqlitePool) -> Result<Self> {
        Ok(Self(
            sqlx::query_as("SELECT source,series,file,mode FROM episode_rules JOIN library_sources ON source=path AND kind='series' ORDER BY file DESC")
                .fetch_all(db)
                .await?,
        ))
    }
    fn mode(&self, path: &str, id: Option<u64>) -> &str {
        self.0
            .iter()
            .find(|(source, series, file, _)| {
                Some(*series as u64) == id
                    && (source.is_empty() || Path::new(path).starts_with(source))
                    && (file.is_empty() || file == path)
            })
            .map_or("Automatic", |r| r.3.as_str())
    }
    pub fn pending(&self, path: &str, m: &Media) -> bool {
        m.is_series()
            && m.duration > 0.
            && m.episode.is_some()
            && (!m.identified || m.tmdb.is_some())
            && m.episode_match.as_deref() != Some(self.mode(path, m.tmdb))
    }
}

fn kind(m: &Media) -> &'static str {
    if m.is_series() { "tv" } else { "movie" }
}

fn year(v: &Value) -> Option<u32> {
    ["release_date", "first_air_date"]
        .iter()
        .find_map(|k| field(v, k).get(..4)?.parse().ok())
}

fn exact(m: &Media, v: &Value) -> bool {
    m.year.is_none_or(|y| year(v) == Some(y))
        && ["title", "name", "original_title", "original_name"]
            .iter()
            .any(|k| field(v, k).to_lowercase() == m.title.to_lowercase())
}

fn runtime(v: &Value) -> Option<u64> {
    v["runtime"].as_u64().filter(|n| *n > 0)
}

// Never use popularity to choose between two plausible cuts of a movie.
fn distinguish(m: &Media, films: &[Value]) -> Option<usize> {
    if m.is_series() || m.duration <= 0. {
        return None;
    }
    let minutes = m.duration / 60.;
    let plausible = |runtime: u64| (runtime as f64 - minutes).abs() <= (minutes * 0.10).max(1.);
    let mut close = films
        .iter()
        .enumerate()
        .filter(|(_, v)| runtime(v).is_some_and(plausible));
    let (index, best) = close.next()?;
    if close.next().is_some() {
        return None;
    }
    for other in films {
        if let Some(length) = runtime(other) {
            if !plausible(length) && (length as f64 - minutes).abs() < (minutes * 0.20).max(3.) {
                return None;
            }
        } else if best["vote_count"].as_u64()? < 100
            || other["vote_count"].as_u64()? > 5
            || best["popularity"].as_f64()? < 10. * other["popularity"].as_f64()?.max(0.1)
        {
            return None;
        }
    }
    Some(index)
}

async fn search(a: &App, m: &Media, token: &str) -> Result<Vec<Value>> {
    let mut req = a
        .http
        .get(format!("{API}/search/{}", kind(m)))
        .bearer_auth(token)
        .query(&[("query", &m.title)]);
    if let Some(y) = m.year {
        let key = if m.is_series() {
            "first_air_date_year"
        } else {
            "primary_release_year"
        };
        req = req.query(&[(key, y)]);
    }
    let mut r: Value = req.send().await?.error_for_status()?.json().await?;
    let mut results = std::mem::take(r["results"].as_array_mut().context("Invalid metadata")?);
    results.sort_by_key(|v| !exact(m, v));
    Ok(results)
}

async fn details(a: &App, m: &Media, token: &str, id: u64) -> Result<Value> {
    let v: Value = a
        .http
        .get(format!("{API}/{}/{id}", kind(m)))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    ensure!(v["id"].as_u64() == Some(id), "Invalid TMDB response");
    Ok(v)
}

async fn movies(a: &App, m: &Media, token: &str, results: Vec<Value>) -> Result<Vec<Value>> {
    stream::iter(results)
        .map(|v| async move {
            details(a, m, token, v["id"].as_u64().context("Invalid movie ID")?).await
        })
        .buffered(3)
        .try_collect()
        .await
}

async fn image(a: &App, size: &str, path: &str, max: usize) -> Result<Vec<u8>> {
    ensure!(path.starts_with('/') && !path.contains(".."));
    let res = a
        .http
        .get(format!("https://image.tmdb.org/t/p/{size}{path}"))
        .send()
        .await?
        .error_for_status()?;
    let bytes = limited(res, max).await?;
    ensure!(bytes.starts_with(&[255, 216, 255]));
    Ok(bytes)
}

// Only administrators can request candidates. Serve the small posters inline so
// the browser never contacts TMDB or needs a provider token.
pub async fn candidates(a: &App, m: &Media) -> Result<Vec<Value>> {
    let Some(token) = get(a, KEYS[0]).await? else {
        return Ok(vec![]);
    };
    let mut found = search(a, m, &token).await?;
    found.truncate(LIMIT);
    if !m.is_series() {
        found = movies(a, m, &token, found).await?;
    }
    Ok(stream::iter(found)
        .map(|v| async move {
            let poster = if let Some(path) = v["poster_path"].as_str() {
                image(a, "w92", path, 150_000)
                    .await
                    .ok()
                    .map(|bytes| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
            } else {
                None
            };
            json!({"id":v["id"], "title":v["title"].as_str().or(v["name"].as_str()),
            "year":year(&v), "runtime":runtime(&v), "poster":poster})
        })
        .buffered(3)
        .collect()
        .await)
}

fn episode_matches(expected: &str, name: &str) -> bool {
    let normalize = |text: &str| {
        unicode_normalization::UnicodeNormalization::nfd(text.to_lowercase().as_str())
            .filter(|c| c.is_alphanumeric())
            .collect::<String>()
    };
    let title = normalize(expected);
    !title.is_empty() && title == normalize(name)
}

// Bound the cache to the current scan. A season response includes names and stills
// for every episode, so a series does not need a new request per file.
#[derive(Default)]
pub struct Resolver {
    backdrops: HashMap<u64, Option<String>>,
    seasons: HashMap<(u64, u32), Vec<Value>>,
    shows: HashMap<u64, Value>,
    searches: HashMap<(String, Option<u32>), Vec<Value>>,
}

impl Resolver {
    async fn episode(
        &mut self,
        a: &App,
        token: &str,
        id: u64,
        season: u32,
        number: u32,
    ) -> Result<Option<Value>> {
        let key = (id, season);
        if !self.seasons.contains_key(&key) {
            let response = a
                .http
                .get(format!("{API}/tv/{id}/season/{season}"))
                .bearer_auth(token)
                .send()
                .await?;
            let episodes = if response.status() == reqwest::StatusCode::NOT_FOUND {
                vec![]
            } else {
                let mut data: Value = response.error_for_status()?.json().await?;
                std::mem::take(
                    data["episodes"]
                        .as_array_mut()
                        .context("Missing episodes")?,
                )
            };
            if self.seasons.len() >= 32 {
                self.seasons.clear();
            }
            self.seasons.insert(key, episodes);
        }
        Ok(self.seasons[&key]
            .iter()
            .find(|v| v["episode_number"] == number)
            .cloned())
    }

    async fn title(&mut self, a: &App, m: &Media, token: &str, id: u64) -> Result<Value> {
        if let Some(show) = self.shows.get(&id).filter(|_| m.is_series()) {
            return Ok(show.clone());
        }
        let v = details(a, m, token, id).await?;
        if m.is_series() {
            if self.shows.len() >= 32 {
                self.shows.clear();
            }
            self.shows.insert(id, v.clone());
        }
        Ok(v)
    }

    async fn choices(
        &mut self,
        a: &App,
        token: &str,
        m: &Media,
        show: &Value,
    ) -> Result<Vec<Candidate>> {
        let id = show["id"].as_u64().context("Missing series ID")?;
        let mut options = vec![];
        for (mode, season, number) in numbers(m, show) {
            if let Some(data) = self.episode(a, token, id, season, number).await? {
                options.push(Candidate {
                    mode,
                    season,
                    number,
                    data,
                });
            }
        }
        Ok(options)
    }
    async fn lookup(&mut self, a: &App, m: &mut Media, token: &str) -> Result<Option<Value>> {
        if m.identified
            && let Some(id) = m.tmdb
        {
            return self.title(a, m, token, id).await.map(Some);
        }
        let key = (m.title.clone(), m.year);
        let mut matches = if let Some(results) = self.searches.get(&key).filter(|_| m.is_series()) {
            results.clone()
        } else {
            let results = search(a, m, token).await?;
            if m.is_series() {
                if self.searches.len() >= 32 {
                    self.searches.clear();
                }
                self.searches.insert(key, results.clone());
            }
            results
        };
        matches.retain(|v| exact(m, v));
        if matches.len() == 1 {
            return self
                .title(
                    a,
                    m,
                    token,
                    matches[0]["id"].as_u64().context("Invalid title")?,
                )
                .await
                .map(Some);
        }
        if matches.is_empty() {
            m.issue = "No exact TMDB match".into();
            return Ok(None);
        }
        if matches.len() <= LIMIT {
            if m.is_series() {
                let mut ids = Vec::new();
                for show in matches {
                    let id = show["id"].as_u64().context("Invalid series")?;
                    if m.episode_title.is_empty() {
                        break;
                    }
                    let details = self.title(a, m, token, id).await?;
                    let options = self.choices(a, token, m, &details).await?;
                    if choose(m, &options, "Automatic")
                        .is_some_and(|c| episode_matches(&m.episode_title, field(&c.data, "name")))
                    {
                        ids.push(id);
                    }
                }
                if let [id] = ids.as_slice() {
                    return self.title(a, m, token, *id).await.map(Some);
                }
            } else {
                let mut films = movies(a, m, token, matches).await?;
                if let Some(i) = distinguish(m, &films) {
                    return Ok(Some(films.swap_remove(i)));
                }
            }
        }
        m.issue = "Several TMDB matches".into();
        Ok(None)
    }

    pub async fn metadata(
        &mut self,
        a: &App,
        m: &mut Media,
        path: &str,
        rules: &Rules,
    ) -> Result<()> {
        if m.identified && m.tmdb.is_none() {
            return Ok(());
        }
        let Some(token) = get(a, KEYS[0]).await? else {
            return Ok(());
        };
        let mut next = m.clone();
        if m.is_series() {
            let raw = kino_media::naming(Path::new(path), kino_media::SourceKind::Series);
            next.explicit_episode = raw.explicit_episode;
            next.season = raw.season;
            next.episode = raw.episode;
            next.episode_title = raw.episode_title;
            if !m.identified {
                next.title = raw.title;
                next.year = raw.year;
            }
            next.episode_match = Some(rules.mode(path, m.tmdb).into());
        }
        self.resolve(a, &mut next, &token, path, rules).await?;
        *m = next;
        Ok(())
    }
    async fn resolve(
        &mut self,
        a: &App,
        m: &mut Media,
        token: &str,
        path: &str,
        rules: &Rules,
    ) -> Result<()> {
        if m.is_series() && m.episode.is_none() {
            m.issue = "Check episode number".into();
            return Ok(());
        }
        let Some(v) = self.lookup(a, m, token).await? else {
            return Ok(());
        };
        let id = v["id"].as_u64().context("Invalid title")?;
        m.tmdb = Some(id);
        m.issue.clear();
        m.year = year(&v).or(m.year);
        m.genres = v["genres"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|g| field(g, "name").into())
            .collect();
        let (data, key) = if m.is_series() {
            let mode = rules.mode(path, Some(id));
            m.episode_match = Some(mode.into());
            let choices = self.choices(a, token, m, &v).await?;
            let Some(chosen) = choose(m, &choices, mode) else {
                m.issue = if choices.is_empty() {
                    "Episode missing on TMDB"
                } else {
                    "Check episode numbering"
                }
                .into();
                return Ok(());
            };
            m.season = Some(chosen.season);
            m.episode = Some(chosen.number);
            let episode = chosen.data.clone();
            if let std::collections::hash_map::Entry::Vacant(slot) = self.backdrops.entry(id) {
                let key = if let Some(path) = v["backdrop_path"].as_str() {
                    Some(artwork::store(&a.dir, &image(a, "w1280", path, 12_000_000).await?).await?)
                } else {
                    None
                };
                slot.insert(key);
            }
            m.backdrop = self.backdrops[&id].clone();
            if let Some(name) = episode["name"].as_str().filter(|name| !name.is_empty()) {
                m.episode_title = name.to_owned();
            }
            (episode, "still_path")
        } else {
            (v, "backdrop_path")
        };
        m.overview = field(&data, "overview").into();
        if let Some(path) = data[key].as_str() {
            let bytes = image(a, "w1280", path, 12_000_000).await?;
            m.cover = Some(artwork::store(&a.dir, &bytes).await?);
        }
        Ok(())
    }
}

pub async fn options(a: &App, path: &str, m: &Media) -> Result<Value> {
    let id = m.tmdb.context("Identify the series first")?;
    let token = get(a, KEYS[0]).await?.context("TMDB unavailable")?;
    let mut resolver = Resolver::default();
    let raw = kino_media::naming(Path::new(path), kino_media::SourceKind::Series);
    let show = resolver.title(a, m, &token, id).await?;
    let mut items = Vec::new();
    for c in resolver.choices(a, &token, &raw, &show).await? {
        let still = if let Some(path) = c.data["still_path"].as_str() {
            image(a, "w300", path, 300_000)
                .await
                .ok()
                .map(|bytes| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
        } else {
            None
        };
        items.push(json!({"mode":c.mode,"season":c.season,"number":c.number,"title":c.data["name"],"still":still}));
    }
    Ok(json!(items))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_absolute_number_without_counting_specials() {
        let show = json!({"seasons": [
            {"season_number":2, "episode_count":3},
            {"season_number":0, "episode_count":7},
            {"season_number":1, "episode_count":4}
        ]});
        assert_eq!(absolute_number(5, &show), Some((2, 1)));
        assert_eq!(absolute_number(8, &show), None);
    }
    #[test]
    fn fairy_tail_order() {
        let show = json!({"seasons":([48,48,54,25,51,39,12,51]).iter().enumerate().map(|(i,n)|json!({"season_number":i+1,"episode_count":n})).collect::<Vec<_>>()});
        for (n, s, e) in [
            (49, 2, 1),
            (73, 2, 25),
            (101, 3, 5),
            (151, 4, 1),
            (278, 8, 1),
            (328, 8, 51),
        ] {
            assert_eq!(absolute_number(n, &show), Some((s, e)));
        }
        let mut m = kino_media::naming(
            Path::new("Season 01/Season 03/Fairy Tail - 073 - Rainbow Cherry Blossoms.mkv"),
            kino_media::SourceKind::Series,
        );
        assert_eq!(
            numbers(&m, &show),
            [("Season-relative", 3, 73), ("Absolute", 2, 25)]
        );
        m.explicit_episode = true;
        assert_eq!(numbers(&m, &show), [("Season-relative", 3, 73)]);
    }
    #[test]
    fn conflicts_require_a_unique_title_or_rule() {
        let mut m = Media {
            episode_title: "Oracion".into(),
            ..Default::default()
        };
        let choices = [
            Candidate {
                mode: "Season-relative",
                season: 2,
                number: 4,
                data: json!({"name":"Other"}),
            },
            Candidate {
                mode: "Absolute",
                season: 1,
                number: 4,
                data: json!({"name":"Oración"}),
            },
        ];
        assert_eq!(choose(&m, &choices, "Automatic").unwrap().season, 1);
        m.episode_title.clear();
        assert!(choose(&m, &choices, "Automatic").is_none());
        assert_eq!(choose(&m, &choices, "Season-relative").unwrap().season, 2);
        m.explicit_episode = true;
        assert_eq!(choose(&m, &choices, "Absolute").unwrap().season, 2);
    }
    #[test]
    fn distinguishes_series_by_episode_name() {
        assert!(episode_matches("Oracion", "Oración"));
        assert!(episode_matches("1.23.45", "1:23:45"));
        assert!(episode_matches("Open Wide O Earth", "Open Wide, O Earth"));
        assert!(!episode_matches("Please Remain Calm", "Episode 2"));
        assert!(!episode_matches("", ""));
    }
    #[test]
    fn exact_title_and_release_year() {
        let m = Media {
            title: "The Brutalist".into(),
            year: Some(2024),
            ..Default::default()
        };
        assert!(exact(
            &m,
            &json!({"original_title":"THE BRUTALIST","release_date":"2024-12-01"})
        ));
        assert!(!exact(
            &m,
            &json!({"title":"The Brutalist","release_date":"2023-12-01"})
        ));
        assert!(!exact(
            &m,
            &json!({"title":"The Brutalist II","release_date":"2024-12-01"})
        ));
    }
    #[test]
    fn features_and_shorts_share_titles_and_years() {
        let mut m = Media {
            duration: 12063.616,
            ..Default::default()
        };
        let popular = json!({"runtime":215,"vote_count":1973,"popularity":7.2});
        assert_eq!(
            distinguish(&m, &[json!({"runtime":6}), popular.clone()]),
            Some(1)
        );
        assert_eq!(
            distinguish(&m, &[json!({"runtime":203}), popular.clone()]),
            None
        );
        assert_eq!(
            distinguish(&m, &[json!({"runtime":null}), popular.clone()]),
            None
        );
        assert_eq!(
            distinguish(
                &m,
                &[
                    json!({"runtime":null,"vote_count":0,"popularity":0.2}),
                    popular
                ]
            ),
            Some(1)
        );
        m.duration = 6533.216;
        assert_eq!(
            distinguish(&m, &[2, 109, 3, 9].map(|n| json!({"runtime":n}))),
            Some(1)
        );
        m.source_kind = Some(kino_media::SourceKind::Series);
        m.episode = Some(1);
        assert_eq!(distinguish(&m, &[json!({"runtime":109})]), None);
    }
}
