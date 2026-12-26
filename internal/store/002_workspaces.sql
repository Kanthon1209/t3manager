-- Additive extension of the v1 device registry. Older consoles read the
-- original columns and refuse higher core schema_versions.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS display_name text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS approval_digest bytea;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS registered_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS devices_approval ON devices(approval_digest);
