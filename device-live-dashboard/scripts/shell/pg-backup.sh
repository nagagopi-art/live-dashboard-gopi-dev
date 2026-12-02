#!/bin/bash

# === CONFIGURATION ===
CONTAINER_NAME="device-live-dashboard-timescaledb-1"      # Name or ID of your Postgres Docker container
DB_NAME="postgres"                  # Name of the database to back up
DB_USER="postgresql"                      # Database user
DB_PASSWORD=$(grep PG_PASSWORD .env | cut -d '=' -f2)              # Database password
BACKUP_DIR="./data/backup/timescaledb"   # Directory on host to save backups
RETENTION_DAYS=10                        # How many days to keep old backups

# === SCRIPT LOGIC ===

# Create backup directory if it doesn't exist
mkdir -p "$BACKUP_DIR"

# Set timestamp for backup file
TIMESTAMP=$(date +"%Y-%m-%d_%H-%M-%S")
BACKUP_FILE="$BACKUP_DIR/backup_${DB_NAME}_${TIMESTAMP}.sql.gz"

# Clean up old backups
find "$BACKUP_DIR" -type f -name "*.gz" -mtime +$RETENTION_DAYS -delete

echo "$(date -u) Starting backup of $DB_NAME from container $CONTAINER_NAME..."

# Run pg_dump with options to handle TimescaleDB circular dependencies
# --format=custom: Creates a custom-format archive file for reliable restoration
# --clean: Add DROP commands before CREATE commands
# --if-exists: Use IF EXISTS when dropping objects
# --disable-triggers: Disable triggers during data-only restore
# --no-owner: Prevents ownership settings from being dumped
# --no-privileges: Prevents privilege (GRANT/REVOKE) commands from being dumped
docker exec -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
  pg_dump -U "$DB_USER" --format=custom --clean --if-exists --disable-triggers --no-owner --no-privileges "$DB_NAME" | gzip > "$BACKUP_FILE"

if [ $? -eq 0 ]; then
  echo "$(date -u) Backup completed: $BACKUP_FILE"
else
  echo "$(date -u) Backup failed!"
  exit 1
fi
