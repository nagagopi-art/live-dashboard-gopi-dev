#!/bin/bash
set -e

####################################
# CONFIG
####################################
DATE=$(date +"%Y-%m-%d_%H-%M-%S")
BASE_DIR="/home/developer/device-live-dashboard"
BACKUP_BASE="/home/developer/backups"
BACKUP_DIR="$BACKUP_BASE/$DATE"

TIMESCALE_CONTAINER="device-live-dashboard-timescaledb-1"
TIMESCALE_USER="postgresql"
TIMESCALE_DB="postgres"

NEO4J_CONTAINER="device-live-dashboard-neo4j-1"
NEO4J_IMAGE="neo4j:2025-community-ubi9"

LOG_FILE="$BACKUP_BASE/backup.log"

####################################
# FUNCTIONS
####################################
log() {
  echo "[$(date '+%F %T')] $1" | tee -a "$LOG_FILE"
}

####################################
# START
####################################
mkdir -p "$BACKUP_DIR/timescaledb"
mkdir -p "$BACKUP_DIR/neo4j"

log "🚀 Backup started"

####################################
# 1️⃣ TimescaleDB Backup (ONLINE)
####################################
log "📦 Backing up TimescaleDB..."

docker exec -t $TIMESCALE_CONTAINER \
pg_dump -U $TIMESCALE_USER -F c -b \
-f /var/lib/postgresql/data/timescaledb_$DATE.dump

docker cp \
$TIMESCALE_CONTAINER:/var/lib/postgresql/data/timescaledb_$DATE.dump \
"$BACKUP_DIR/timescaledb/"

log "✅ TimescaleDB backup completed"

####################################
# 2️⃣ Neo4j Backup (OFFLINE – Community)
####################################
log "🛑 Stopping Neo4j container..."
docker stop $NEO4J_CONTAINER

log "📦 Backing up Neo4j database..."

docker run --rm \
-v "$BASE_DIR/data/neo4j/data:/data" \
-v "$BASE_DIR/data/neo4j/backup:/backup" \
$NEO4J_IMAGE \
neo4j-admin database dump neo4j --to-path=/backup

cp "$BASE_DIR/data/neo4j/backup/neo4j.dump" \
"$BACKUP_DIR/neo4j/neo4j_$DATE.dump"

log "▶️ Starting Neo4j container..."
docker start $NEO4J_CONTAINER

log "✅ Neo4j backup completed"

####################################
# DONE
####################################
log "🎉 Backup completed successfully"
echo "Backup stored at: $BACKUP_DIR"
