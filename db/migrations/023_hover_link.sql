-- Hover link per job (mirrors the CompanyCam link columns in 010): the Hover job made or matched for this job.
-- Applied by the migration runner on deploy. Nothing existing is changed.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hover_job_id text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hover_web_url text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hover_status text NOT NULL DEFAULT 'none';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hover_link_method text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hover_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hover_next_attempt_at timestamptz;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hover_error text;
DO $$ BEGIN
  ALTER TABLE jobs ADD CONSTRAINT jobs_hover_status_check CHECK (hover_status IN ('none','pending','linked','error'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS jobs_hover_job_id_key ON jobs (hover_job_id);
