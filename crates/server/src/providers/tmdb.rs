use super::*;
use crate::library::artwork;
use base64::{Engine, engine::general_purpose::STANDARD};
use futures::{StreamExt, TryStreamExt, stream};
use std::collections::HashMap;

const API: &str = "https://api.themoviedb.org/3";
const LIMIT: usize = 6;

// Some releases number episodes across seasons. Season zero is specials.
fn episode_number(m: &Media, show: &Value) -> Option<(u32, u32)> {
    let mut number = m.episode?;
    if let Some(season) = m.season {
        return Some((season, number));
    }
    let mut seasons: Vec<_> = show["seasons"]
        .as_array()?
        .iter()
        .filter_map(|s| {
            Some((
                u32::try_from(s["season_number"].as_u64()?).ok()?,
                u32::try_from(s["episode_count"].as_u64()?).ok()?,
            ))
        })
        .filter(|(season, _)| *season > 0)
        .collect();
    seasons.sort_unstable();
    for (season, count) in seasons {
        if number <= count {
            return (number > 0).then_some((season, number));
        }
        number -= count;
    }
    None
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
        text.to_lowercase()
            .chars()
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
                    let numbers = match (m.season, m.episode) {
                        (Some(s), Some(e)) => Some((s, e)),
                        _ => episode_number(m, &self.title(a, m, token, id).await?),
                    };
                    if let Some((s, e)) = numbers
                        && let Some(ep) = self.episode(a, token, id, s, e).await?
                        && episode_matches(&m.episode_title, field(&ep, "name"))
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

    pub async fn metadata(&mut self, a: &App, m: &mut Media) -> Result<()> {
        if m.is_series() && m.episode.is_none() {
            m.issue = "Check episode number".into();
            return Ok(());
        }
        let Some(token) = get(a, KEYS[0]).await? else {
            return Ok(());
        };
        let Some(v) = self.lookup(a, m, &token).await? else {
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
            let Some((s, e)) = episode_number(m, &v) else {
                m.issue = "Check episode number".into();
                return Ok(());
            };
            m.season = Some(s);
            m.episode = Some(e);
            if let std::collections::hash_map::Entry::Vacant(slot) = self.backdrops.entry(id) {
                let key = if let Some(path) = v["backdrop_path"].as_str()
                    && let Ok(bytes) = image(a, "w1280", path, 12_000_000).await
                {
                    Some(artwork::store(&a.dir, &bytes).await?)
                } else {
                    None
                };
                slot.insert(key);
            }
            m.backdrop = self.backdrops[&id].clone();
            let Some(episode) = self.episode(a, &token, id, s, e).await? else {
                m.issue = "Episode missing on TMDB".into();
                return Ok(());
            };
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
        let mut m = Media {
            episode: Some(5),
            ..Media::default()
        };
        assert_eq!(episode_number(&m, &show), Some((2, 1)));
        m.episode = Some(8);
        assert_eq!(episode_number(&m, &show), None);
        m.season = Some(1);
        assert_eq!(episode_number(&m, &show), Some((1, 8)));
    }
    #[test]
    fn distinguishes_series_by_episode_name() {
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
