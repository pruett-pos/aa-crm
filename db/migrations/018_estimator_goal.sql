-- Monthly sales goal per estimator, set by an admin (Settings, Users). Null means no goal. Shown on the estimator's home screen.
ALTER TABLE users ADD COLUMN IF NOT EXISTS monthly_goal_cents bigint CHECK (monthly_goal_cents IS NULL OR monthly_goal_cents > 0);
