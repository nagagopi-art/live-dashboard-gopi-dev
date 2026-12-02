-- Which dashboard server a farm's Neo4j record lives on (populated by workers/cron/sync-farms-all-servers.js).
ALTER TABLE support.farms ADD COLUMN IF NOT EXISTS server_name VARCHAR;
