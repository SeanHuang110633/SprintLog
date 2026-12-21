CREATE TABLE IF NOT EXISTS programs (
  user_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  program_json TEXT NOT NULL,
  content_signature TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, program_id)
);

CREATE TABLE IF NOT EXISTS daily_records (
  user_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  date TEXT NOT NULL,
  record_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, program_id, date),
  FOREIGN KEY (user_id, program_id) REFERENCES programs(user_id, program_id)
);

CREATE INDEX IF NOT EXISTS daily_records_by_user_program ON daily_records(user_id, program_id);
