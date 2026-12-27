use super::*;
use anyhow::{Result, ensure};
use kino_media::Media;
use openssl::symm::{Cipher, decrypt_aead, encrypt_aead};
use reqwest::{RequestBuilder, Response as HttpResponse};
use std::env;
pub const KEYS: [&str; 4] = [
    "TMDB_TOKEN",
    "OPENSUBTITLES_API_KEY",
    "OPENSUBTITLES_USERNAME",
    "OPENSUBTITLES_PASSWORD",
];
const OS: &str = "https://api.opensubtitles.com/api/v1";
fn master() -> Result<Vec<u8>> {
    let key = hex::decode(env::var("KINO_SECRET_KEY")?.trim())?;
    ensure!(key.len() == 32, "Invalid key length");
    Ok(key)
}
pub async fn set(a: &App, key: &str, value: &str) -> super::Result<()> {
    require(
        KEYS.contains(&key) && env::var_os(key).is_none(),
        "Managed by the server environment",
    )?;
    if value.is_empty() {
        sqlx::query("DELETE FROM config WHERE name=?")
            .bind(key)
            .execute(&a.db)
            .await?;
        return Ok(());
    }
    let master = master().map_err(|_| {
        Error::Bad("Configure a 32-byte hexadecimal KINO_SECRET_KEY on the server first")
    })?;
    let mut nonce = [0u8; 12];
    openssl::rand::rand_bytes(&mut nonce)?;
    let mut tag = [0u8; 16];
    let encrypted = encrypt_aead(
        Cipher::aes_256_gcm(),
        &master,
        Some(&nonce),
        key.as_bytes(),
        value.as_bytes(),
        &mut tag,
    )?;
    let stored = hex::encode([nonce.as_slice(), &tag, &encrypted].concat());
    sqlx::query("INSERT OR REPLACE INTO config VALUES(?,?)")
        .bind(key)
        .bind(stored)
        .execute(&a.db)
        .await?;
    Ok(())
}
async fn get(a: &App, key: &str) -> Result<Option<String>> {
    if let Ok(v) = env::var(key) {
        return Ok((!v.is_empty()).then_some(v));
    }
    let Some(s) = sqlx::query_scalar::<_, String>("SELECT value FROM config WHERE name=?")
        .bind(key)
        .fetch_optional(&a.db)
        .await?
    else {
        return Ok(None);
    };
    let bytes = hex::decode(s)?;
    ensure!(bytes.len() >= 28);
    let value = decrypt_aead(
        Cipher::aes_256_gcm(),
        &master()?,
        Some(&bytes[..12]),
        key.as_bytes(),
        &bytes[28..],
        &bytes[12..28],
    )?;
    Ok(Some(String::from_utf8(value)?))
}
pub async fn status(a: &App) -> Value {
    let mut status = json!({});
    for key in KEYS {
        let val = get(a, key).await;
        status[key] = json!({"locked":env::var_os(key).is_some(),"set":matches!(val,Ok(Some(_))),"error":val.is_err(),"editable":master().is_ok()});
    }
    status
}
fn os(c: RequestBuilder, k: &str) -> RequestBuilder {
    c.header("Api-Key", k)
        .header("User-Agent", concat!("Kino v", env!("CARGO_PKG_VERSION")))
}
async fn login(a: &App, key: &str) -> Result<Option<String>> {
    let user = get(a, KEYS[2]).await?;
    let pass = get(a, KEYS[3]).await?;
    if user.is_none() && pass.is_none() {
        return Ok(None);
    }
    let r:Value=os(a.http.post(format!("{OS}/login")),key).json(&json!({"username":user.context("Missing username")?,"password":pass.context("Missing password")?})).send().await?.error_for_status()?.json().await?;
    Ok(Some(
        r["token"].as_str().context("Missing login token")?.into(),
    ))
}
pub async fn test(a: &App, key: &str) -> super::Result<()> {
    let k = get(a, key)
        .await
        .map_err(|_| Error::Bad("Could not decrypt saved credential"))?
        .ok_or(Error::Bad("No credential configured"))?;
    let r = match key {
        "TMDB_TOKEN" => a
            .http
            .get("https://api.themoviedb.org/3/configuration")
            .bearer_auth(&k),
        "OPENSUBTITLES_API_KEY" => os(a.http.get(format!("{OS}/infos/languages")), &k),
        _ => return Err(Error::Bad("Unknown integration")),
    };
    let res = r
        .send()
        .await
        .map_err(|_| Error::Bad("Provider unreachable. Check DNS and TLS."))?;
    match res.status().as_u16() {
        200..=299 => {}
        401 | 403 => return Err(Error::Bad("Provider rejected the API key")),
        429 => return Err(Error::Bad("Rate limit reached")),
        _ => return Err(Error::Bad("Provider returned an error")),
    }
    if key == KEYS[1] {
        login(a, &k)
            .await
            .map_err(|_| Error::Bad("Check OpenSubtitles username and password"))?;
    }
    Ok(())
}
async fn limited(mut r: HttpResponse, max: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= max,
            "Provider response too large"
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
pub async fn metadata(a: &App, m: &mut Media, dir: &Path) -> Result<()> {
    let Some(token) = get(a, KEYS[0]).await? else {
        return Ok(());
    };
    let kind = if m.episode.is_some() { "tv" } else { "movie" };
    let mut req = a
        .http
        .get(format!("https://api.themoviedb.org/3/search/{kind}"))
        .bearer_auth(&token)
        .query(&[("query", &m.title)]);
    if let Some(year) = m.year {
        req = req.query(&[(
            if kind == "tv" {
                "first_air_date_year"
            } else {
                "primary_release_year"
            },
            year,
        )]);
    }
    let r: Value = req.send().await?.error_for_status()?.json().await?;
    let matches: Vec<_> = r["results"]
        .as_array()
        .context("Invalid metadata")?
        .iter()
        .filter(|v| {
            ["title", "name", "original_title", "original_name"]
                .iter()
                .any(|k| field(v, k).eq_ignore_ascii_case(&m.title))
        })
        .collect();
    if matches.len() != 1 {
        m.issue = if matches.is_empty() {
            "No exact TMDB match"
        } else {
            "Several TMDB matches"
        }
        .into();
        return Ok(());
    }
    let id = matches[0]["id"].as_u64().context("Invalid title")?;
    let v: Value = a
        .http
        .get(format!("https://api.themoviedb.org/3/{kind}/{id}"))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    m.tmdb = Some(id);
    m.overview = field(&v, "overview").into();
    m.issue.clear();
    m.genres = v["genres"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|g| field(g, "name").into())
        .collect();
    if m.year.is_none() {
        m.year = field(
            &v,
            if kind == "tv" {
                "first_air_date"
            } else {
                "release_date"
            },
        )
        .get(..4)
        .and_then(|s| s.parse().ok());
    }
    if let Some(path) = v["backdrop_path"].as_str() {
        let res = a
            .http
            .get(format!("https://image.tmdb.org/t/p/w1280{path}"))
            .send()
            .await?
            .error_for_status()?;
        let bytes = limited(res, 12_000_000).await?;
        ensure!(bytes.starts_with(&[255, 216, 255]));
        tokio::fs::write(dir.join("cover.jpg"), bytes).await?;
        m.art = true;
    }
    Ok(())
}
pub async fn subtitle(a: &App, m: &Media, lang: &str, dir: &Path) -> Result<bool> {
    let Some(key) = get(a, KEYS[1]).await? else {
        return Ok(false);
    };
    let mut req = os(a.http.get(format!("{OS}/subtitles")), &key)
        .query(&[("languages", lang), ("query", &m.title)]);
    if let (Some(s), Some(e)) = (m.season, m.episode) {
        req = req.query(&[("season_number", s), ("episode_number", e)]);
    } else if let Some(y) = m.year {
        req = req.query(&[("year", y)]);
    }
    if let Some(id) = m.tmdb {
        req = req.query(&[(
            if m.episode.is_some() {
                "parent_tmdb_id"
            } else {
                "tmdb_id"
            },
            id,
        )]);
    }
    let v: Value = req.send().await?.error_for_status()?.json().await?;
    let Some(file) = v["data"][0]["attributes"]["files"][0]["file_id"].as_u64() else {
        return Ok(false);
    };
    let mut req = os(a.http.post(format!("{OS}/download")), &key);
    if let Some(token) = login(a, &key).await? {
        req = req.bearer_auth(token);
    }
    let v: Value = req
        .json(&json!({"file_id":file,"sub_format":"srt"}))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let url = url::Url::parse(field(&v, "link"))?;
    ensure!(
        url.scheme() == "https"
            && url.host_str().is_some_and(
                |s| s.ends_with(".opensubtitles.com") || s.ends_with(".opensubtitles.org")
            )
    );
    let data = limited(a.http.get(url).send().await?.error_for_status()?, 4_000_000).await?;
    tokio::fs::write(dir.join(format!("remote-{lang}.srt")), data).await?;
    Ok(true)
}
