-- Migration to add a remarks column to aquabot_proposals
-- Lets staff annotate a lead/proposal submission with follow-up notes

ALTER TABLE dc.aquabot_proposals ADD COLUMN IF NOT EXISTS remarks TEXT;

COMMENT ON COLUMN dc.aquabot_proposals.remarks IS 'Free-text follow-up notes added by staff after the proposal was sent';
