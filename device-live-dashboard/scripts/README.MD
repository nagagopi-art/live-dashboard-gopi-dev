## Neo4j Backup and Restore

### Backup

```bash
sh scripts/neo4j-backup.sh
```

### Restore

```bash
sh scripts/neo4j-restore.sh <backup_name>
```

## Postgres Backup and Restore

### Backup

```bash
sh scripts/postgres-backup.sh
```

### Restore

```bash
sh scripts/postgres-restore.sh <backup_name>
```

## ELK Backup and Restore

### Backup

```bash
sh scripts/elk-backup.sh
```

### Restore

```bash
sh scripts/elk-restore.sh <snapshot_name>
``` 

### rclone sync
- create a gogole storage service account to access the bucket
- create a service account key and download it
- follow https://rclone.org/googlecloudstorage/ to install rclone and configure 
- To sync minio, config rclone for s3 source ,follow https://rclone.org/s3/ docs
```bash
 rclone sync --interactive <local_backup_dir> <remote_backup_dir>
 rclone sync --interactive <local_backup_dir> <remote_backup_dir>
```
 rclone sync --interactive /home/developer/device-live-dashboard/data/backup backup:nxtview-db-backups/elkserverprimary