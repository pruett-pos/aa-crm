-- "Place pin on the roof": the point a person chose on the satellite map for this property, who chose it and when.
-- Lives on the estimate row so it survives "Fetch again". Nothing existing is changed.
ALTER TABLE property_aerial_estimates ADD COLUMN IF NOT EXISTS pin_lat double precision;
ALTER TABLE property_aerial_estimates ADD COLUMN IF NOT EXISTS pin_lng double precision;
ALTER TABLE property_aerial_estimates ADD COLUMN IF NOT EXISTS pinned_by uuid REFERENCES users(id);
ALTER TABLE property_aerial_estimates ADD COLUMN IF NOT EXISTS pinned_at timestamptz;
