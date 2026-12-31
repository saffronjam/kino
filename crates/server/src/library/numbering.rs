use super::*;

pub async fn change(a: &App, op: &str, key: &str, v: &Value) -> Result<Option<Value>> {
    let source: String = if op == "reset-numbering" {
        sqlx::query_scalar("DELETE FROM episode_rules WHERE id=? RETURNING source")
            .bind(key)
            .fetch_one(&a.db)
            .await?
    } else {
        let (path, info, source): (String, String, String) = sqlx::query_as(
            "SELECT m.path,m.info,s.path FROM sourced_media m JOIN library_sources s
        ON s.kind='series' AND (s.path='' OR instr(m.path,s.path||'/')=1)
        WHERE m.id=? AND available=1 AND json_extract(info,'$.source_kind')='series'",
        )
        .bind(key)
        .fetch_one(&a.db)
        .await?;
        let m: Media = serde_json::from_str(&info)?;
        let series = m.tmdb.ok_or(Error::Bad("Identify the series first"))? as i64;
        let count:i64=sqlx::query_scalar("SELECT count(*) FROM sourced_media WHERE available=1 AND (?1='' OR instr(path,?1||'/')=1)
            AND json_extract(info,'$.source_kind')='series' AND json_extract(info,'$.tmdb')=?2")
            .bind(&source).bind(series).fetch_one(&a.db).await?;
        if op == "episode-options" {
            let choices = providers::tmdb::options(a, &path, &m)
                .await
                .map_err(|_| Error::Bad("Could not load episodes"))?;
            return Ok(Some(
                json!({"choices":choices,"count":count,"series":series}),
            ));
        }
        let mode = field(v, "mode");
        let all = v["all"] == true;
        require(
            matches!(mode, "Absolute" | "Season-relative")
                && v["series"] == series
                && (!all || v["count"] == count),
            "The library changed. Refresh and try again.",
        )?;
        let label = if all { &m.title } else { &path };
        let saved=sqlx::query("INSERT INTO episode_rules(id,source,series,file,label,mode)
            SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM sourced_media WHERE id=? AND info=? AND available=1)
            ON CONFLICT(source,series,file) DO UPDATE SET mode=excluded.mode")
            .bind(id()).bind(&source).bind(series).bind(if all{""}else{&path}).bind(label).bind(mode)
            .bind(key).bind(info).execute(&a.db).await?;
        require(
            saved.rows_affected() == 1,
            "The library changed. Refresh and try again.",
        )?;
        source
    };
    // A running scan already took a snapshot of the rules.
    a.library.queue(ScanAction::Source(source), true).await;
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn per_file_rules_win_and_removed_sources_cannot_override_new_ones() -> anyhow::Result<()>
    {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await?;
        sqlx::migrate!().run(&db).await?;
        sqlx::raw_sql("INSERT INTO library_sources VALUES('Shows','series');
            INSERT INTO episode_rules VALUES('a','Shows',1,'','Show','Absolute'),('b','Shows',1,'Shows/A','A','Season-relative');").execute(&db).await?;
        let mut m = naming(
            Path::new("Shows/Season 2/Show - 049 - Example.mkv"),
            SourceKind::Series,
        );
        m.duration = 1.;
        m.tmdb = Some(1);
        m.episode_match = Some("Absolute".into());
        let rules = providers::tmdb::Rules::load(&db).await?;
        assert!(rules.pending("Shows/A", &m));
        assert!(!rules.pending("Shows/B", &m));
        sqlx::query("DELETE FROM episode_rules WHERE id='b'")
            .execute(&db)
            .await?;
        assert!(
            !providers::tmdb::Rules::load(&db)
                .await?
                .pending("Shows/A", &m)
        );
        sqlx::query("DELETE FROM library_sources")
            .execute(&db)
            .await?;
        assert!(
            providers::tmdb::Rules::load(&db)
                .await?
                .pending("Shows/A", &m)
        );
        Ok(())
    }
}
