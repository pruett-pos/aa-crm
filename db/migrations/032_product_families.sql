-- Product families: one product in several colors (Pruett lists one SKU per color). Safe to re-run.
-- Dev databases only; review before running elsewhere.

-- A family ("Malarkey Highlander shingles") groups the color SKUs of one product. Scopes and templates point at the
-- family, so the customer's scope never carries a color; the exact color SKU is picked after the contract is signed.
CREATE TABLE IF NOT EXISTS product_families (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  unit       text NOT NULL CHECK (length(unit) BETWEEN 1 AND 20),
  active     boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS product_families_name_key ON product_families (lower(name));

-- Which family a product (one color SKU) belongs to. The nightly Pruett sync never writes this column, so links survive
-- it, and a new SKU joins no family by itself. Deleting a family just unlinks its products.
ALTER TABLE products ADD COLUMN IF NOT EXISTS family_id uuid REFERENCES product_families(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS products_family_idx ON products (family_id);

-- A scope line or template line can point at a family instead of one product. A family that is used can't be deleted.
ALTER TABLE scope_items ADD COLUMN IF NOT EXISTS family_id uuid REFERENCES product_families(id) ON DELETE RESTRICT;
ALTER TABLE scope_template_lines ADD COLUMN IF NOT EXISTS family_id uuid REFERENCES product_families(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS scope_items_family_idx ON scope_items (family_id);
CREATE INDEX IF NOT EXISTS scope_template_lines_family_idx ON scope_template_lines (family_id);

-- A material line points at exactly one product or one family. NOT VALID: rows already saved are not rechecked.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'scope_items_one_product_or_family') THEN
    ALTER TABLE scope_items ADD CONSTRAINT scope_items_one_product_or_family
      CHECK (kind <> 'material' OR num_nonnulls(product_id, family_id) = 1) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'scope_template_lines_one_product_or_family') THEN
    ALTER TABLE scope_template_lines ADD CONSTRAINT scope_template_lines_one_product_or_family
      CHECK (kind <> 'material' OR num_nonnulls(product_id, family_id) = 1) NOT VALID;
  END IF;
END $$;

-- After signing: the exact color SKU picked for a family line (the material list). Never changes the line's price.
ALTER TABLE scope_items ADD COLUMN IF NOT EXISTS picked_product_id uuid REFERENCES products(id);
ALTER TABLE scope_items ADD COLUMN IF NOT EXISTS picked_by uuid REFERENCES users(id);
ALTER TABLE scope_items ADD COLUMN IF NOT EXISTS picked_at timestamptz;

-- An admin let a trade go ahead (order, issue, confirm) without every color SKU picked, with a reason (also audited).
CREATE TABLE IF NOT EXISTS material_list_overrides (
  job_id     uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  division   division NOT NULL,
  reason     text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  actor_id   uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, division)
);
