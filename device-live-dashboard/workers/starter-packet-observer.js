import 'dotenv/config';
import { AckPolicy, connect, JSONCodec } from 'nats';
import { ensureConsumer } from '../interfaces/nats/nats_context.js';

// READ-ONLY packet observer for the STARTER stream. Debug/diagnostic tool --
// prints raw starter packets and writes nothing to any database.
//
// Safe to run against production NATS:
//   * Its own durable name, so it is an independent cursor and never competes
//     with sync-starter-pg (the DB writer) or sync-starter-elk for messages.
//     JetStream load-balances only WITHIN a durable, not across durables.
//   * ack_policy: none -- cannot affect redelivery or ack state anywhere.
//   * deliver_policy: new -- starts at the current head, so it never replays
//     history and never touches the backlog the real workers are working on.
//
// Usage:
//   node workers/starter-packet-observer.js                     # all packets
//   node workers/starter-packet-observer.js --device 0C:8B:...  # one starter
//   node workers/starter-packet-observer.js --pond <pondId>     # packets touching a pond
//   node workers/starter-packet-observer.js --raw               # formatted + full JSON
//   node workers/starter-packet-observer.js --only-raw          # ONLY the raw packet JSON
//   node workers/starter-packet-observer.js --out packets.log   # also append to a file
const args = process.argv.slice(2);
const argVal = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
};
const filterDevice = argVal('--device');
const filterPond = argVal('--pond');
const showRaw = args.includes('--raw');
// --only-raw: print the decoded packet EXACTLY as it arrives on NATS and nothing
// else -- no formatting, no derived fields, no is_on. Use this to see the packet
// itself rather than the observer's view of it.
const onlyRaw = args.includes('--only-raw');
const outFile = argVal('--out');

const appendOut = outFile
    ? (await import('node:fs')).createWriteStream(outFile, { flags: 'a' })
    : null;

const say = (line) => {
    console.log(line);
    if (appendOut) appendOut.write(line + '\n');
};

const nc = await connect({
    servers: process.env.NATS_HOST || 'localhost',
    reconnect: true,
    maxReconnectAttempts: -1,
    reconnectTimeWait: 2000,
});
const js = nc.jetstream();
const jsm = await nc.jetstreamManager();
const jc = new JSONCodec();

// Unique per machine so two people observing at once don't share a cursor.
const durable = `debug-observe-starter-${(process.env.OBSERVER_ID || 'local').replace(/[^A-Za-z0-9_-]/g, '')}`;

await ensureConsumer(jsm, 'STARTER', {
    name: durable,
    durable_name: durable,
    ack_policy: AckPolicy.None,
    deliver_policy: 'new',
});
const observer = await js.consumers.get('STARTER', durable);

if (!onlyRaw) {
    say(`[OBSERVER] consumer=${durable} ack=none deliver=new`);
    say(`[OBSERVER] filters: device=${filterDevice || 'ALL'} pond=${filterPond || 'ALL'} raw=${showRaw}`);
    say('[OBSERVER] read-only -- no DB writes, no interference with sync-starter-pg');
    say('[OBSERVER] waiting for packets (Ctrl+C to stop)...\n');
}

let seen = 0;
let shown = 0;

// Mirrors the decode in workers/starter.js so what you see is what that worker sees.
const describe = (p) => {
    const lines = [];
    const ts = p.epoch ? new Date(p.epoch * 1000).toISOString() : 'no-epoch';
    lines.push(`--- packet #${++shown} @ ${new Date().toISOString()}`);
    lines.push(`    deviceId  : ${p.deviceId}`);
    lines.push(`    epoch     : ${p.epoch}  (${ts})`);
    lines.push(`    frameType : ${p.frameType ?? '-'}    vtgFault: ${p.vtgFault ?? 0}    voltage: ${p.voltage ?? 0}    rssi: ${p.rssi ?? '-'}`);
    lines.push(`    farmId    : ${p.farmId || '-'}    noDIO: ${p.noDIO === true}`);

    // Per-port table: the 8 parallel arrays the worker walks index by index.
    const n = 8;
    lines.push('    port | aeratorLocationId        | pondId                   | on | curFault | current | mode');
    for (let i = 0; i < n; i++) {
        const al = (p.aeratorLocationIds || [])[i] || '';
        const pond = (p.pondIds || [])[i] || '';
        if (!al && !pond) continue;   // unwired port
        const on = (p.onOffStates || [])[i] ?? 0;
        const cf = (p.currentFaults || [])[i] ?? 0;
        const cur = (p.currents || [])[i] ?? 0;
        const mode = (p.modes || [])[i];
        // is_on is OUR rule (see interfaces/db/live_aeration/stats.js): switch closed
        // AND no voltage/current fault. Shown so the raw packet can be compared
        // against what the dashboard will count as "running".
        const isOn = on === 1 && !(Number(p.vtgFault || 0) > 0 || Number(cf || 0) > 0);
        lines.push(`    P${i + 1}   | ${String(al).padEnd(24)} | ${String(pond).padEnd(24)} | ${on}  | ${String(cf).padEnd(8)} | ${String(cur).padEnd(7)} | ${mode ?? '-'}   ${isOn ? '<= is_on=TRUE' : ''}`);
    }
    return lines.join('\n');
};

const pull = async () => {
    try {
        const iter = await observer.fetch({ max_messages: 100, expires: 1000 });
        for await (const m of iter) {
            let p;
            try { p = jc.decode(m.data); } catch (e) { say(`[OBSERVER] undecodable message: ${e.message}`); continue; }
            seen++;

            if (filterDevice && p.deviceId !== filterDevice) continue;
            if (filterPond && !(p.pondIds || []).includes(filterPond)) continue;

            if (onlyRaw) {
                say(JSON.stringify(p));
                continue;
            }
            say(describe(p));
            if (showRaw) say('    RAW: ' + JSON.stringify(p));
            say('');
        }
    } catch (error) {
        console.error(`[OBSERVER] fetch error: ${error.message}`);
    }
};

if (!onlyRaw) setInterval(() => say(`[OBSERVER] seen=${seen} shown=${shown}`), 30000);

await pull();
setInterval(pull, 2000);

const shutdown = async () => {
    say(`\n[OBSERVER] stopping. seen=${seen} shown=${shown}`);
    // Delete the debug durable so it does not linger on the production stream.
    try { await jsm.consumers.delete('STARTER', durable); if (!onlyRaw) say(`[OBSERVER] removed consumer ${durable}`); }
    catch (e) { if (!onlyRaw) say(`[OBSERVER] could not remove consumer: ${e.message}`); }
    if (appendOut) appendOut.end();
    await nc.close();
    process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
