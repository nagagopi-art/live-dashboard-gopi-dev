-- Trigger to calculate total_weight and total_boxes when packing session is Closed

CREATE OR REPLACE FUNCTION calculate_packing_session_totals()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.status = 'Closed' AND (OLD.status IS NULL OR OLD.status != 'Closed') THEN
        NEW.total_weight := COALESCE((SELECT SUM(weight) FROM processing_plant.packing_readings WHERE session_id = NEW.id), 0);
        NEW.total_boxes := (SELECT COUNT(*) FROM processing_plant.packing_readings WHERE session_id = NEW.id);
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_calculate_packing_session_totals
    BEFORE UPDATE ON processing_plant.packing_sessions
    FOR EACH ROW
    EXECUTE FUNCTION calculate_packing_session_totals();
