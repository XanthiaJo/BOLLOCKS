// Server status for the Info page: version/build, process + host
// numbers, storage (disk free, db + image bytes) and row counts.
// Admin-only — host internals, same gate as the user routes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, DATA_DIR } from '../db.js';
import { MSGIMG_DIR } from '../lib/files.js';
import { send } from '../lib/util.js';
import { isAdmin } from '../lib/access.js';
import { VERSION, SHA } from '../lib/version.js';
import { REPO } from './update.js';

// Recursive byte total — the chat-image tree is the one data-dir
// subtree big enough to be worth reporting on its own.
const dirBytes = dir => {
    let n = 0;
    try {
        for (const e of fs.readdirSync(dir, { withFileTypes: true }))
            n += e.isDirectory() ? dirBytes(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size;
    } catch { /* vanished or unreadable — report what we got */ }
    return n;
};

const fileBytes = p => { try { return fs.statSync(p).size; } catch { return 0; } };

export default {
    'GET /api/sysinfo': (req, res, u) => {
        if (!isAdmin(u)) return send(res, 403, { error: 'admin only' });
        let disk = null;
        try {
            const f = fs.statfsSync(DATA_DIR);
            disk = { total: f.blocks * f.bsize, free: f.bavail * f.bsize };
        } catch { /* platform without statfs — page shows data sizes only */ }
        const count = t => db.prepare(`SELECT count(*) AS c FROM ${t}`).get().c;
        send(res, 200, {
            version: VERSION, sha: SHA || null, repo: REPO,
            uptime: Math.round(process.uptime()),
            node: process.version, platform: `${os.type()} ${os.arch()}`,
            rss: process.memoryUsage().rss,
            hostMem: { total: os.totalmem(), free: os.freemem() },
            disk,
            sizes: { data: dirBytes(DATA_DIR), db: fileBytes(path.join(DATA_DIR, 'app.db')), msgimg: dirBytes(MSGIMG_DIR) },
            counts: {
                users: count('users'), rooms: count('rooms'), cards: count('cards'),
                messages: count('messages'), memories: count('memories'),
            },
        });
    },
};
