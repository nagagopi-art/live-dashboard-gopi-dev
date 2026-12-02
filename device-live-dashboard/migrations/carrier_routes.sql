-- Carrier route templates: a named, reusable navigation route (ordered list of
-- {lat, lng} waypoints) for the Carrier boat/robot, scoped to a farm + pond.
-- Plain table (not a hypertable) -- this is config, not time-series telemetry.

CREATE TABLE IF NOT EXISTS iot.carrier_routes (
    id         SERIAL      PRIMARY KEY,
    farm_id    VARCHAR     NOT NULL,
    pond_id    VARCHAR     NOT NULL,
    name       VARCHAR     NOT NULL,
    route      JSONB       NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ
);

-- One route per farm+pond -- name is just a label, not part of identity.
CREATE UNIQUE INDEX IF NOT EXISTS uq_carrier_routes_farm_pond
    ON iot.carrier_routes (farm_id, pond_id);


INSERT INTO iot.carrier_routes (farm_id, pond_id, name, route)
VALUES (
    '4c130818-d3d2-424f-a4cb-b7ae59508cc1',
    '5a80335e-55f6-4d00-8bc1-5c717e27481c',
    'default',
    '[
        {"lat": "16.618777", "lng": "80.929258"},
        {"lat": "16.618788", "lng": "80.929240"},
        {"lat": "16.618827", "lng": "80.929163"}
    ]'::jsonb
)
ON CONFLICT (farm_id, pond_id) DO UPDATE SET
    name       = EXCLUDED.name,
    route      = EXCLUDED.route,
    updated_at = CURRENT_TIMESTAMP
RETURNING id, farm_id AS "farmId", pond_id AS "pondId", name, route, created_at AS "createdAt", updated_at AS "updatedAt";
