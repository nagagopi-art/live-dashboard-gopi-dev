#!/bin/sh

LOCAL_BACKUP_DIR="./data/backup"   # Now backs up the entire backup folder
S3_REMOTE="mys3:your-bucket-name/your-backup-prefix"  # You may want a generic prefix, e.g., s3://mybucket/all-backups
LOG_FILE="./rclone-sync.log"
RETENTION_DAYS=10

log() {
    echo "$(date '+%Y-%m-%d %H:%M:%S') - $1" | tee -a "$LOG_FILE"
}

log "=== Starting rclone Sync ==="
log "Syncing $LOCAL_BACKUP_DIR to $S3_REMOTE"

# Sync local to S3 (new/changed files only)
rclone sync "$LOCAL_BACKUP_DIR" "$S3_REMOTE" --copy-links --log-file="$LOG_FILE" --log-level INFO

SYNC_STATUS=$?
if [ $SYNC_STATUS -ne 0 ]; then
    log "ERROR: rclone sync failed with status $SYNC_STATUS"
    exit $SYNC_STATUS
else
    log "rclone sync completed successfully"
    log "Deleting local backup files older than $RETENTION_DAYS days in $LOCAL_BACKUP_DIR"
    find "$LOCAL_BACKUP_DIR" -type f -mtime +$RETENTION_DAYS -exec rm -f {} \;
    log "Old local backups deleted"
fi