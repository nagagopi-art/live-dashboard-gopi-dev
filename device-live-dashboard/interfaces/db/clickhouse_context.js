import { createClient } from '@clickhouse/client';

let _client = null;

export const clickhouseClient = new Proxy({}, {
    get(_, prop) {
        if (!_client) {
            _client = createClient({
                url: `http://${process.env.CH_HOST}:${process.env.CH_PORT}`,
                username: process.env.CH_USER,
                password: process.env.CH_PASS,
                database: process.env.CH_DATABASE,
            });
        }
        const value = _client[prop];
        return typeof value === 'function' ? value.bind(_client) : value;
    }
});
