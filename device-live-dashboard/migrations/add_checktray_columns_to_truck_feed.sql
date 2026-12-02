-- Add checktray/mortality tracking columns to bo.truck_feed
-- checktray_count   : raw checktray shrimp count sent from device
-- shrimp_weight     : shrimp weight (g) sent from device; defaults to 0 when not provided
-- abw               : average body weight (g) pulled from the pond's active (else latest) crop's latest netting node in Neo4j
-- dead_piece_count  : computed as shrimp_weight / abw (0 when abw is 0)

ALTER TABLE bo.truck_feed
    ADD COLUMN IF NOT EXISTS checktray_count  numeric DEFAULT 0,
    ADD COLUMN IF NOT EXISTS shrimp_weight    numeric DEFAULT 0,
    ADD COLUMN IF NOT EXISTS abw              numeric DEFAULT 0,
    ADD COLUMN IF NOT EXISTS dead_piece_count numeric DEFAULT 0;
