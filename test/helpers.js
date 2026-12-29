// Shared server harness for functional tests.
//
// boot() spawns src/server.js on a free port with an isolated BOLLOCKS_DATA
// directory and returns a small client that keeps a session the way the
// browser does: a Bearer token plus the mp_token cookie set by /api/login.
// Unlike test/upgrade.test.js's embedded harness (which is scoped to
// migration checks), this one is reusable across suites.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), `bollocks-${name}-`));

// Some suites transitively import src/db.js in the test process itself
// (update.test.js → routes/update.js → lib/util.js). Without this, that
// import opens and migrates the repo's real data/app.db — a write against
// the dev DB, and a locking failure on network mounts. Point the parent
// process at a throwaway dir; spawned servers always get their own
// BOLLOCKS_DATA via boot()'s env, and an explicit override still wins.
process.env.BOLLOCKS_DATA ??= tmp('lib-import');

const freePort = () => new Promise((resolve, reject) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = srv.address();
        srv.close(() => resolve(port));
    });
    srv.on('error', reject);
});

/** Spawn the app. Returns client helpers; call stop() when done. */
export async function boot(dataDir, env = {}) {
    const port = await freePort();
    const child = spawn(process.execPath, ['src/server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port), BOLLOCKS_DATA: dataDir, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not start within 15s:\n${log}`)), 15000);
        const onData = d => { log += d; if (/listening on/.test(log)) { clearTimeout(timer); resolve(); } };
        child.stdout.on('data', onData);
        child.stderr.on('data', d => { log += d; });
        child.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited (${code}) during startup:\n${log}`)); });
    });

    const base = `http://127.0.0.1:${port}`;
    let token = '', cookie = '';
    const creds = () => ({
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
    });

    // Raw request: no redirect following, optional JSON body, creds unless
    // disabled. Response bodies are drained by default — undici's connection
    // pool stalls new requests when unread responses pile up. Pass
    // {drain:false} to keep the body (e.g. SSE). `connection: close` opts
    // out of socket reuse: the server's 5s keepAliveTimeout can close a
    // pooled socket while a test does slow synchronous work (seeded inserts
    // on a network mount), and undici then dies with 'other side closed'
    // on the next send.
    const raw = async (method, p, { body, headers = {}, creds: useCreds = true, drain = true } = {}) => {
        const r = await fetch(base + p, {
            method,
            redirect: 'manual',
            headers: {
                connection: 'close',
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...(useCreds ? creds() : {}),
                ...headers,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (drain) await r.arrayBuffer().catch(() => {});
        return r;
    };

    // /api/* request parsed as JSON (falls back to raw text).
    const call = async (method, p, body, opts) => {
        const r = await raw(method, '/api/' + p, { body, ...opts, drain: false });
        const text = await r.text();
        let json; try { json = JSON.parse(text); } catch { json = text; }
        return { status: r.status, json, headers: r.headers };
    };

    return {
        base,
        raw,
        get token() { return token; },
        get cookie() { return cookie; },
        useCreds(t, c) { token = t; cookie = c; },
        post: (p, b, o) => call('POST', p, b ?? {}, o),
        get: (p, o) => call('GET', p, undefined, o),
        async login(handle, password = 'changeme') {
            const r = await call('POST', 'login', { handle, password }, { creds: false });
            if (r.status !== 200) throw new Error(`login ${handle}: ${r.status} ${JSON.stringify(r.json)}`);
            token = r.json.token;
            cookie = (r.headers.getSetCookie()[0] || '').split(';')[0];
            return r;
        },
        async stop() {
            await new Promise(resolve => {
                child.removeAllListeners('exit');
                if (child.exitCode !== null) return resolve();
                child.on('exit', resolve);
                child.kill('SIGTERM');
            });
        },
    };
}

/**
 * Minimal OpenAI-compatible API stand-in. Serves GET /v1/models and accepts
 * POST /v1/chat/completions, replying with `reply` — a fixed string, or a
 * function of the request body when a suite needs per-call responses (e.g.
 * extraction vs. the scene-state pass on the same connection). Records every
 * request so tests can assert on the prompt generateReply assembled.
 */
export async function mockLLM(reply = 'Mock reply.') {
    const requests = [];
    const srv = http.createServer((req, res) => {
        let body = '';
        req.on('data', d => { body += d; });
        req.on('end', () => {
            requests.push({ method: req.method, url: req.url, headers: req.headers, body });
            res.setHeader('Content-Type', 'application/json');
            if (req.method === 'GET' && req.url.endsWith('/models'))
                return res.end(JSON.stringify({ data: [{ id: 'mock-13b' }, { id: 'mock-7b' }] }));
            // reply may be a string, a fn(body), or either returning
            // {content, finish_reason, usage} for finer control;
            // {status} fails the request, {error} returns an api-error body.
            const r = typeof reply === 'function' ? reply(body) : reply;
            const ch = r && typeof r === 'object' ? r : { content: r };
            if (ch.status) res.statusCode = ch.status;
            if (ch.error) return res.end(JSON.stringify({ error: ch.error }));
            res.end(JSON.stringify({
                choices: [{
                    message: { role: 'assistant', content: ch.content || '',
                        ...(ch.tool_calls ? { tool_calls: ch.tool_calls } : {}),
                        ...(ch.reasoning ? { reasoning: ch.reasoning } : {}) },
                    finish_reason: ch.finish_reason || 'stop',
                }],
                usage: ch.usage || { prompt_tokens: 42, completion_tokens: 3 },
            }));
        });
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${srv.address().port}`,
        requests,
        close: () => new Promise(resolve => srv.close(resolve)),
    };
}

/** Build a valid PNG buffer embedding `card` as a base64 'chara' tEXt chunk. */
export function pngCardBuffer(card) {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const chunk = (type, data) => Buffer.concat([
        (() => { const b = Buffer.alloc(4); b.writeUInt32BE(data.length); return b; })(),
        Buffer.from(type, 'ascii'), data, Buffer.alloc(4),
    ]);
    const text = Buffer.concat([Buffer.from('chara\0', 'ascii'), Buffer.from(Buffer.from(JSON.stringify(card), 'utf8').toString('base64'), 'ascii')]);
    return Buffer.concat([sig, chunk('IHDR', Buffer.alloc(13)), chunk('tEXt', text), chunk('IEND', Buffer.alloc(0))]);
}

/** Raw GET with an un-normalized path (fetch() collapses '..'), for traversal checks. */
export function rawPath(base, p, headers = {}) {
    const { hostname, port } = new URL(base);
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname, port, path: p, headers }, res => {
            res.resume();
            res.on('end', () => resolve(res));
        });
        req.on('error', reject);
        req.end();
    });
}

/** Open an SSE stream on `room` as the session user. `readFor(needle)` reads
 * chunks until one contains it (returns everything read); `cancel()` closes. */
export async function openStream(s, room) {
    const res = await fetch(`${s.base}/api/stream?room=${room}`, { headers: { Authorization: `Bearer ${s.token}` } });
    if (res.status !== 200) throw new Error(`stream: ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let pending = null;
    const readFor = async (needle, what = needle) => {
        const deadline = Date.now() + 4000;
        let buf = '';
        while (Date.now() < deadline && !buf.includes(needle)) {
            pending = pending || reader.read();
            const r = await Promise.race([pending, new Promise(x => setTimeout(() => x(null), 500))]);
            if (r === null) continue; // still waiting on the same read
            pending = null;
            if (r.done) throw new Error(`stream closed waiting for ${what}`);
            buf += dec.decode(r.value);
        }
        if (!buf.includes(needle)) throw new Error(`timed out waiting for ${what}`);
        return buf;
    };
    return { res, readFor, cancel: () => reader.cancel() };
}

/** Poll `fn` until it returns truthy or ~4s elapse. For async fan-out (SSE/AI). */
export async function until(fn, what = 'condition') {
    const deadline = Date.now() + 4000;
    let last;
    while (Date.now() < deadline) {
        last = await fn();
        if (last) return last;
        await new Promise(r => setTimeout(r, 60));
    }
    throw new Error(`timed out waiting for ${what}`);
}

/** Unauthenticated client for the same server — never sends creds. */
export const pub = s => ({
    get: p => s.get(p, { creds: false }),
    post: (p, b) => s.post(p, b, { creds: false }),
    raw: (m, p, o) => s.raw(m, p, { ...o, creds: false }),
});

/** Run `fn` logged in as `handle`, then restore the previous session. */
export const asUser = (s, handle) => async fn => {
    const creds = [s.token, s.cookie];
    await s.login(handle);
    try { return await fn(); } finally { s.useCreds(...creds); }
};
