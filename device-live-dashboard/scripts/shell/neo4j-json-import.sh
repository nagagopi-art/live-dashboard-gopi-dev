#!/bin/bash

# === CONFIGURATION ===
CONTAINER_NAME="device-live-dashboard-neo4j-1"  # Name of your Neo4j Docker container
BACKUP_DIR="./data/backup/neo4j"                # Directory on host to save backups
RETENTION_DAYS=10                              # How many days to keep old backups
LOG_FILE="/var/log/neo4j-backup.log"           # Log file path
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
  "
CALL apoc.import.json('/backup/neo4j_json_backup_2025-09-12_13-33-29.gzip', 
  {jsonFormat: 'JSON_LINES', compression: 'GZIP'}) 

"

# Clean up old backups (older than RETENTION_DAYS)
echo "Cleaning up backups older than $RETENTION_DAYS days..."
find "$BACKUP_DIR" -name "*.gzip*" -type f -mtime +$RETENTION_DAYS -delete

echo "Backup complete. Files saved in $BACKUP_DIR"
