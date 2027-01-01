// Refresh docs/screenshots/*.png against a seeded instance.
//   node scripts/screenshots.mjs
// Env: BASE_URL (default http://localhost:8997), SHOTS_USER/SHOTS_PASS
// (default admin/changeme). Playwright is resolved from node_modules if
// installed, else the npx cache — `npx playwright install chromium` once.
// Some pages only look right with configured state, so a small idempotent
// seeding pass runs first: two demo connection profiles, a web_search
// binding, a chat-images worker, a TLDR subscription and a chat profile —
// all skipped when already present.
import { chromium } from './lib/pw.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BASE = process.env.BASE_URL || 'http://localhost:8997';
const OUT = process.env.SHOTS_OUT || path.join(ROOT, 'docs', 'screenshots');
const USER = process.env.SHOTS_USER || 'admin';
const PASS = process.env.SHOTS_PASS || 'changeme';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

const res = await page.request.post(BASE + '/api/login', { data: { handle: USER, password: PASS } });
if (!res.ok()) throw new Error(`login failed: ${res.status()}`);
const { token } = await res.json();
await page.addInitScript(t => {
    globalThis.localStorage.mp_token = t;
    globalThis.localStorage.mp_room = '1'; // the seeded room — chat shot always lands inside it
    globalThis.localStorage.mp_toolsel = 'b:web_search'; // a saved tool, not the draft — shows the view/Edit anatomy
}, token);
const auth = { Authorization: 'Bearer ' + token };
const api = (path, data) => page.request.post(BASE + '/api/' + path, { data, headers: auth });
const get = path => page.request.get(BASE + '/api/' + path, { headers: auth }).then(r => r.json());
const post = (path, data) => api(path, data).then(r => r.json());

// --- shot content (idempotent — names are the check) ---
const { profiles = [] } = await get('profiles');
const prof = async name => profiles.find(p => p.name === name)?.id
    || (await post('profiles', { name, apiUrl: 'http://localhost:1234/v1', model: 'demo-model' })).id;
const venice = await prof('Venice — glm-5-flash');
const local = await prof('Local — qwen3-vl');
await api('tools/conns', { name: 'web_search', conns: [venice] });
await api('tools/conns', { name: 'get_time', conns: [venice, local] });
await api('tools/image', { worker: local, prompt: '' });
await api('tldr', { room: 1, profileId: venice, len: 'bullets', minMsgs: 6 });
const { profiles: cps = [] } = await get('chatprofiles');
if (!cps.length) await api('chatprofiles', { name: 'Sociable', after: 300, jitter: 120, maxChain: 3 });

// The only public page — taken before the token could matter anyway.
await page.goto(BASE + '/login.html');
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/login.png` });
console.log('login');

const shot = async (name, url, wait = 800, fn) => {
    await page.goto(BASE + url);
    await page.waitForTimeout(wait);
    if (fn) { await fn(); await page.waitForTimeout(400); }
    await page.screenshot({ path: `${OUT}/${name}.png` });
    console.log(name);
};

await shot('chat', '/index.html', 1500);
await shot('characters', '/characters.html');
await shot('world', '/world.html?id=1');
await shot('memories', '/memories.html?room=1', 1000);
await shot('stories', '/stories.html?room=1', 1000);
await shot('agents', '/agents.html');
await shot('connection', '/connection.html', 1000);
await shot('budgets', '/budgets.html', 1000, async () => { await page.evaluate(id => globalThis.bpick(id), venice); });
await shot('memsettings', '/memsettings.html', 1200);
await shot('chatsettings', '/chatsettings.html', 1000);
await shot('tools', '/tools.html', 1200);
await shot('tldr', '/tldr.html');
await shot('info', '/info.html');
await shot('admin', '/admin.html');
await browser.close();
console.log('done →', OUT);
