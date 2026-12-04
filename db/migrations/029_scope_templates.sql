-- Saved proposal templates (company and personal) replace the roofing assembly settings. Safe to re-run.
-- Dev databases only; review before running elsewhere.

-- A template: a name, a trade, optional Good/Better/Best tiers, notes, and lines.
-- owner_id NULL = a company template (admins edit it); otherwise a personal template only its owner sees.
CREATE TABLE IF NOT EXISTS scope_templates (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  division         division NOT NULL,
  owner_id         uuid REFERENCES users(id),
  tiered           boolean NOT NULL DEFAULT false,
  notes            text,
  -- The company roofing template the aerial ballpark prices from (at most one).
  ballpark_default boolean NOT NULL DEFAULT false,
  -- Where it came from: 'roofing_assemblies' (migrated below), 'scope' (saved from a job's scope) or NULL (made by hand).
  source           text,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  promoted_by      uuid REFERENCES users(id),
  promoted_at      timestamptz,
  CHECK (NOT ballpark_default OR (owner_id IS NULL AND division = 'roofing'))
);
CREATE UNIQUE INDEX IF NOT EXISTS scope_templates_one_ballpark ON scope_templates (ballpark_default) WHERE ballpark_default;
CREATE INDEX IF NOT EXISTS scope_templates_owner_idx ON scope_templates (owner_id);

-- One line of a template. How its quantity is worked out (qty_mode):
--   measure: a measurement (measure_key) times or divided by a factor, plus waste, rounded (whole selling units, or 2 decimals)
--   fixed:   fixed_qty
--   site:    entered on site (no default)
CREATE TABLE IF NOT EXISTS scope_template_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id     uuid NOT NULL REFERENCES scope_templates(id) ON DELETE CASCADE,
  tier            text CHECK (tier IS NULL OR tier IN ('good','better','best')),   -- NULL = every tier
  sort_order      integer NOT NULL DEFAULT 0,
  enabled         boolean NOT NULL DEFAULT true,
  kind            text NOT NULL CHECK (kind IN ('material','labor','misc')),
  product_id      uuid REFERENCES products(id),
  description     text,
  unit            text,
  unit_cost_cents bigint CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  qty_mode        text NOT NULL CHECK (qty_mode IN ('measure','fixed','site')),
  measure_key     text,
  factor          numeric(12,4) CHECK (factor IS NULL OR factor > 0),
  factor_op       text NOT NULL DEFAULT 'per' CHECK (factor_op IN ('per','covers')),
  waste_bps       integer NOT NULL DEFAULT 0 CHECK (waste_bps BETWEEN 0 AND 5000),
  rounding        text NOT NULL DEFAULT 'up' CHECK (rounding IN ('up','two_decimals')),
  fixed_qty       numeric(12,2) CHECK (fixed_qty IS NULL OR fixed_qty > 0),
  CHECK (qty_mode <> 'measure' OR (measure_key IS NOT NULL AND factor IS NOT NULL)),
  CHECK (qty_mode <> 'fixed' OR fixed_qty IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS scope_template_lines_template_idx ON scope_template_lines (template_id, sort_order);
CREATE INDEX IF NOT EXISTS scope_template_lines_product_idx ON scope_template_lines (product_id);

-- A scope line filled from a template remembers its formula, so it can be refreshed when the measurements change.
-- qty_manual: the estimator typed over the worked-out quantity; a refresh keeps it.
ALTER TABLE scope_items ADD COLUMN IF NOT EXISTS auto_spec jsonb;
ALTER TABLE scope_items ADD COLUMN IF NOT EXISTS qty_manual boolean NOT NULL DEFAULT false;

-- Copy the roofing assembly settings into one company "Roofing" template, so nothing is lost. Same formulas and coverages
-- (a blank coverage takes the old default), 10% waste on shingles, underlayment and nails (the old default), labor squares
-- to 2 decimals and labor feet rounded up. Disabled rows stay disabled. roofing_assembly_lines itself is left untouched
-- as a backup. Runs once: only when there are assembly rows and no migrated template yet.
WITH t AS (
  INSERT INTO scope_templates (name, division, owner_id, tiered, notes, ballpark_default, source)
  SELECT 'Roofing', 'roofing', NULL, true, 'Copied from the roofing assembly settings.',
         NOT EXISTS (SELECT 1 FROM scope_templates WHERE ballpark_default), 'roofing_assemblies'
  WHERE EXISTS (SELECT 1 FROM roofing_assembly_lines)
    AND NOT EXISTS (SELECT 1 FROM scope_templates WHERE source = 'roofing_assemblies')
  RETURNING id
)
INSERT INTO scope_template_lines
  (template_id, tier, sort_order, enabled, kind, product_id, description, unit, unit_cost_cents, qty_mode, measure_key, factor, factor_op, waste_bps, rounding)
SELECT t.id, a.tier,
       (row_number() OVER (PARTITION BY a.tier ORDER BY a.sort_order, a.role))::int * 10,
       a.enabled, a.kind,
       CASE WHEN a.kind = 'material' THEN a.product_id END,
       CASE a.role
         WHEN 'tear_off' THEN COALESCE(NULLIF(trim(a.description), ''), 'Tear off existing roof')
         WHEN 'install_shingles' THEN COALESCE(NULLIF(trim(a.description), ''), 'Install shingles')
         WHEN 'ridge_cap_labor' THEN COALESCE(NULLIF(trim(a.description), ''), 'Install ridge and hip cap')
         WHEN 'valley_labor' THEN COALESCE(NULLIF(trim(a.description), ''), 'Install valleys')
         WHEN 'steep_labor' THEN COALESCE(NULLIF(trim(a.description), ''), 'Steep roof labor')
       END,
       CASE a.role
         WHEN 'tear_off' THEN COALESCE(NULLIF(lower(trim(a.unit)), ''), 'sq')
         WHEN 'install_shingles' THEN COALESCE(NULLIF(lower(trim(a.unit)), ''), 'sq')
         WHEN 'steep_labor' THEN COALESCE(NULLIF(lower(trim(a.unit)), ''), 'sq')
         WHEN 'ridge_cap_labor' THEN COALESCE(NULLIF(lower(trim(a.unit)), ''), 'lf')
         WHEN 'valley_labor' THEN COALESCE(NULLIF(lower(trim(a.unit)), ''), 'lf')
       END,
       CASE WHEN a.kind = 'labor' THEN a.unit_cost_cents END,
       'measure',
       CASE a.role
         WHEN 'shingles' THEN 'roof_squares'      WHEN 'underlayment' THEN 'roof_squares'   WHEN 'nails' THEN 'roof_squares'
         WHEN 'starter' THEN 'eaves_rakes_ft'     WHEN 'drip_edge' THEN 'eaves_rakes_ft'
         WHEN 'ridge_cap' THEN 'ridge_hip_ft'     WHEN 'ice_water' THEN 'ice_water_sqft'
         WHEN 'tear_off' THEN 'roof_squares'      WHEN 'install_shingles' THEN 'roof_squares'
         WHEN 'ridge_cap_labor' THEN 'ridge_hip_ft' WHEN 'valley_labor' THEN 'valleys_ft' WHEN 'steep_labor' THEN 'steep_squares'
       END,
       CASE a.role
         WHEN 'shingles' THEN COALESCE(a.coverage, 1)     WHEN 'starter' THEN COALESCE(a.coverage, 105)
         WHEN 'ridge_cap' THEN COALESCE(a.coverage, 33)   WHEN 'underlayment' THEN COALESCE(a.coverage, 10)
         WHEN 'ice_water' THEN COALESCE(a.coverage, 200)  WHEN 'drip_edge' THEN COALESCE(a.coverage, 10)
         WHEN 'nails' THEN COALESCE(a.coverage, 1.5)
         ELSE 1
       END,
       CASE WHEN a.kind = 'material' THEN 'covers' ELSE 'per' END,
       CASE WHEN a.role IN ('shingles','underlayment','nails') THEN 1000 ELSE 0 END,
       CASE WHEN a.role IN ('tear_off','install_shingles','steep_labor') THEN 'two_decimals' ELSE 'up' END
FROM roofing_assembly_lines a CROSS JOIN t
WHERE a.role IN ('shingles','starter','ridge_cap','underlayment','ice_water','drip_edge','nails',
                 'tear_off','install_shingles','ridge_cap_labor','valley_labor','steep_labor')
  AND a.kind = CASE WHEN a.role IN ('tear_off','install_shingles','ridge_cap_labor','valley_labor','steep_labor') THEN 'labor' ELSE 'material' END;
