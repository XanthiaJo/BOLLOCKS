// Chat messages and the SSE stream: say/delete round-trips and the
// live fan-out that keeps every client in sync.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, tmp, pub, asUser, mockLLM } from './helpers.js';

let s;
before(async () => { s = await boot(tmp('data')); await s.login('admin'); });
after(() => s.stop());

describe('messages and SSE', () => {
    test('say posts as the user persona; delete removes and broadcasts', async () => {
        const msg = await s.post('say', { room: 1, text: 'hello suite' });
        assert.equal(msg.json.kind, 'say');
        assert.equal(msg.json.name, 'admin');
        const msgs = (await s.get('room?id=1')).json.messages;
        assert.ok(msgs.some(m => m.id === msg.json.id && m.text === 'hello suite'));
        assert.equal((await s.post('messages/delete', { id: msg.json.id })).status, 200);
        assert.equal((await s.post('messages/delete', { id: msg.json.id })).status, 404);
        assert.ok(!(await s.get('room?id=1')).json.messages.some(m => m.id === msg.json.id));
    });

    test('stream requires auth and fans out message/delete events', async () => {
        assert.equal((await pub(s).get('stream?room=1')).status, 401);
        const res = await fetch(`${s.base}/api/stream?room=1`, { headers: { Authorization: `Bearer ${s.token}` } });
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /text\/event-stream/);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let pending = null;
        const readFor = async (needle, what) => {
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

        const msg = await s.post('say', { room: 1, text: 'stream check' });
        const ev = await readFor('"type":"message"', 'message event');
        assert.ok(ev.includes(msg.json.text));
        await s.post('messages/delete', { id: msg.json.id });
        await readFor('"type":"delete"', 'delete event');
        await reader.cancel();
    });

    test('/roll posts a server-resolved system message; the command is never stored', async () => {
        const msg = await s.post('say', { room: 1, text: '/roll 2d6+1' });
        assert.equal(msg.json.kind, 'sys');
        assert.match(msg.json.text, /rolls 2d6\+1 → \d+ \(\d, \d \+ 1\)/);
        assert.ok(!(await s.get('room?id=1')).json.messages.some(m => m.text === '/roll 2d6+1'));
        const vs = await s.post('say', { room: 1, text: '/roll 1d20+5 vs 15' });
        assert.match(vs.json.text, /rolls 1d20\+5 → \d+ \(\d+ \+ 5\) vs 15 — (success|fail)/);
        assert.equal((await s.post('say', { room: 1, text: '/roll nonsense' })).status, 400);
        assert.equal((await s.post('say', { room: 1, text: '/bogus' })).status, 400);
    });

    test('/ruling is owner-only and posts an authoritative system line', async () => {
        const room = (await s.post('rooms', { name: 'Ruling Room' })).json.id;
        const ok = await s.post('say', { room, text: '/ruling the cellar door was barred' });
        assert.equal(ok.json.kind, 'sys');
        assert.equal(ok.json.text, 'Ruling: the cellar door was barred');
        const alice = (await s.get('users')).json.users.find(u => u.handle === 'alice');
        await s.post('members', { room, userId: alice.id });
        await asUser(s, 'alice')(async () => {
            assert.equal((await s.post('say', { room, text: '/ruling it was unlocked' })).status, 403);
        });
        await s.post('rooms/delete', { id: room });
    });
});

