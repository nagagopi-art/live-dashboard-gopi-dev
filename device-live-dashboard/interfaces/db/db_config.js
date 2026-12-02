// 34.93.69.40
export const config = {
    user: process.env.PG_USER,
    password: process.env.PG_PASSWORD,
    host: process.env.PG_HOST||'localhost',
    port: process.env.PG_PORT|| 5432,
    database: process.env.PG_DATABASE,
    ssl: false,
    max: 25,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
};

export const hydrophoneConfig = {
    user: process.env.PG_USER,
    password: process.env.HYDROPHONE_PG_PASSWORD || process.env.PG_PASSWORD,
    host: process.env.HYDROPHONE_PG_HOST ||'localhost',
    port: process.env.PG_PORT|| 5432,
    database: process.env.PG_DATABASE,
    ssl: false
};
