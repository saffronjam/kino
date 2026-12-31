-- File analysis survives re-identification. Only the derived markers depend on peers.
CREATE TABLE episode_analysis (
    media TEXT PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    stamp TEXT NOT NULL,
    version INTEGER NOT NULL,
    chapters TEXT NOT NULL,
    opening BLOB,
    ending BLOB,
    cohort TEXT,
    identity TEXT,
    segments TEXT
);
