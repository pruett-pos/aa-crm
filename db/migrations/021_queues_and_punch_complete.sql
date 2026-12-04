-- Crew sign-off on the closeout punchlist: who pressed "Complete" and when. Cleared if an item is un-ticked.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS punchlist_completed_at timestamptz;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS punchlist_completed_by uuid REFERENCES users(id);

-- Follow-ups on insurance depreciation checks, for the accounting queue ("last follow-up").
CREATE TABLE IF NOT EXISTS depreciation_followups (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id     uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  note       text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 300),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS depreciation_followups_job_idx ON depreciation_followups (job_id, created_at DESC);
