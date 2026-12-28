-- Zero position also means playback never started. Only record known completions.
ALTER TABLE progress ADD COLUMN watched BOOLEAN NOT NULL DEFAULT 0;
