#!/bin/bash

# === CONFIGURATION ===
CONTAINER_NAME="device-live-dashboard-timescaledb-1"  # Name or ID of your Postgres Docker container
DB_NAME="postgres"                                    # Name of the database to restore to
DB_USER="postgresql"                                  # Database user
DB_PASSWORD=$(grep PG_PASSWORD .env | cut -d '=' -f2)
BACKUP_DIR="./data/backup/timescaledb"                # Directory on host where backups are stored

# === SCRIPT LOGIC ===

# Check if backup file is provided
if [ -z "$1" ]; then
  echo "Error: No backup file specified"
  echo "Usage: $0 <backup_file>"
  echo "Example: $0 backup_postgres_2025-06-19_18-41-45.sql.gz"
  exit 1
fi

BACKUP_FILE="$BACKUP_DIR/$1"
# Check if subscription exists before altering or dropping
SUB_EXISTS=$(docker exec -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
  psql -U "$DB_USER" -d "$DB_NAME" -tAc "SELECT 1 FROM pg_subscription WHERE subname = 'postgres_1';")

if [ "$SUB_EXISTS" = "1" ]; then
  echo "1. Disabling subscription postgres_1..."
  docker exec -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
    psql -U "$DB_USER" -d "$DB_NAME" -c "ALTER SUBSCRIPTION postgres_1 DISABLE;"

  echo "2. Removing slot association for subscription postgres_1..."
  docker exec -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
    psql -U "$DB_USER" -d "$DB_NAME" -c "ALTER SUBSCRIPTION postgres_1 SET (slot_name = NONE);"

  echo "3. Dropping subscription postgres_1..."
  docker exec -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
    psql -U "$DB_USER" -d "$DB_NAME" -c "DROP SUBSCRIPTION postgres_1;"
else
  echo "Subscription postgres_1 does not exist, skipping cleanup."
fi

# Restore logic
if [ "${BACKUP_FILE##*.}" = "gz" ]; then
  echo "Detected gzipped backup file..."

  echo "Restoring with pg_restore and handling errors..."
  gunzip -c "$BACKUP_FILE" | \
    docker exec -i -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
    pg_restore -v -U "$DB_USER" -d "$DB_NAME" \
    --clean --if-exists --disable-triggers --no-owner --no-privileges

  RESTORE_STATUS=$?
  if [ $RESTORE_STATUS -ne 0 ] && [ $RESTORE_STATUS -ne 1 ]; then
    echo "Restore failed with status $RESTORE_STATUS"
    exit $RESTORE_STATUS
  else
    echo "Restore completed with status $RESTORE_STATUS (warnings may have occurred but were ignored)"
    echo "$(date -u) Restore completed successfully"
    exit 0
  fi
else
  echo "Detected non-compressed backup file..."

  echo "Restoring with pg_restore and handling errors..."
  cat "$BACKUP_FILE" | \
    docker exec -i -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
    pg_restore -v -U "$DB_USER" -d "$DB_NAME" \
    --clean --if-exists --disable-triggers --no-owner --no-privileges

  RESTORE_STATUS=$?
  if [ $RESTORE_STATUS -ne 0 ] && [ $RESTORE_STATUS -ne 1 ]; then
    echo "Restore failed with status $RESTORE_STATUS"
    exit $RESTORE_STATUS
  else
    echo "Restore completed with status $RESTORE_STATUS (warnings may have occurred but were ignored)"
    echo "$(date -u) Restore completed successfully"
    exit 0
  fi
fi