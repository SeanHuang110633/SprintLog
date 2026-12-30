-- Phase 6: Additive, backward-compatible Exercise Library & Key Mappings migration.
-- Built-in strength exercises remain in application code; only user custom exercises,
-- overrides, and source-key mappings are stored per user_id in D1.

CREATE TABLE IF NOT EXISTS user_exercises (
  user_id TEXT NOT NULL,
  exercise_key TEXT NOT NULL,
  exercise_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, exercise_key)
);

CREATE INDEX IF NOT EXISTS user_exercises_by_user ON user_exercises(user_id);

CREATE TABLE IF NOT EXISTS exercise_mappings (
  user_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  target_exercise_key TEXT NOT NULL,
  mapping_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_key)
);

CREATE INDEX IF NOT EXISTS exercise_mappings_by_user ON exercise_mappings(user_id);
