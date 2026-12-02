// Stats source registry.
//
// The local pool/driver come from the existing context. Remote sources are
// HTTP endpoints (full URLs) to other dashboard servers, listed in
// REMOTE_STATS_SERVERS as a comma-separated list:
//
//   REMOTE_STATS_SERVERS=http://35.207.236.41:3000,http://34.14.172.240:3000
//
// At request time, the local server computes its own slice from local PG /
// Neo4j and HTTP-calls each remote URL for theirs, then merges the JSON.

import 'dotenv/config';
import { config as localPgConfig } from './db_config.js';
import { pool as localPool } from './db_context.js';
import { driver as localDriver } from './neo4j_context.js';

const normalizeUrl = (s) => {
    const t = String(s || '').trim().replace(/\/+$/, '');
    if (!t) return null;
    // Allow bare IP/host[:port] — default to http://
    return /^https?:\/\//i.test(t) ? t : `http://${t}`;
};

export const remoteStatsUrls = (process.env.REMOTE_STATS_SERVERS || '')
    .split(',')
    .map(normalizeUrl)
    .filter(Boolean);

export const localStatsSource = {
    label: 'local',
    host:  localPgConfig.host,
};

// Local-only DB handles (used by the in-process compute path).
export const localStatsPool   = localPool;
export const localStatsDriver = localDriver;

// Farms to drop from this server's contribution to the merged report.
// See api/cron-source.js for the rationale.
export const excludedFarmNames = new Set(
    (process.env.EXCLUDE_FARM_NAMES || '')
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean),
);
export const isExcludedFarm = (name) =>
    typeof name === 'string' && excludedFarmNames.has(name.trim().toLowerCase());
