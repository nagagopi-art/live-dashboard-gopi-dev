CREATE TABLE IF NOT EXISTS bo.pond_water_color_observations (
    id BIGSERIAL PRIMARY KEY,
    farm_id VARCHAR(100) NOT NULL,
    pond_id VARCHAR(100) NOT NULL,
    pond_water_color_id BIGINT NOT NULL REFERENCES bo.pond_water_color(id),
    image_url VARCHAR(2048),
    comment VARCHAR(1000) DEFAULT '',
    observed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_pwc_obs_farm_id ON bo.pond_water_color_observations(farm_id);
CREATE INDEX IF NOT EXISTS idx_pwc_obs_pond_id ON bo.pond_water_color_observations(pond_id);
CREATE INDEX IF NOT EXISTS idx_pwc_obs_observed_at ON bo.pond_water_color_observations(observed_at DESC);
