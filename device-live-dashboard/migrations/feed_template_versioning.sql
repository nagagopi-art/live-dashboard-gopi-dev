-- Feed template versioning
-- Adds parent_template_id and version_number to feed_templates so that
-- per-day hydrophone control overrides create new versioned copies of the
-- original template instead of mutating it.
--
-- Rules:
--   - Original templates: parent_template_id IS NULL, version_number = 1
--   - Versioned copies:   parent_template_id = <original id>, version_number = 2, 3, ...
--   - routine_template_daily.feed_template_id points to the versioned template for that day

ALTER TABLE live_feed.feed_templates
    ADD COLUMN parent_template_id INT REFERENCES live_feed.feed_templates(id) ON DELETE SET NULL,
    ADD COLUMN version_number INT NOT NULL DEFAULT 1;

-- Fast lookup of all versions belonging to a parent template
CREATE INDEX idx_ft_parent_template_id
    ON live_feed.feed_templates (parent_template_id);

-- Fast lookup of latest version for a given parent
CREATE INDEX idx_ft_parent_version
    ON live_feed.feed_templates (parent_template_id, version_number);

-- Allow deleting versioned feed_templates without blocking on routine_template_daily references
ALTER TABLE live_feed.routine_template_daily
    DROP CONSTRAINT fk_rtd_feed_template;

ALTER TABLE live_feed.routine_template_daily
    ADD CONSTRAINT fk_rtd_feed_template
    FOREIGN KEY (feed_template_id) REFERENCES live_feed.feed_templates(id) ON DELETE SET NULL;
