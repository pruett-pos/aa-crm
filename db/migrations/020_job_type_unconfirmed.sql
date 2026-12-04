-- A CSR who is told "not sure" (insurance or retail) books the job as retail and flags it, so the estimator
-- confirms the type at the inspection. Existing jobs are all confirmed.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS job_type_unconfirmed boolean NOT NULL DEFAULT false;
