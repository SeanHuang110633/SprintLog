-- Phase 2/Running integration: additive, backward-compatible migration.
-- Existing strength programs and daily_records rows require no rewrite or re-upload.

ALTER TABLE programs ADD COLUMN cycle_id TEXT;
ALTER TABLE programs ADD COLUMN training_type TEXT NOT NULL DEFAULT 'strength';
ALTER TABLE programs ADD COLUMN format_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE daily_records ADD COLUMN record_type TEXT NOT NULL DEFAULT 'strength';
ALTER TABLE daily_records ADD COLUMN format_version INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS programs_by_user_cycle ON programs(user_id, cycle_id);
CREATE INDEX IF NOT EXISTS programs_by_user_type ON programs(user_id, training_type);
CREATE INDEX IF NOT EXISTS daily_records_by_user_type_date ON daily_records(user_id, record_type, date);
