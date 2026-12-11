-- Import Xactimate estimates on insurance jobs (decided by AL, 2026-12). Safe to re-run.
-- The original PDF is a `documents` row (kind 'xactimate', bytes in file_data). Money is integer cents.

-- One imported estimate. revision 1 is the original; a later import for the same claim is a supplement.
CREATE TABLE IF NOT EXISTS xactimate_estimates (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id                uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  document_id           uuid NOT NULL REFERENCES documents(id),
  revision              integer NOT NULL CHECK (revision >= 1),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','applied','discarded')),
  claim_number          text,
  estimate_name         text,
  price_list            text,
  -- The PDF's own summary as read (null = could not be read; the review screen asks for it).
  line_item_total_cents bigint,
  material_tax_cents    bigint,
  overhead_cents        bigint,
  profit_cents          bigint,
  rcv_cents             bigint,
  depreciation_cents    bigint,
  acv_cents             bigint,
  deductible_cents      bigint,
  net_claim_cents       bigint,
  -- What the parser could not read, for the review screen (list of {field, message, raw}).
  problems              jsonb NOT NULL DEFAULT '[]',
  imported_by           uuid REFERENCES users(id),
  imported_at           timestamptz NOT NULL DEFAULT now(),
  applied_by            uuid REFERENCES users(id),
  applied_at            timestamptz
);
CREATE INDEX IF NOT EXISTS xactimate_estimates_job_idx ON xactimate_estimates (job_id, revision);

-- One line item as the carrier priced it. Null numbers = unreadable (fixed by hand on review before applying).
CREATE TABLE IF NOT EXISTS xactimate_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  estimate_id        uuid NOT NULL REFERENCES xactimate_estimates(id) ON DELETE CASCADE,
  sort_order         integer NOT NULL,
  line_no            integer,
  section            text NOT NULL,
  description        text NOT NULL,
  quantity           numeric(12,2),
  unit               text,
  unit_price_cents   bigint,
  tax_cents          bigint,
  op_cents           bigint,
  rcv_cents          bigint,
  depreciation_cents bigint,
  acv_cents          bigint,
  note               text,
  problems           jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS xactimate_lines_estimate_idx ON xactimate_lines (estimate_id, sort_order);

-- What A&A's cost is for an Xactimate line, remembered by its description so the next import maps by itself.
-- items: [{kind:'material', productId, factor} | {kind:'labor', description, unit, unitCostCents, factor}].
-- no_cost: A&A has no cost of its own for this line (e.g. a permit the carrier pays for). Admin edits these in Settings.
CREATE TABLE IF NOT EXISTS xactimate_mappings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_key   text NOT NULL UNIQUE,
  description text NOT NULL,
  unit        text,
  items       jsonb NOT NULL DEFAULT '[]',
  no_cost     boolean NOT NULL DEFAULT false,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Which trade an Xactimate section (room) lands on.
CREATE TABLE IF NOT EXISTS xactimate_section_trades (
  match_key  text PRIMARY KEY,
  division   division NOT NULL,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO xactimate_section_trades (match_key, division) VALUES
  ('roof', 'roofing'), ('debris removal', 'roofing'), ('gutters', 'gutters')
ON CONFLICT (match_key) DO NOTHING;

-- A carrier-priced scope: customer lines are the carrier's (kind 'carrier', no cost) and the cost lines are A&A's
-- (material / labor, no price). It is never re-priced by target margin and is changed only by an import.
ALTER TABLE scopes ADD COLUMN IF NOT EXISTS pricing text NOT NULL DEFAULT 'margin';
DO $$ BEGIN
  ALTER TABLE scopes ADD CONSTRAINT scopes_pricing_check CHECK (pricing IN ('margin','carrier'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE scopes ADD COLUMN IF NOT EXISTS xactimate_estimate_id uuid REFERENCES xactimate_estimates(id);
ALTER TABLE scope_items DROP CONSTRAINT IF EXISTS scope_items_kind_check;
ALTER TABLE scope_items ADD CONSTRAINT scope_items_kind_check CHECK (kind IN ('material','labor','misc','carrier'));

-- Supplements recorded from a revised estimate.
ALTER TABLE supplements ADD COLUMN IF NOT EXISTS estimate_id uuid REFERENCES xactimate_estimates(id);
ALTER TABLE supplements ADD COLUMN IF NOT EXISTS diff jsonb;
