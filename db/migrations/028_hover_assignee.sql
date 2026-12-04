-- Who a Hover job was assigned to when the job's estimator is not a Hover user (so the job page can say so).
-- Null when the job went to the estimator, or when no Hover job was made by the CRM. Nothing existing is changed.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hover_assigned_to text;
