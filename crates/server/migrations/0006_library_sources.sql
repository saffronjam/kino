-- An empty source list exposes no media. Keep IDs and progress for re-added paths.
CREATE TABLE library_sources (
    path TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('movies', 'series'))
);

-- A source change takes effect immediately, even while the previous scan finishes.
CREATE VIEW sourced_media AS
SELECT m.*, m.rowid AS insertion_order
FROM media m
WHERE EXISTS (
    SELECT 1 FROM library_sources s
    WHERE (s.path = '' OR instr(m.path, s.path || '/') = 1)
      AND s.kind = json_extract(m.info, '$.source_kind')
);
