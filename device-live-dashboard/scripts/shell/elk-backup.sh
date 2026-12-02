#!/bin/bash

# === CONFIGURATION ===
CONTAINER_NAME="docker-elk-elasticsearch-1"                    # Name of your Elasticsearch container
BACKUP_DIR="./data/backup/elasticsearch"       # Directory on host to save backups
SNAPSHOT_NAME="snapshot_$(date +%Y%m%d%H%M%S)" # Snapshot name with timestamp
REPOSITORY_NAME="backup_repository"            # Repository name for snapshots
RETENTION_DAYS=10                              # How many days to keep old backups
ES_USERNAME="elastic"                         # Elasticsearch username
ES_PASSWORD=$(grep ELK_PASS .env | cut -d '=' -f2)                    # Elasticsearch password

# === FUNCTIONS ===
log() {
    echo "$(date '+%Y-%m-%d %H:%M:%S') - $1"
}

error_exit() {
    log "ERROR: $1"
    exit 1
}

# === SCRIPT LOGIC ===

# Create backup directory if it doesn't exist
mkdir -p "$BACKUP_DIR"

log "=== Starting Elasticsearch Backup ==="
log "Container: $CONTAINER_NAME"
log "Backup directory: $BACKUP_DIR"

# Debug output for repository check
# echo "$ES_USERNAME:$ES_PASSWORD -X GET localhost:9200/_snapshot/$REPOSITORY_NAME?pretty"

# Register the repository if it doesn't exist
log "Checking repository $REPOSITORY_NAME..."
if ! docker exec "$CONTAINER_NAME" curl -s -u "$ES_USERNAME:$ES_PASSWORD" -X GET "localhost:9200/_snapshot/$REPOSITORY_NAME?pretty" | grep -q '"valid"\s*:\s*true'; then
    log "Creating repository $REPOSITORY_NAME..."
    REPO_JSON='{
        "type": "fs",
        "settings": {
            "location": "/usr/share/elasticsearch/backups",
            "compress": true
        }
    }'
    
    if ! docker exec -i "$CONTAINER_NAME" bash -c "curl -s -u \"$ES_USERNAME:$ES_PASSWORD\" -X PUT \"localhost:9200/_snapshot/$REPOSITORY_NAME?pretty\" \
        -H \"Content-Type: application/json\" \
        -d '$REPO_JSON'" | grep -q '"acknowledged"\s*:\s*true'; then
        error_exit "Failed to create repository $REPOSITORY_NAME. Check your Elasticsearch credentials and connection."
    fi
fi

# Create snapshot
log "Creating snapshot $SNAPSHOT_NAME..."
SNAPSHOT_JSON='{
    "indices": "iot-*",
    "ignore_unavailable": true,
    "include_global_state": true
}'

if ! docker exec -i "$CONTAINER_NAME" bash -c "curl -s -u \"$ES_USERNAME:$ES_PASSWORD\" -X PUT \"localhost:9200/_snapshot/$REPOSITORY_NAME/$SNAPSHOT_NAME?wait_for_completion=true&pretty\" \
    -H \"Content-Type: application/json\" \
    -d '$SNAPSHOT_JSON'" | grep -q '"state"\s*:\s*"SUCCESS"'; then
    error_exit "Failed to create snapshot $SNAPSHOT_NAME. Check your Elasticsearch logs for more details."
fi

# Create a timestamped backup of the snapshot files
TIMESTAMP=$(date +%Y-%m-%d_%H-%M-%S)
BACKUP_FILE="${BACKUP_DIR}/backup_${TIMESTAMP}.tar.gz"

log "Creating backup archive: $BACKUP_FILE"

# Copy the snapshot files from the container to a local archive
if ! docker cp "${CONTAINER_NAME}:/usr/share/elasticsearch/backups" - | gzip > "$BACKUP_FILE"; then
    error_exit "Failed to create backup archive"
fi

# Clean up old backups
log "Cleaning up backups older than $RETENTION_DAYS days..."
find "$BACKUP_DIR" -name "backup_*.tar.gz" -type f -mtime +$RETENTION_DAYS -delete

log "Backup completed successfully: $BACKUP_FILE"
log "Current backups:"
ls -lh "$BACKUP_DIR"/backup_*.tar.gz 2>/dev/null || echo "No backup files found"