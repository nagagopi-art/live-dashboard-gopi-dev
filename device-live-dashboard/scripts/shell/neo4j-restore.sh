#!/bin/bash

# === CONFIGURATION ===
CONTAINER_NAME="device-live-dashboard-neo4j-1"
DB_NAME="neo4j"  # Should match the name used in backup
BACKUP_DIR="./data/backup/neo4j"  # Must match backup directory
DATA_DIR="./data/neo4j/data"     # Must match data directory

# Check if backup file is provided
if [ $# -eq 0 ]; then
    echo "Usage: $0 <backup_file.dump>"
    echo "Available backups in $BACKUP_DIR:"
    ls -lt "$BACKUP_DIR"/*.dump 2>/dev/null || echo "No backup files found"
    exit 1
fi

BACKUP_FILE="$1"

# If relative path is provided, prepend backup directory
if [[ "$BACKUP_FILE" != /* ]] && [[ "$BACKUP_FILE" != ./* ]]; then
    BACKUP_FILE="$BACKUP_DIR/$BACKUP_FILE"
fi

# Verify backup file exists
if [ ! -f "$BACKUP_FILE" ]; then
    echo "Error: Backup file not found: $BACKUP_FILE"
    echo "Available backups in $BACKUP_DIR:"
    ls -lt "$BACKUP_DIR"/*.dump 2>/dev/null || echo "No backup files found"
    exit 1
fi

echo "=== Neo4j Restore Process ==="

# Extract just the filename for logging
BACKUP_FILENAME=$(basename "$BACKUP_FILE")

# Stop the running Neo4j container
echo "[1/4] Stopping Neo4j container: $CONTAINER_NAME"
docker stop "$CONTAINER_NAME"

# Run a temporary Neo4j container to perform the load
echo "[2/4] Preparing to restore from: $BACKUP_FILENAME"
echo "[3/4] Running neo4j-admin load..."
# Copy the backup file to the container with the correct name and load it
docker run --rm \
  -v "$DATA_DIR":/data \
  -v "$(dirname "$BACKUP_FILE")":/backups \
  --entrypoint bash \
  neo4j:5.15-community-ubi8 \
  -c "cp /backups/$(basename "$BACKUP_FILE") /tmp/neo4j.dump && \
     neo4j-admin database load --from-path=/tmp --overwrite-destination '$DB_NAME'"

# Check if restore was successful
if [ $? -eq 0 ]; then
    echo "[4/4] Restore completed successfully!"
    
    # Clean up temporary file
    rm -f "/tmp/neo4j.dump"
    
    # Restart the original Neo4j container
    echo "Starting Neo4j container: $CONTAINER_NAME"
    if docker start "$CONTAINER_NAME"; then
        echo "Neo4j container started successfully."
        echo "Restore complete! You can now access your restored database."
    else
        echo "Warning: Failed to start Neo4j container. Please start it manually."
        exit 1
    fi
else
    echo "[4/4] Error: Restore failed!"
    echo "Please check the error messages above for more information."
    
    # Clean up temporary file
    rm -f "/tmp/neo4j.dump"
    
    # Try to restart the container anyway
    echo "Attempting to restart Neo4j container..."
    docker start "$CONTAINER_NAME" || echo "Failed to restart container. Please check manually."
    exit 1
fi
