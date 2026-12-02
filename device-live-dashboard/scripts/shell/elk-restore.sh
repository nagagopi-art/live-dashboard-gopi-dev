#!/bin/sh

CONTAINER_NAME="docker-elk-elasticsearch-1"
BACKUP_DIR="./data/backup/elasticsearch"
REPOSITORY_NAME="backup_repository"
ES_USERNAME="elastic"
ES_PASSWORD="admins3scrEt"

if [ -z "$1" ]; then
  echo "Usage: $0 <backup_file.tar.gz>"
  exit 1
fi

BACKUP_FILE="$BACKUP_DIR/$1"
if [ ! -f "$BACKUP_FILE" ]; then
  echo "Backup file not found: $BACKUP_FILE"
  exit 1
fi

# Extract backup
TEMP_DIR="/tmp/elk_restore_$$"
mkdir -p "$TEMP_DIR"
tar -xzf "$BACKUP_FILE" -C "$TEMP_DIR"



# Clean the repository directory
docker exec "$CONTAINER_NAME" rm -rf /usr/share/elasticsearch/backups/*

# Extract backup


# Copy to container (make sure files are at the correct level)
docker cp "$TEMP_DIR/backups/." "${CONTAINER_NAME}:/usr/share/elasticsearch/backups/"




rm -rf "$TEMP_DIR"


# Register repository (if not already)
docker exec "$CONTAINER_NAME" curl -u "$ES_USERNAME:$ES_PASSWORD" -s -X PUT "localhost:9200/_snapshot/$REPOSITORY_NAME" \
  -H "Content-Type: application/json" \
  -d "{\"type\": \"fs\", \"settings\": {\"location\": \"/usr/share/elasticsearch/backups\", \"compress\": true}}"

# List available snapshots
SNAPSHOT_LIST=$(docker exec "$CONTAINER_NAME" curl -s -u "$ES_USERNAME:$ES_PASSWORD" "localhost:9200/_snapshot/$REPOSITORY_NAME/_all" | grep '\"snapshot\"' | sed 's/.*\"snapshot\":\"\([^\"]*\)\".*/\1/')
echo "Available snapshots:"
echo "$SNAPSHOT_LIST"

echo "Enter the snapshot name to restore:"
read SNAPSHOT_NAME

# Restore snapshot
docker exec "$CONTAINER_NAME" curl -u "$ES_USERNAME:$ES_PASSWORD" -s -X POST "localhost:9200/_snapshot/$REPOSITORY_NAME/$SNAPSHOT_NAME/_restore?wait_for_completion=true" \
  -H "Content-Type: application/json" \
  -d '{"indices":"*","ignore_unavailable":true,"include_global_state":true,"include_aliases":true}'

echo "Restore requested. Check Elasticsearch logs for details."