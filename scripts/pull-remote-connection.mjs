// Pulls an API connection from a remote app container's data dir into
// every rp-server user's settings. Run:
//   BOLLOCKS_SSH=<ssh host> BOLLOCKS_REMOTE_CONTAINER=<container> \
//     BOLLOCKS_REMOTE_DATA=<abs data dir> \
//     node scripts/pull-remote-connection.mjs [remote-user]
// Reads <data>/<user>/{secrets,settings}.json out of the container over
// ssh — the host must accept your key and have docker access.
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REMOTE_USER = process.argv[2] || 'default';
const SSH = process.env.BOLLOCKS_SSH;
const CONTAINER = process.env.BOLLOCKS_REMOTE_CONTAINER;
const DATA_DIR = process.env.BOLLOCKS_REMOTE_DATA;
for (const [k, v] of [['BOLLOCKS_SSH', SSH], ['BOLLOCKS_REMOTE_CONTAINER', CONTAINER], ['BOLLOCKS_REMOTE_DATA', DATA_DIR]])
    if (!v) { console.error(`${k} required`); process.exit(1); }

const remoteRead = f =>
    execFileSync('ssh', ['-o', 'BatchMode=yes', SSH,
        `docker exec ${CONTAINER} cat ${DATA_DIR.replace(/\/$/, '')}/${REMOTE_USER}/${f}`],
        { encoding: 'utf8' });

const secrets = JSON.parse(remoteRead('secrets.json'));
const settings = JSON.parse(remoteRead('settings.json'));
const oai = settings.oai_settings || {};

// Remote secrets are arrays of {value, active} — take the active entry.
const unwrap = v => Array.isArray(v) ? (v.find(e => e.active) || v[0])?.value : v;

const conn = {
    apiUrl: 'https://openrouter.ai/api/v1',
    model: oai.openrouter_model || 'z-ai/glm-5.1',
    key: unwrap(secrets.api_key_openrouter),
};
if (!conn.key) { console.error('no api_key_openrouter in remote secrets'); process.exit(1); }

const db = new DatabaseSync(path.join(
    path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'app.db'));
const r = db.prepare('UPDATE users SET settings=?').run(JSON.stringify(conn));
console.log(`wired ${r.changes} user(s) → ${conn.apiUrl} model ${conn.model}`);
