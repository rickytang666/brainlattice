-- waiting longer for a busy projects table would block every query behind this one and freeze the live server
SET LOCAL lock_timeout = '3s';
-- how many parts of the pdf the ai couldn't read; null on projects from before this was saved
ALTER TABLE projects ADD COLUMN IF NOT EXISTS failed_parts INTEGER;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS total_parts INTEGER;
