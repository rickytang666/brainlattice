-- how many parts of the pdf the ai couldn't read; null on projects from before this was saved
ALTER TABLE projects ADD COLUMN IF NOT EXISTS failed_parts INTEGER;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS total_parts INTEGER;
