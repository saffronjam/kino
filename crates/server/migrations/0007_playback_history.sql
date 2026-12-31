-- Stream handles authorize reads and can change mid-playback. Neither is a history ID.
CREATE TABLE playouts (
 id TEXT PRIMARY KEY, viewer TEXT NOT NULL, media TEXT NOT NULL, title TEXT NOT NULL,
 duration REAL NOT NULL, started INTEGER NOT NULL, latest TEXT NOT NULL,
 updated INTEGER NOT NULL, problems INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX recent_playouts ON playouts(updated DESC,id);
CREATE TABLE player_sessions (
 id TEXT PRIMARY KEY, playout TEXT NOT NULL REFERENCES playouts ON DELETE CASCADE,
 device TEXT NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL,
 position REAL NOT NULL, seconds REAL NOT NULL DEFAULT 0, status TEXT NOT NULL,
 problems INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX history_device ON player_sessions(device);
CREATE INDEX session_history ON player_sessions(playout,started);
CREATE TABLE playback_jobs (
 id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES player_sessions ON DELETE CASCADE,
 started INTEGER NOT NULL, details TEXT NOT NULL
);
CREATE INDEX job_history ON playback_jobs(session);
CREATE TABLE playback_events (
 id INTEGER PRIMARY KEY, session TEXT NOT NULL REFERENCES player_sessions ON DELETE CASCADE,
 job TEXT REFERENCES playback_jobs ON DELETE SET NULL, time INTEGER NOT NULL,
 position REAL NOT NULL, kind TEXT NOT NULL, details TEXT NOT NULL, seq INTEGER,
 UNIQUE(session,seq)
);
CREATE INDEX event_history ON playback_events(session,id);
CREATE INDEX event_expiry ON playback_events(time);
CREATE INDEX job_events ON playback_events(job);
ALTER TABLE progress ADD COLUMN playout TEXT;
ALTER TABLE progress ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
CREATE INDEX linked_progress ON progress(playout) WHERE playout IS NOT NULL;
CREATE TRIGGER forget_playout AFTER DELETE ON playouts
BEGIN UPDATE progress SET playout=NULL WHERE playout=OLD.id; END;
