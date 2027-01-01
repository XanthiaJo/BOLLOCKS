// Refresh the posed detail shots — output lands alongside the page
// shots in docs/screenshots (override with SHOTS_OUT).
//   node scripts/shots-detail.mjs
// Env: BASE_URL (default http://localhost:8998), SHOTS_USER/SHOTS_PASS
// (default admin/changeme), SHOTS_OUT (default docs/screenshots).
// Expects the same seeded instance screenshots.mjs runs against.
/* global $, allCards, chatTab, cmdFilter, document, editArc, editIdx,
   editMsg, emojiMenu, localStorage, newMem, newPlace, npcMenu, openWizard,
   pickTool, setPMode, showPlaces, tab, toolsTab, __ep_conn_tab */
import { chromium } from './lib/pw.mjs';
import fs from 'node:fs';

const BASE = process.env.BASE_URL || 'http://localhost:8998';
const OUT = process.env.SHOTS_OUT || new URL('../docs/screenshots', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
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
    globalThis.localStorage.mp_room = '1';
}, token);
const auth = { Authorization: 'Bearer ' + token };
const api = (path, data) => page.request.post(BASE + '/api/' + path, { data, headers: auth });
const get = path => page.request.get(BASE + '/api/' + path, { headers: auth }).then(r => r.json());
const ev = fn => page.evaluate(fn);
const snap = async name => { await page.waitForTimeout(450); await page.screenshot({ path: `${OUT}/${name}.png` }); console.log(name); };

// A little transcript so the chat poses have something to chew on (idempotent).
const { messages: existing = [] } = await get('messages?room=1&before=99999999');
if (!existing.some(m => (m.text || '').includes('biscuit tin mystery'))) {
    await api('say', { room: 1, cardId: 1, text: '/roll 1d20+4 vs 13' });
    await api('say', { room: 1, cardId: 1, text: 'I found crumbs by the greenhouse — the biscuit tin mystery deepens.' });
}

const shot = async (name, url, fn, wait = 900) => {
    await page.goto(BASE + url);
    await page.waitForTimeout(wait);
    if (fn) await ev(fn);
    await snap(name);
};

// --- chat sidebar + composer poses ---
await shot('chat-options', '/index.html', () => chatTab(1), 1400);
await shot('chat-debug', '/index.html', () => chatTab(4), 1400);
await shot('chat-emoji', '/index.html', () => { chatTab(0); emojiMenu(); }, 1400);
await shot('chat-npc', '/index.html', () => { chatTab(0); npcMenu(); }, 1400);
await shot('chat-palette', '/index.html', () => { chatTab(0); $('in').value = '/'; cmdFilter(); }, 1400);
await shot('chat-edit', '/index.html', () => {
    chatTab(0);
    const mine = [...document.querySelectorAll('li[data-mid]')].filter(li => li.dataset.raw && !li.classList.contains('sys'));
    editMsg(+mine[mine.length - 1].dataset.mid);
}, 1400);

// --- characters page poses (one load; editor stays open across poses) ---
await page.goto(BASE + '/characters.html');
await page.waitForTimeout(900);
const wren = await ev(() => ({ id: allCards.find(c => c.name === 'Wren').id }));
await ev(`__ep_char_pick(${wren.id})`);
await snap('character-editor');
await ev(() => {
    $('refs').hidden = true;
    setPMode('raw');
});
await page.waitForTimeout(200);
await ev(() => $('ep_char_g_2').scrollIntoView({ block: 'start' }));
await snap('character-raw');
await ev(`loadRefs(${wren.id})`);
await page.waitForTimeout(300);
await ev(() => $('refs').scrollIntoView({ block: 'start' }));
await snap('character-refs');
await shot('character-wizard', '/characters.html', () => openWizard());

// --- budgets + memories poses ---
// Prompt layout (the injection profiles) lives on Budgets → Prompt layout now.
const { profiles: injProfs = [] } = await get('promptprofiles');
await shot('budgets-prompt-layout', '/budgets.html?tab=inj',
    `bpick(${injProfs[0]?.prompt_profiles_id_pk || 0})`, 1100);
await shot('memories-smart', '/memories.html?room=1', () => { $('memsw').checked = true; tab('smart'); }, 1100);
await shot('memory-new', '/memories.html?room=1', () => newMem(), 1100);

// --- memsettings accordions ---
// setupAcc restores open sections per panel group (mp_mem_acc_ext/_inj/
// _prune) — set them before load instead of racing the async rebuild.
await ev(() => { localStorage.mp_memprof = '1'; localStorage.mp_mem_acc_inj = '["Budgets"]'; });
await shot('memsettings-budgets', '/memsettings.html', () => {
    document.getElementById('pg_inj')?.scrollIntoView({ block: 'start' });
}, 1200);
await ev(() => { localStorage.mp_mem_acc_inj = '[]'; localStorage.mp_mem_acc_ext = '["Extraction"]'; });
await shot('memsettings-prompt', '/memsettings.html', () => {
    document.getElementById('pg_ext')?.scrollIntoView({ block: 'start' });
}, 1200);

// --- stories + world poses ---
await shot('stories-edit', '/stories.html?room=1', () => editArc(1), 1100);
await shot('world-book', '/world.html?id=1');
await shot('world-entry', '/world.html?id=1', () => editIdx(0), 1100);
await shot('world-places', '/world.html', () => { showPlaces(); newPlace(); }, 1100);

// --- tools poses ---
await shot('tools-conns', '/tools.html', () => {
    $('toolsel').value = 'b:web_search';
    pickTool('b:web_search');
    [...document.querySelectorAll('#tedit .acc-h')].find(h => h.dataset.acc === 'Usable by')
        ?.querySelector('.accedit button')?.click();
}, 1100);
await shot('tools-image', '/tools.html', async () => {
    toolsTab('settings');
    await new Promise(r => setTimeout(r, 700));
    [...document.querySelectorAll('#tedit .acc-h')].find(h => h.dataset.acc === 'Caption worker')?.scrollIntoView({ block: 'center' });
}, 1400);

await browser.close();
console.log('done →', OUT);
