-- Retain registration history and approval digests. The dedicated FRP server
-- and ingress must also be retired by the operator, independently of this DB.
WITH retired AS (
    UPDATE devices
    SET unbound_at=COALESCE(revoked_at,now()), revoked_at=COALESCE(revoked_at,now()),
        revision=revision+1
    WHERE display_name IS NULL AND unbound_at IS NULL
    RETURNING id
)
INSERT INTO device_events(device_id,action) SELECT id,'retire_fixed' FROM retired;

-- Reject new fixed registrations, including writes by an old console during rollout.
ALTER TABLE devices ADD CONSTRAINT devices_fixed_retired CHECK (
    display_name IS NOT NULL OR (unbound_at IS NOT NULL AND revoked_at IS NOT NULL)
);
