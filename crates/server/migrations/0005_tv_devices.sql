-- Device sessions participate in sign-out, recovery and suspension. Their
-- identifiers are independent of both credentials, which rotate together.
CREATE TABLE tv_devices (
    session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    access_hash TEXT NOT NULL UNIQUE,
    refresh_hash TEXT NOT NULL UNIQUE,
    access_expires INTEGER NOT NULL
);
