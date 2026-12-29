pub mod health;
use super::*;
use kino_media::SourceKind;
use serde::Deserialize;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Source {
    pub path: String,
    pub kind: SourceKind,
}

pub async fn load(db: &SqlitePool) -> anyhow::Result<Vec<Source>> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT path, kind FROM library_sources ORDER BY rowid")
            .fetch_all(db)
            .await?;
    rows.into_iter()
        .map(|(path, kind)| {
            let kind = match kind.as_str() {
                "movies" => SourceKind::Movies,
                "series" => SourceKind::Series,
                _ => anyhow::bail!("Unknown library type"),
            };
            Ok(Source { path, kind })
        })
        .collect()
}

pub async fn directory(root: &Path, path: &str) -> Result<PathBuf> {
    const INVALID: &str = "Choose a folder inside the media directory";
    require(
        path.is_empty()
            || path
                .split('/')
                .all(|part| !part.is_empty() && !part.starts_with('.')),
        INVALID,
    )?;
    let dir = root.join(path);
    let canonical = fs::canonicalize(&dir)
        .await
        .map_err(|_| Error::Bad(INVALID))?;
    require(
        canonical == dir && canonical.starts_with(root) && fs::metadata(&canonical).await?.is_dir(),
        INVALID,
    )?;
    Ok(canonical)
}

pub async fn folders(root: &Path, path: &str) -> Result<Vec<String>> {
    let mut entries = fs::read_dir(directory(root, path).await?)
        .await
        .map_err(|_| Error::Bad("Cannot open this folder"))?;
    let mut folders = Vec::new();
    while let Some(entry) = entries.next_entry().await? {
        if let Ok(name) = entry.file_name().into_string()
            && !name.starts_with('.')
            && entry.file_type().await?.is_dir()
        {
            folders.push(name);
        }
    }
    folders.sort_unstable_by_key(|name| name.to_lowercase());
    Ok(folders)
}

pub async fn save(a: &App, value: &Value, append: bool) -> Result<()> {
    let sources: Vec<Source> = if append {
        serde_json::from_value(value.clone()).map(|source| vec![source])
    } else {
        serde_json::from_value(value.clone())
    }
    .map_err(|_| Error::Bad("Choose Movies or Series for each folder"))?;
    for source in &sources {
        directory(&a.media, &source.path).await?;
    }
    // A tab adds one folder without overwriting edits made while its picker was open.
    let mut tx = a.db.begin_with("BEGIN IMMEDIATE").await?;
    let mut paths: Vec<String> = if append {
        sqlx::query_scalar("SELECT path FROM library_sources")
            .fetch_all(&mut *tx)
            .await?
    } else {
        sqlx::query("DELETE FROM library_sources")
            .execute(&mut *tx)
            .await?;
        Vec::new()
    };
    for source in sources {
        let path = Path::new(&source.path);
        require(
            !paths
                .iter()
                .any(|other| path.starts_with(other) || Path::new(other).starts_with(path)),
            "Choose folders that do not overlap",
        )?;
        let kind = match source.kind {
            SourceKind::Movies => "movies",
            SourceKind::Series => "series",
        };
        sqlx::query("INSERT INTO library_sources (path,kind) VALUES (?,?)")
            .bind(&source.path)
            .bind(kind)
            .execute(&mut *tx)
            .await?;
        paths.push(source.path);
    }
    tx.commit().await?;
    a.library.checks.lock().await.clear();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn upgrade_requires_sources_even_with_an_existing_catalog() -> anyhow::Result<()> {
        let db = SqlitePool::connect("sqlite::memory:").await?;
        sqlx::raw_sql(include_str!("../../migrations/0001_kino.sql"))
            .execute(&db)
            .await?;
        sqlx::raw_sql(r#"
            INSERT INTO users (id,name,admin) VALUES ('viewer','Sample',0);
            INSERT INTO media VALUES ('old','Shows/Island S01E01.mkv','abc',123,'{"episode":1}',1,1);
            INSERT INTO progress VALUES ('viewer','old',269,1);
        "#).execute(&db).await?;
        sqlx::raw_sql(include_str!("../../migrations/0006_library_sources.sql"))
            .execute(&db)
            .await?;
        assert!(load(&db).await?.is_empty());
        let visible = "SELECT count(*) FROM sourced_media";
        assert_eq!(
            sqlx::query_scalar::<_, i64>(visible).fetch_one(&db).await?,
            0
        );
        sqlx::query("INSERT INTO library_sources VALUES ('Shows','series')")
            .execute(&db)
            .await?;
        // A filename alone cannot publish the old row before the source is scanned.
        assert_eq!(
            sqlx::query_scalar::<_, i64>(visible).fetch_one(&db).await?,
            0
        );
        sqlx::query("UPDATE media SET info=json_set(info,'$.source_kind','series')")
            .execute(&db)
            .await?;
        let position: f64 =
            sqlx::query_scalar("SELECT position FROM sourced_media JOIN progress ON id=media")
                .fetch_one(&db)
                .await?;
        assert_eq!(position, 269.);
        Ok(())
    }

    #[tokio::test]
    async fn browse_only_real_directories_under_root() {
        let root = std::env::temp_dir().canonicalize().unwrap().join(id());
        fs::create_dir_all(root.join("TV/Show")).await.unwrap();
        fs::create_dir(root.join(".private")).await.unwrap();
        fs::write(root.join("movie.mp4"), b"").await.unwrap();
        std::os::unix::fs::symlink(root.parent().unwrap(), root.join("link")).unwrap();
        assert_eq!(folders(&root, "").await.unwrap(), ["TV"]);
        assert_eq!(folders(&root, "TV").await.unwrap(), ["Show"]);
        for invalid in [
            "/",
            "..",
            "TV/..",
            "TV//Show",
            "link",
            ".private",
            "movie.mp4",
        ] {
            assert!(folders(&root, invalid).await.is_err(), "{invalid}");
        }
        fs::remove_dir_all(root).await.unwrap();
    }

    #[test]
    fn health_detects_missing_or_replaced_folders_without_following_links() -> anyhow::Result<()> {
        let root = std::env::temp_dir().canonicalize()?.join(id());
        std::fs::create_dir_all(root.join("TV/.private"))?;
        std::fs::write(root.join("TV/.private/Hidden.mp4"), b"")?;
        std::fs::write(root.join("TV/Island.mkv"), b"")?;
        std::os::unix::fs::symlink(root.join("TV"), root.join("Films"))?;
        let mut files = Vec::new();
        let mut check =
            |source| health::inspect(&root, source, |path, _| files.push(path.to_owned()));
        for path in ["Films", "Missing", "TV/Island.mkv"] {
            let report = check(path);
            assert_eq!(report.issues.len(), 1);
            assert_eq!(report.issues[0].path, path);
        }
        assert!(check("").issues.is_empty());
        assert_eq!(files, [root.join("TV/Island.mkv")]);
        std::fs::remove_dir_all(root)?;
        Ok(())
    }
}
