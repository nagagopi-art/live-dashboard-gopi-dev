#!/bin/bash

# === CONFIGURATION ===
CONTAINER_NAME="device-live-dashboard-neo4j-1"  # Name of your Neo4j Docker container
BACKUP_DIR="./data/backup/neo4j"                # Directory on host to save backups
RETENTION_DAYS=10                              # How many days to keep old backups
LOG_FILE="/var/log/neo4j-backup.log"           # Log file path

# Variables
DB_NAME="neo4j"  # Change if your database name is different
DATA_DIR="./data/neo4j/data"     # Update to your data directory

# Stop the running Neo4j container
echo "Stopping Neo4j container: $CONTAINER_NAME"
docker stop "$CONTAINER_NAME"

# Run a temporary Neo4j container to perform the dump
echo "Running neo4j-admin dump..."
docker run --rm \
  -v "$DATA_DIR":/data \
  -v "$BACKUP_DIR":/backups \
  neo4j:5.15-community-ubi8 \
  neo4j-admin database dump --to-path=/backups --overwrite-destination "$DB_NAME"

# Rename the dump file to include a timestamp
TIMESTAMP=$(date +%Y-%m-%d_%H-%M-%S)
mv "$BACKUP_DIR/${DB_NAME}.dump" "$BACKUP_DIR/${DB_NAME}_${TIMESTAMP}.dump"
# Restart the original Neo4j container
echo "Restarting Neo4j container: $CONTAINER_NAME"
docker start "$CONTAINER_NAME"

echo "Backup complete: $BACKUP_DIR/${DB_NAME}_${TIMESTAMP}.dump"
