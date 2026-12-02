-- =====================================================
-- Database Indexes for Harvest Planning API Optimization
-- =====================================================
-- Run these indexes to improve query performance to milliseconds
-- These indexes support the optimized queries in harvest-planning.js

-- Index for harvest_planning table filtering and sorting
CREATE INDEX IF NOT EXISTS idx_harvest_planning_farm_date_status 
ON processing_plant.harvest_planning(farm_id, harvest_date DESC, status);

-- Index for harvest_planning date range queries
CREATE INDEX IF NOT EXISTS idx_harvest_planning_harvest_date 
ON processing_plant.harvest_planning(harvest_date DESC);

-- Index for harvest_planning status filtering
CREATE INDEX IF NOT EXISTS idx_harvest_planning_status 
ON processing_plant.harvest_planning(status);

-- Index for trips aggregation (critical for the CTE optimization)
CREATE INDEX IF NOT EXISTS idx_trips_harvest_planning_id 
ON processing_plant.trips(harvest_planning_id);

-- Composite index for trips with trip_end_time (for duration calculations)
CREATE INDEX IF NOT EXISTS idx_trips_harvest_planning_end_time 
ON processing_plant.trips(harvest_planning_id, trip_end_time DESC) 
WHERE trip_end_time IS NOT NULL;

-- Index for soft_pieces_percentage aggregation
CREATE INDEX IF NOT EXISTS idx_trips_harvest_planning_defect 
ON processing_plant.trips(harvest_planning_id, soft_pieces_percentage) 
WHERE soft_pieces_percentage IS NOT NULL;

-- Index for count distribution joins
CREATE INDEX IF NOT EXISTS idx_harvest_planning_count_dist 
ON processing_plant.harvest_planning_count_distribution(harvest_planning_id);

-- Index for grades lookup
CREATE INDEX IF NOT EXISTS idx_grades_id 
ON processing_plant.grades(id);

-- Index for lot_id lookups (used in activeHarvest status)
CREATE INDEX IF NOT EXISTS idx_harvest_planning_lot_id 
ON processing_plant.harvest_planning(lot_id);

-- Index for pond_name lookups
CREATE INDEX IF NOT EXISTS idx_harvest_planning_pond_name 
ON processing_plant.harvest_planning(pond_name);

-- =====================================================
-- Performance Analysis Query
-- =====================================================
-- Run this to check if indexes are being used:
-- EXPLAIN ANALYZE 
-- SELECT * FROM processing_plant.harvest_planning 
-- WHERE farm_id = 1 AND harvest_date >= '2024-01-01' 
-- ORDER BY harvest_date DESC;
