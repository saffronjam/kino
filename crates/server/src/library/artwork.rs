//! Private, content-addressed artwork shared by all media. Only library
//! writers create renditions. A request never opens a video or runs FFmpeg.
use super::*;
use std::io::ErrorKind;

const WIDTHS: [u16; 3] = [480, 768, 1024];
const ORIGINAL: &str = "original.jpg";

fn valid(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

fn directory(root: &Path, key: &str) -> PathBuf {
    root.join("artwork").join(&key[..2]).join(key)
}

async fn exists(path: &Path) -> std::io::Result<bool> {
    match fs::metadata(path).await {
        Ok(meta) => Ok(meta.len() != 0),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

pub async fn present(root: &Path, m: &Media) -> anyhow::Result<bool> {
    for key in m.cover.iter().chain(&m.backdrop) {
        if !valid(key) || !exists(&directory(root, key).join(ORIGINAL)).await? {
            return Ok(false);
        }
    }
    Ok(m.cover.is_some())
}

pub async fn store(root: &Path, data: &[u8]) -> anyhow::Result<String> {
    // Include the rendition recipe in the identity. Never change bytes in
    // place under a URL that a paired TV can retain indefinitely.
    let mut hash = openssl::sha::Sha256::new();
    hash.update(b"kino/jpeg-lanczos-q3/v1\0");
    hash.update(data);
    let key = hex::encode(hash.finish());
    let dir = directory(root, &key);
    let file = dir.join(ORIGINAL);
    if !exists(&file).await? {
        fs::create_dir_all(dir).await?;
        let temp = root.join("artwork-tmp").join(id());
        fs::write(&temp, data).await?;
        fs::rename(temp, file).await?;
    }
    Ok(key)
}

// Run with the exclusive server lock before accepting requests. Upgrades
// import the original bytes once. Scans populate the remaining sizes.
pub async fn initialize(root: &Path, db: &SqlitePool) -> anyhow::Result<()> {
    let scratch = root.join("artwork-tmp");
    if fs::try_exists(&scratch).await? {
        fs::remove_dir_all(&scratch).await?;
    }
    fs::create_dir(scratch).await?;
    fs::create_dir_all(root.join("artwork")).await?;
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id,info FROM media WHERE json_type(info,'$.art') IS NOT NULL")
            .fetch_all(db)
            .await?;
    if rows.is_empty() {
        return Ok(());
    }
    let mut tx = db.begin().await?;
    let mut imported = HashMap::new();
    for (uid, info) in rows {
        let mut info: Value = serde_json::from_str(&info)?;
        let Some(fields) = info.as_object_mut() else {
            continue;
        };
        let cover = fields.remove("art") == Some(json!(true));
        let series = fields.remove("series_art") == Some(json!(true));
        fields.remove("art_version");
        let assets = root.join("assets");
        let mut paths = Vec::new();
        if cover && uuid::Uuid::parse_str(&uid).is_ok() {
            paths.push(("cover", assets.join(&uid).join("cover.jpg")));
        }
        if series && let Some(n) = fields.get("tmdb").and_then(Value::as_u64) {
            paths.push(("backdrop", assets.join(format!("series/{n}.jpg"))));
        }
        for (field, path) in paths {
            if !imported.contains_key(&path) && exists(&path).await? {
                imported.insert(path.clone(), store(root, &fs::read(&path).await?).await?);
            }
            if let Some(key) = imported.get(&path) {
                fields.insert(field.into(), json!(key));
            }
        }
        sqlx::query("UPDATE media SET info=? WHERE id=?")
            .bind(info.to_string())
            .bind(uid)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    // Only retire successfully imported cache files after committing all
    // references. An interruption before commit leaves the old catalog intact.
    for path in imported.keys() {
        if let Err(e) = fs::remove_file(path).await {
            tracing::warn!("Retiring imported cover {}: {e}", path.display());
        }
    }
    Ok(())
}

pub async fn prepare(
    a: &App,
    m: &Media,
    prepared: &mut HashSet<String>,
    job: Option<(usize, &str)>,
) -> anyhow::Result<()> {
    for key in m.cover.iter().chain(&m.backdrop) {
        if valid(key) && prepared.insert(key.clone()) {
            generate(a, &directory(&a.dir, key), job).await?;
        }
    }
    Ok(())
}

async fn generate(a: &App, dir: &Path, job: Option<(usize, &str)>) -> anyhow::Result<()> {
    let mut missing = Vec::new();
    for width in WIDTHS {
        let name = format!("{width}.jpg");
        if !exists(&dir.join(&name)).await? {
            missing.push((width, name));
        }
    }
    if missing.is_empty() {
        return Ok(());
    }
    if let Some((index, label)) = job {
        stage(a, "Prepare thumbnails", index, label).await?;
    }
    let pending = a.dir.join("artwork-tmp").join(id());
    fs::create_dir(&pending).await?;
    let mut cmd = ffmpeg();
    cmd.args(["-protocol_whitelist", "file", "-f", "jpeg_pipe", "-i"])
        .arg(dir.join(ORIGINAL));
    for (width, name) in &missing {
        cmd.args([
            "-map",
            "0:v:0",
            "-vf",
            &format!("scale='min({width},iw)':-2:flags=lanczos"),
            "-frames:v",
            "1",
            "-q:v",
            "3",
            "-update",
            "1",
        ])
        .arg(pending.join(name));
    }
    let result = async {
        let ok = if job.is_some() {
            a.library.run(&mut cmd, 30).await?
        } else {
            kino_media::run(&mut cmd, 30).await.is_ok()
        };
        if !ok {
            tracing::warn!("Could not prepare thumbnails for {}", dir.display());
            return Ok(());
        }
        for (_, name) in missing {
            let from = pending.join(&name);
            if exists(&from).await? {
                fs::rename(from, dir.join(name)).await?;
            }
        }
        Ok(())
    }
    .await;
    fs::remove_dir_all(pending).await?;
    result
}

// The scanner is the only background writer. Exclude manual matches from
// the reference snapshot through deletion, and give open clients a day.
pub async fn collect(a: &App) -> anyhow::Result<()> {
    let _exclusive = a.library.artwork_writes.write().await;
    sweep(&a.dir, &a.db).await
}

async fn sweep(root: &Path, db: &SqlitePool) -> anyhow::Result<()> {
    let refs: HashSet<String> = sqlx::query_scalar(
        "SELECT json_extract(info,'$.cover') FROM media WHERE available AND json_extract(info,'$.cover') IS NOT NULL
         UNION SELECT json_extract(info,'$.backdrop') FROM media WHERE available AND json_extract(info,'$.backdrop') IS NOT NULL"
    ).fetch_all(db).await?.into_iter().collect();
    let base = root.join("artwork");
    tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        for entry in walkdir::WalkDir::new(&base).min_depth(2).max_depth(2) {
            let entry = entry?;
            let Some(key) = entry.file_name().to_str() else {
                continue;
            };
            if !entry.file_type().is_dir()
                || !valid(key)
                || entry.path().parent() != Some(base.join(&key[..2]).as_path())
            {
                continue;
            }
            // Measure from loss of the last reference, not creation of the image.
            let marker = entry.path().join("unused");
            if refs.contains(key) {
                if marker.try_exists()? {
                    std::fs::remove_file(marker)?;
                }
            } else if !marker.try_exists()? {
                std::fs::File::create_new(marker)?;
            } else if marker
                .metadata()?
                .modified()?
                .elapsed()
                .is_ok_and(|age| age.as_secs() > 86400)
            {
                std::fs::remove_dir_all(entry.path())?;
            }
        }
        Ok(())
    })
    .await?
}

pub async fn serve(
    State(a): State<App>,
    Param((key, file)): Param<(String, String)>,
    Extension(viewer): Extension<auth::Viewer>,
) -> Result<Response> {
    if !valid(&key) || (file != ORIGINAL && !WIDTHS.iter().any(|w| file == format!("{w}.jpg"))) {
        return Ok(StatusCode::NOT_FOUND.into_response());
    }
    let dir = directory(&a.dir, &key);
    let (bytes, exact) = match fs::read(dir.join(&file)).await {
        Ok(bytes) if !bytes.is_empty() => (bytes, true),
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
        _ if file != ORIGINAL => match fs::read(dir.join(ORIGINAL)).await {
            Ok(bytes) => (bytes, false),
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Ok(StatusCode::NOT_FOUND.into_response());
            }
            Err(e) => return Err(e.into()),
        },
        _ => return Ok(StatusCode::NOT_FOUND.into_response()),
    };
    let mut response = ([("content-type", "image/jpeg")], bytes).into_response();
    // An in-progress scan may only have the original. Never persist that
    // response under the URL of a different rendition.
    if exact {
        let headers = response.headers_mut();
        headers.insert(
            "cache-control",
            "private, max-age=31536000, immutable".parse().unwrap(),
        );
        headers.append(
            "vary",
            if viewer.tv { "Authorization" } else { "Cookie" }
                .parse()
                .unwrap(),
        );
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn upgrade_and_collect_shared_images() -> anyhow::Result<()> {
        let db = SqlitePool::connect("sqlite::memory:").await?;
        sqlx::migrate!().run(&db).await?;
        let root = std::env::temp_dir().join(id());
        let assets = root.join("assets");
        let ids = [id(), id()];
        for uid in &ids {
            let info =
                json!({"title":"Episode","art":true,"art_version":id(),"series_art":true,"tmdb":1});
            sqlx::query("INSERT INTO media VALUES (?1,?1,'stamp',1,?2,1,1)")
                .bind(uid)
                .bind(info.to_string())
                .execute(&db)
                .await?;
            fs::create_dir_all(assets.join(uid)).await?;
            fs::write(assets.join(uid).join("cover.jpg"), b"same still").await?;
        }
        fs::create_dir_all(assets.join("series")).await?;
        fs::write(assets.join("series/1.jpg"), b"show").await?;

        // Interrupt publication after importing the files. A restart can retry.
        sqlx::query(
            "CREATE TRIGGER interrupt BEFORE UPDATE ON media BEGIN SELECT RAISE(ABORT,'stop'); END",
        )
        .execute(&db)
        .await?;
        assert!(initialize(&root, &db).await.is_err());
        assert!(assets.join("series/1.jpg").exists());
        sqlx::query("DROP TRIGGER interrupt").execute(&db).await?;
        initialize(&root, &db).await?;
        initialize(&root, &db).await?;
        let key = store(&root, b"same still").await?;
        let backdrop = store(&root, b"show").await?;
        assert_ne!(key, backdrop);
        assert!(valid(&key));
        assert!(!valid(&"../".repeat(22)));
        assert!(!assets.join("series/1.jpg").exists());
        let rows: Vec<String> = sqlx::query_scalar("SELECT info FROM media")
            .fetch_all(&db)
            .await?;
        assert_eq!(rows.len(), 2);
        for row in rows {
            let value: Value = serde_json::from_str(&row)?;
            assert_eq!(
                value,
                json!({"title":"Episode","cover":key,"backdrop":backdrop,"tmdb":1})
            );
        }
        let dir = directory(&root, &key);
        let marker = dir.join("unused");
        sqlx::query("UPDATE media SET available=0 WHERE id=?")
            .bind(&ids[0])
            .execute(&db)
            .await?;
        sweep(&root, &db).await?;
        assert!(!marker.exists());
        sqlx::query("UPDATE media SET available=0")
            .execute(&db)
            .await?;
        sweep(&root, &db).await?;
        assert!(marker.exists());
        sqlx::query("UPDATE media SET available=1")
            .execute(&db)
            .await?;
        sweep(&root, &db).await?;
        assert!(!marker.exists());
        sqlx::query("UPDATE media SET available=0")
            .execute(&db)
            .await?;
        sweep(&root, &db).await?;
        std::fs::File::open(marker)?.set_modified(std::time::SystemTime::UNIX_EPOCH)?;
        sweep(&root, &db).await?;
        assert!(!dir.exists());
        assert!(directory(&root, &backdrop).exists());
        fs::remove_dir_all(root).await?;
        Ok(())
    }
}
