CREATE TABLE episode_rules (
 id TEXT PRIMARY KEY, source TEXT NOT NULL, series INTEGER NOT NULL,
 file TEXT NOT NULL, label TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('Absolute','Season-relative')),
 UNIQUE(source,series,file)
);
