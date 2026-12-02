#!/bin/bash

# === CONFIGURATION ===
CONTAINER_NAME="device-live-dashboard-neo4j-1"  # Name of your Neo4j Docker container
BACKUP_DIR="./data/neo4j/backup"                # Directory on host to save backups
RETENTION_DAYS=10                              # How many days to keep old backups
# Load environment variables from .env file if it exists
if [ -f ".env" ]; then
    set -a
    source ".env"
    set +a
fi

NEO4J_PASSWORD=${NEO_HOST_PASSWORD:-neo4j}  # Change this to your actual password or set it in .env
# Create backup directory if it doesn't exist
mkdir -p "$BACKUP_DIR"

# Run the JSON export using cypher-shell
echo "Starting Neo4j JSON backup..."
docker exec -i "$CONTAINER_NAME" cypher-shell -u neo4j -p "$NEO4J_PASSWORD" \
  "WITH apoc.date.format(timestamp(), 'ms', 'yyyy-MM-dd_HH-mm-ss') AS ts
CALL apoc.export.json.all('/backup/neo4j_json_backup_' + ts + '.gzip', 
  {jsonFormat: 'JSON_LINES', compression: 'GZIP', writeNodeProperties: true, writeRelationshipProperties: true}) 
YIELD file, nodes, relationships, properties, time
RETURN file, nodes, relationships, properties, time"

# Clean up old backups (older than RETENTION_DAYS)
echo "Cleaning up backups older than $RETENTION_DAYS days..."
find "$BACKUP_DIR" -name "*.gzip*" -type f -mtime +$RETENTION_DAYS -delete

echo "Backup complete. Files saved in $BACKUP_DIR"