describe('message edit and swipes', () => {
    let room, card, llm, variant = 0;
    before(async () => {
        llm = await mockLLM(() => `Variant ${++variant}`);
        await s.post('profiles', { name: 'Mock', apiUrl: `${llm.url}/v1`, model: 'mock-7b' });
        room = (await s.post('rooms', { name: 'Swipe Room' })).json.id;
        card = (await s.post('cards', { name: 'Kira', description: 'Kira.' })).json.id;
        await s.post('members', { room, cardId: card });
    });
    after(async () => {
        await s.post('rooms/delete', { id: room });
        await s.post('cards/delete', { id: card });
        await llm.close();
    });

    test('update rewrites a message; sys lines and non-members are refused', async () => {
        const msg = await s.post('say', { room, text: 'before edit' });
        const r = await s.post('messages/update', { id: msg.json.id, text: 'after edit' });
        assert.equal(r.status, 200);
        assert.equal(r.json.text, 'after edit');
        const msgs = (await s.get(`room?id=${room}`)).json.messages;
        assert.equal(msgs.find(m => m.id === msg.json.id).text, 'after edit');
        assert.equal((await s.post('messages/update', { id: msg.json.id, text: ' ' })).status, 400);
        const sys = await s.post('say', { room, text: '/roll 1d6' });
        assert.equal((await s.post('messages/update', { id: sys.json.id, text: 'rigged' })).status, 400);
        await asUser(s, 'alice')(async () => {
            assert.equal((await s.post('messages/update', { id: msg.json.id, text: 'hax' })).status, 403);
        });
    });

    test('swipe regenerates an AI reply and flips between stored variants', async () => {
        await s.post('say', { room, text: 'hi Kira' });
        const gen = await s.post('generate', { room, card });
        const mid = gen.json.id;
        assert.equal(gen.json.kind, 'ai');
        const original = gen.json.text;

        // Only AI member messages can be swiped.
        const mine = (await s.get(`room?id=${room}`)).json.messages.find(m => m.kind === 'say');
        assert.equal((await s.post('messages/swipe', { id: mine.id, dir: 1 })).status, 400);

        // Past the end → a fresh generation whose prompt excludes the
        // message being replaced (and anything after it).
        llm.requests.length = 0;
        const s2 = await s.post('messages/swipe', { id: mid, dir: 1 });
        assert.equal(s2.status, 200);
        assert.equal(s2.json.swipe_idx, 1);
        assert.equal(JSON.parse(s2.json.swipes).length, 2);
        assert.notEqual(s2.json.text, original);
        const req = llm.requests.at(-1);
        assert.ok(!req.body.includes(original));
        assert.equal(JSON.parse(req.body).messages.at(-1).content, 'Kira:');

        // Back to the first variant — a lookup, not a generation.
        llm.requests.length = 0;
        const back = await s.post('messages/swipe', { id: mid, dir: -1 });
        assert.equal(back.json.swipe_idx, 0);
        assert.equal(back.json.text, original);
        assert.equal(llm.requests.length, 0);
        assert.equal((await s.post('messages/swipe', { id: mid, dir: -1 })).status, 400);
    });

    test('editing a swiped message updates the active variant', async () => {
        const gen = await s.post('generate', { room, card });
        await s.post('messages/swipe', { id: gen.json.id, dir: 1 });
        const r = await s.post('messages/update', { id: gen.json.id, text: 'hand-tuned reply' });
        assert.equal(r.json.swipe_idx, 1);
        assert.equal(JSON.parse(r.json.swipes)[1], 'hand-tuned reply');
        const stored = (await s.get(`room?id=${room}`)).json.messages.find(m => m.id === gen.json.id);
        assert.equal(stored.text, 'hand-tuned reply');
    });

    test('room view returns the newest MSG_PAGE window; /api/messages?before= pages backwards', async () => {
        // Push room 1 past one page (100) of messages.
        for (let i = 0; i < 105; i++) await s.post('say', { room: 1, text: `pg-${i}` });
        const r = (await s.get('room?id=1')).json;
        assert.equal(r.messages.length, 100);
        assert.equal(r.hasMore, true);
        assert.equal(r.messages.at(-1).text, 'pg-104'); // newest at the tail
        assert.equal(r.messages[0].text, 'pg-5');       // window starts after the first 5

        const older = (await s.get(`messages?room=1&before=${r.messages[0].id}`)).json;
        assert.ok(older.messages.length > 0);
        assert.ok(older.messages.at(-1).id < r.messages[0].id);
        // The older page ends exactly where the window begins — contiguous, no dupes.
        assert.equal(older.messages.filter(m => m.id === r.messages[0].id).length, 0);
        assert.equal(typeof older.hasMore, 'boolean');
    });
});
