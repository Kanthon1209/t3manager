-- Keep the original FRP registration (name and id) immutable for existing clients.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS unbound_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS browser_host text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS paused_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS route_epoch bigint NOT NULL DEFAULT 1;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;
UPDATE devices SET address=name, browser_host=name, unbound_at=revoked_at WHERE display_name IS NOT NULL AND address IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS current_address ON devices(address) WHERE unbound_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS current_browser ON devices(browser_host) WHERE unbound_at IS NULL;

-- Never serve two registrations' T3 application data on the same web origin.
CREATE TABLE IF NOT EXISTS workspace_origins (host text PRIMARY KEY);
INSERT INTO workspace_origins SELECT name FROM devices WHERE display_name IS NOT NULL ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS device_events (
    device_id bigint NOT NULL,
    action text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now()
);

-- A v0.11 rollback must never reactivate a paused or moved device at its old
-- hostname. Older versions only recognize revoked_at and insert name alone.
CREATE FUNCTION sync_legacy_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.display_name IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.address IS NULL THEN
            INSERT INTO workspace_origins(host) VALUES (NEW.name);
            NEW.address := NEW.name;
            NEW.browser_host := NEW.name;
            NEW.unbound_at := NEW.revoked_at;
        END IF;
    ELSIF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at AND NEW.revoked_at IS NOT NULL THEN
        NEW.unbound_at := NEW.revoked_at;
    END IF;
    NEW.revoked_at := COALESCE(NEW.unbound_at, NEW.paused_at,
        CASE WHEN NEW.name <> NEW.address OR NEW.name <> NEW.browser_host THEN COALESCE(NEW.revoked_at, now()) END);
    RETURN NEW;
END;
$$;
CREATE TRIGGER legacy_access BEFORE INSERT OR UPDATE ON devices
    FOR EACH ROW EXECUTE FUNCTION sync_legacy_access();
