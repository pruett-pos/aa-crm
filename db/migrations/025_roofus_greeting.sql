-- Roofus daily welcome. roofus_greeted_on is the company-time (America/Chicago) date the person closed today's card; null means never.
-- roofus_voice lets each person turn the spoken greeting off (on by default). Nothing existing is changed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS roofus_greeted_on date;
ALTER TABLE users ADD COLUMN IF NOT EXISTS roofus_voice boolean NOT NULL DEFAULT true;
