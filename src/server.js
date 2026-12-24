import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { isSea } from 'node:sea';
import { db, seed, migrateSchema } from './db.js';
import { send, auth } from './lib/util.js';
import { PUB } from './lib/files.js';
import { VERSION, SHA } from './lib/version.js';
import authRoutes from './routes/auth.js';
import usersRoutes from './routes/users.js';
import memoriesRoutes from './routes/memories.js';
import worldRoutes from './routes/world.js';
import cardsRoutes from './routes/cards.js';
import roomsRoutes from './routes/rooms.js';
import profilesRoutes from './routes/profiles.js';
import chatRoutes from './routes/chat.js';
import sttRoutes from './routes/stt.js';
import updateRoutes from './routes/update.js';
import toolsRoutes from './routes/tools.js';
import tldrRoutes from './routes/tldr.js';
import { startChatSweep } from './chatsweep.js';

const PORT = Number(process.env.PORT || 8100);
migrateSchema();
if (process.env.BOLLOCKS_SEED !== '0') seed();

// Route tables live in src/routes/*.js — merged here, last wins.
const router = {
    ...authRoutes,
    ...usersRoutes,
    ...memoriesRoutes,
    ...worldRoutes,
    ...cardsRoutes,
    ...roomsRoutes,
    ...profilesRoutes,
    ...chatRoutes,
    ...sttRoutes,
    ...updateRoutes,
    ...toolsRoutes,
    ...tldrRoutes,
    'GET /api/version': async (req, res) => send(res, 200, { version: VERSION, sha: SHA || null }),
};

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const key = `${req.method} ${url.pathname}`;
    const user = auth(req);
    // Unauthenticated: /api/* is off-limits except login/logout; static files
    // redirect to the login page below (the session cookie authenticates them).
    const firstUser = key === 'POST /api/register' && !db.prepare('SELECT 1 FROM users LIMIT 1').get();
    if (!user && url.pathname.startsWith('/api/') && key !== 'POST /api/login' && key !== 'GET /api/logout' && key !== 'GET /api/version' && !firstUser)
        return send(res, 401, { error: 'auth required' });
    if (router[key]) {
        try { return await router[key](req, res, user); }
        catch (e) { console.error(`[${key}]`, e); return send(res, 500, { error: String(e?.message || e) }); }
    }
    // static — the login page is the only file served without a session
    const file = path.join(PUB, url.pathname === '/' ? 'index.html' : url.pathname);
    if (fs.existsSync(file) && file.startsWith(PUB + path.sep)) {
        if (!user && path.basename(file) !== 'login.html') {
            res.writeHead(302, { Location: '/login.html', 'Cache-Control': 'no-store' });
            return res.end();
        }
        const ext = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' }[path.extname(file)] || 'text/plain';
        // no-cache: browsers and CDN edges must revalidate every load, so
        // deploys are picked up immediately; Last-Modified keeps the
        // revalidation cheap via 304s.
        const mtime = Math.floor(fs.statSync(file).mtimeMs / 1000) * 1000;
        if (Date.parse(req.headers['if-modified-since'] || '') >= mtime) {
            res.writeHead(304, { 'Cache-Control': 'no-cache' });
            return res.end();
        }
        res.writeHead(200, { 'Content-Type': ext, 'Cache-Control': 'no-cache', 'Last-Modified': new Date(mtime).toUTCString() });
        return fs.createReadStream(file).pipe(res);
    }
    send(res, 404, { error: 'not found' });
});
// EADDRINUSE is retried briefly so a self-restart (POST /api/update/pull
// respawns a twin before this process exits) can take over the port.
let bindRetries = 10;
server.on('error', e => {
    if (e.code === 'EADDRINUSE' && bindRetries-- > 0) return setTimeout(() => server.listen(PORT), 500);
    console.error(`[rp] could not bind :${PORT}`, e);
    process.exit(1);
});
// The pull route closes this before spawning its replacement twin so the
// port is free regardless of what the pulled code supports.
globalThis.mpServer = server;
server.listen(PORT, () => {
    console.log(`[rp] listening on :${PORT}`);
    startChatSweep(); // idle sweep — spontaneous AI speech for rooms on a chat profile (#231)
    // Standalone exe (node --build-sea): double-clicked by non-technical
    // users — explain the console window and open the browser for them.
    if (!isSea()) return;
    // Drop leftovers from an interrupted self-update swap.
    for (const suffix of ['.new', '-update.cmd', '-update.sh']) {
        try { fs.rmSync(process.execPath + suffix, { force: true }); } catch { /* best effort */ }
    }
    const url = `http://localhost:${PORT}`;
    console.log(`B.O.L.L.O.C.K.S. is running at ${url} — keep this window open (your data lives in the data/ folder next to this program)`);
    // The desktop shell spawns this binary hidden and shows its own
    // window — opening a browser tab on top would be double UX.
    if (!process.env.BOLLOCKS_NO_OPEN) {
        const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
            : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
        try { execFile(cmd, args, { stdio: 'ignore' }); } catch { /* no opener — they can browse manually */ }
    }
});
