// HTTP request/response helpers shared by every route file.
import { db, userForToken } from '../db.js';

export const readBody = req => new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => { try { r(JSON.parse(b)); } catch { r({}); } }); });
export const readRaw = req => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
export const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
// The pk a request body carries — the shared editors post either `id` or
// the generic `world_books_id_pk` alias regardless of entity kind.
export const bodyId = b => b.id || b.world_books_id_pk;
// ?query reads — the URL+searchParams dance.
export const qparams = req => new URL(req.url, 'http://x').searchParams;
export const qnum = (req, key, def) => Number(qparams(req).get(key) || def);
// "a, b" or an array → trimmed non-empty list — the shared editors post either.
export const csvList = v => typeof v === 'string' ? v.split(',').map(t => t.trim()).filter(Boolean) : (v || []);
// new URL + http(s)-only — callers keep their own error shape; err is
// 'bad url' (won't parse) or 'http' (wrong scheme).
export const validHttpUrl = s => {
    let u;
    try { u = new URL(String(s).trim()); } catch { return { err: 'bad url' }; }
    return (u.protocol === 'http:' || u.protocol === 'https:') ? { u } : { err: 'http' };
};
// Session token may arrive as a Bearer header, the mp_token cookie (set at
// login so plain page loads are authenticated), or the ?token= SSE param.
export const cookieToken = req =>
    (req.headers.cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith('mp_token='))?.slice(9);
export const auth = req =>
    userForToken(req.headers.authorization?.replace(/^Bearer /, '') || cookieToken(req) || qparams(req).get('token'))
    || shellUser(req)
    // Dev convenience — BOLLOCKS_DEV_USER=<handle> auto-authenticates every
    // request as that user when no session is present. Never set in prod.
    || (process.env.BOLLOCKS_DEV_USER && db.prepare('SELECT *, users_id_pk AS id FROM users WHERE handle=?').get(process.env.BOLLOCKS_DEV_USER));

// BOLLOCKS_SHELL_KEY — the desktop app generates one per launch and sets it
// on the server it spawns; loopback requests carrying it as
// x-bollocks-shell authenticate as the site admin, giving the shell's
// monitor its login-free view. Remote/attached servers use the
// /api/shell/login password gate instead.
const shellUser = req => {
    const key = process.env.BOLLOCKS_SHELL_KEY;
    const ip = req.socket.remoteAddress;
    if (!key || req.headers['x-bollocks-shell'] !== key ||
        (ip !== '127.0.0.1' && ip !== '::1' && ip !== '::ffff:127.0.0.1')) return undefined;
    const u = db.prepare('SELECT *, users_id_pk AS id FROM users WHERE admin=1 LIMIT 1').get()
        || db.prepare('SELECT *, users_id_pk AS id FROM users ORDER BY users_id_pk LIMIT 1').get();
    if (u) u.shell = 1; // the key's own scope — monitoring rides the auth path, not the user
    return u;
};
