-- lets only one export dispatch run per project; the hold lapses at export_hold_until so a crash can't block it
ALTER TABLE projects ADD COLUMN IF NOT EXISTS export_hold_token VARCHAR;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS export_hold_until TIMESTAMP WITH TIME ZONE;
