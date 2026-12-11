-- Combined template packages: one pick fills several trades, each from an existing per-trade template. Safe to re-run.
-- Dev databases only; review before running elsewhere.

-- A package holds no lines, quantities or prices: it only points at scope templates (at most one per trade).
-- owner_id NULL = a company package (admins edit it); otherwise a personal package only its owner (and admins) see.
CREATE TABLE IF NOT EXISTS template_packages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  notes       text,
  owner_id    uuid REFERENCES users(id),
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  promoted_by uuid REFERENCES users(id),
  promoted_at timestamptz
);
CREATE INDEX IF NOT EXISTS template_packages_owner_idx ON template_packages (owner_id);

-- The templates in a package. division is the template's trade (kept here so one-per-trade is enforced by the database).
-- A template used by a package cannot be deleted (RESTRICT); the app refuses first with a message naming the packages.
CREATE TABLE IF NOT EXISTS template_package_items (
  package_id  uuid NOT NULL REFERENCES template_packages(id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES scope_templates(id) ON DELETE RESTRICT,
  division    division NOT NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (package_id, template_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS template_package_items_one_per_trade ON template_package_items (package_id, division);
CREATE INDEX IF NOT EXISTS template_package_items_template_idx ON template_package_items (template_id);
