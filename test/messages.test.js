// Chat messages and the SSE stream: say/delete round-trips and the
// live fan-out that keeps every client in sync.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, tmp, pub, asUser, mockLLM, openStream, until } from './helpers.js';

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

    test('delete after:true removes the message and the whole tail, member-gated', async () => {
        const keep = await s.post('say', { room: 1, text: 'before the cut' });
        const mid = await s.post('say', { room: 1, text: 'first of the tail' });
        const tail = await s.post('say', { room: 1, text: 'last of the tail' });
        // A stranger can't scope-delete either.
        const handle = 'tailstranger' + Date.now();
        await s.post('register', { handle, password: 'pw123456' });
        const token = (await s.post('login', { handle, password: 'pw123456' })).json.token;
        const r = await fetch(s.base + '/api/messages/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'mp_token=' + token }, body: JSON.stringify({ id: mid.json.id, after: true }) });
        assert.equal(r.status, 403);
        // One event carries the range; rows at/after the cut go, earlier stay.
        const st = await openStream(s, 1);
        assert.equal((await s.post('messages/delete', { id: mid.json.id, after: true })).status, 200);
        const ev = await st.readFor('"type":"delete"', 'delete event');
        assert.ok(ev.includes(`"after":${mid.json.id}`));
        await st.cancel();
        const msgs = (await s.get('room?id=1')).json.messages;
        assert.ok(msgs.some(m => m.id === keep.json.id));
        assert.ok(!msgs.some(m => m.id === mid.json.id || m.id === tail.json.id));
        // Single delete still works with the field absent.
        assert.equal((await s.post('messages/delete', { id: keep.json.id })).status, 200);
    });

    test('msgimg: upload caps + mime, member-only serve, say carries it, delete unlinks', async () => {
        const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        // No caption worker bound → uploads refused outright (undescribed
        // images would arrive as a bare "[image]" marker for everyone).
        assert.equal((await s.get('imgsettings')).json.hasWorker, false);
        assert.equal((await s.post('msgimg', { room: 1, img_b64: PNG, ext: 'png' })).status, 403);
        const vpid = (await s.post('profiles', { name: 'Msgimg Vis', apiUrl: 'http://x/v1', model: 'mock-vl' })).json.id;
        await s.post('tools/image', { worker: vpid });
        assert.equal((await s.get('imgsettings')).json.hasWorker, true);
        assert.equal((await s.post('msgimg', { room: 1, img_b64: PNG, ext: 'gif' })).status, 400);
        assert.equal((await s.post('msgimg', { room: 1, img_b64: 'AAAA', ext: 'png' })).status, 400); // magic sniff
        // Uploads are room-scoped — no room, or one you're not in, is a 403.
        assert.equal((await s.post('msgimg', { img_b64: PNG, ext: 'png' })).status, 403);
        const up = await s.post('msgimg', { room: 1, img_b64: PNG, ext: 'png' });
        assert.equal(up.status, 200);
        assert.match(up.json.file, /^1\/[\w-]+\.png$/); // '<roomId>/<file>'
        const msg = await s.post('say', { room: 1, text: 'look at this', image: up.json.file });
        assert.equal(msg.json.image, up.json.file);
        // Forged/bogus image paths are ignored, not stored — traversal,
        // bare basenames, and files staged under a different room.
        for (const bad of ['../../etc/passwd.png', '1/../../etc/passwd.png', 'passwd.png'])
            assert.equal((await s.post('say', { room: 1, text: 'nope', image: bad })).json.image, null, bad);
        const room2 = (await s.post('rooms', { name: 'Img Room 2' })).json.id;
        const up2 = await s.post('msgimg', { room: room2, img_b64: PNG, ext: 'png' });
        assert.equal((await s.post('say', { room: 1, text: 'nope', image: up2.json.file })).json.image, null);
        const img = await s.get(`msgimg?id=${msg.json.id}`);
        assert.equal(img.status, 200);
        assert.equal(img.headers.get('content-type'), 'image/png');
        assert.equal((await pub(s).get(`msgimg?id=${msg.json.id}`)).status, 401);
        // Members of the room only — a stranger's login gets a 403, not the file.
        const handle = 'stranger' + Date.now();
        await s.post('register', { handle, password: 'pw123456' });
        const token = (await s.post('login', { handle, password: 'pw123456' })).json.token;
        const r = await fetch(s.base + `/api/msgimg?id=${msg.json.id}`, { headers: { Cookie: 'mp_token=' + token } });
        assert.equal(r.status, 403);
        await s.post('rooms/delete', { id: room2 });
        await s.post('messages/delete', { id: msg.json.id });
        assert.equal((await s.get(`msgimg?id=${msg.json.id}`)).status, 404);
    });

    test('msgimg retention: rooms.img_keep trims the oldest image rows to plain text', async () => {
        const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const room = (await s.post('rooms', { name: 'Keep Room' })).json.id;
        assert.equal((await s.get('rooms')).json.rooms.find(r => r.id === room).img_keep, 0);
        const sayImg = async text => {
            const up = await s.post('msgimg', { room, img_b64: PNG, ext: 'png' });
            return s.post('say', { room, text, image: up.json.file });
        };
        const m1 = await sayImg('first'), m2 = await sayImg('second');
        // Cap of 2 — the third attach drops the oldest; dropping the cap
        // to 1 purges immediately, not on the next upload.
        await s.post('room/settings', { room, imgKeep: 2 });
        const m3 = await sayImg('third');
        await s.post('room/settings', { room, imgKeep: 1 });
        const msgs = (await s.get(`room?id=${room}`)).json.messages;
        assert.equal(msgs.find(m => m.id === m1.json.id).image, null);
        assert.equal(msgs.find(m => m.id === m2.json.id).image, null);
        assert.equal(msgs.find(m => m.id === m3.json.id).image, m3.json.image);
        // The files went too — purged rows degrade to plain text.
        assert.equal((await s.get(`msgimg?id=${m1.json.id}`)).status, 404);
        assert.equal((await s.get(`msgimg?id=${m2.json.id}`)).status, 404);
        assert.equal((await s.get(`msgimg?id=${m3.json.id}`)).status, 200);
        await s.post('rooms/delete', { id: room });
    });

    test('imgsettings: members read caps; POST is gone (policy is fixed)', async () => {
        const cfg = (await s.get('imgsettings')).json;
        assert.equal(cfg.on, 1);
        assert.ok(cfg.types.includes('.png'));
        assert.equal(cfg.hasWorker, true); // bound in the msgimg test above
        // The write route no longer exists — caps are constants.
        assert.equal((await s.post('imgsettings', { on: false })).status, 404);
    });

    test('stream requires auth and fans out message/delete events', async () => {
        assert.equal((await pub(s).get('stream?room=1')).status, 401);
        const st = await openStream(s, 1);
        assert.match(st.res.headers.get('content-type'), /text\/event-stream/);
        const msg = await s.post('say', { room: 1, text: 'stream check' });
        const ev = await st.readFor('"type":"message"', 'message event');
        assert.ok(ev.includes(msg.json.text));
        await s.post('messages/delete', { id: msg.json.id });
        await st.readFor('"type":"delete"', 'delete event');
        await st.cancel();
    });

    test('typing pings fan out to members only', async () => {
        const room = (await s.post('rooms', { name: 'Typing Room' })).json.id;
        await asUser(s, 'alice')(async () => {
            assert.equal((await s.post('typing', { room })).status, 403);
        });
        const st = await openStream(s, room);
        await s.post('typing', { room });
        const ev = await st.readFor('"type":"typing"', 'typing event');
        assert.ok(ev.includes('"human":1'));
        await st.cancel();
        await s.post('rooms/delete', { id: room });
    });

    test('/roll posts a server-resolved system message; the command is never stored', async () => {
        const msg = await s.post('say', { room: 1, text: '/roll 2d6+1' });
        assert.equal(msg.json.kind, 'sys');
        assert.equal(msg.json.stype, 'dice'); // classified for the chat-page sys toggles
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

    test('/sys posts a narration line; members refuse, admins override', async () => {
        const room = (await s.post('rooms', { name: 'Sys Room' })).json.id;
        const ok = await s.post('say', { room, text: '/sys the lights flicker and die' });
        assert.equal(ok.json.kind, 'sys');
        assert.equal(ok.json.stype, 'sys'); // generic class — not dice/tool
        assert.equal(ok.json.text, 'the lights flicker and die');
        assert.equal((await s.post('say', { room, text: '/sys' })).status, 400);
        // A plain member can't narrate.
        const alice = (await s.get('users')).json.users.find(u => u.handle === 'alice');
        await s.post('members', { room, userId: alice.id });
        await asUser(s, 'alice')(async () => {
            assert.equal((await s.post('say', { room, text: '/sys it is fine actually' })).status, 403);
        });
        // A site admin can — even in a room they don't own, as a member.
        const admin = (await s.get('me')).json;
        const foreign = await asUser(s, 'alice')(async () => {
            const r = (await s.post('rooms', { name: 'Alice room' })).json.id;
            await s.post('members', { room: r, userId: admin.id });
            return r;
        });
        const adm = await s.post('say', { room: foreign, text: '/sys a hush falls over the room' });
        assert.equal(adm.status, 200);
        assert.equal(adm.json.text, 'a hush falls over the room');
        await s.post('rooms/delete', { id: foreign });
        await s.post('rooms/delete', { id: room });
    });
});

describe('message edit and swipes', () => {
    let room, card, llm, variant = 0;
    before(async () => {
        llm = await mockLLM(() => ({ content: `Variant ${++variant}`, reasoning: `thinking ${variant}` }));
        const pid = (await s.post('profiles', { name: 'Mock', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        // Pin it active — earlier describes may have created a profile first.
        await s.post('profiles/activate', { id: pid });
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
        assert.ok(JSON.parse(req.body).messages.at(-1).content.endsWith('Kira:'));

        // The regen's sys lines fold into the new variant's payload — and
        // the original pass's into variant 0 — so nothing is stranded at
        // the tail after the reply they belong to.
        const sw = JSON.parse(s2.json.swipes);
        assert.equal(sw[0].t, original);
        assert.match(sw[0].s?.[0] || '', /Kira → thinking →/);
        assert.equal(sw[1].t, s2.json.text);
        assert.match(sw[1].s?.[0] || '', /Kira → thinking →/);
        assert.notEqual(sw[0].s[0], sw[1].s[0]);
        const tail = (await s.get(`room?id=${room}`)).json.messages;
        assert.ok(!tail.some(m => (m.text || '').startsWith('Kira → ')));

        // Back to the first variant — a lookup, not a generation.
        llm.requests.length = 0;
        const back = await s.post('messages/swipe', { id: mid, dir: -1 });
        assert.equal(back.json.swipe_idx, 0);
        assert.equal(back.json.text, original);
        assert.equal(llm.requests.length, 0);
        assert.equal((await s.post('messages/swipe', { id: mid, dir: -1 })).status, 400);
    });

    test('swipe with chain:true regens the AI replies that follow', async () => {
        const r2 = (await s.post('rooms', { name: 'Swipe chain' })).json.id;
        const vesper = (await s.post('cards', { name: 'Vesper' })).json.id;
        try {
            await s.post('members', { room: r2, cardId: card });
            await s.post('members', { room: r2, cardId: vesper });
            await s.post('say', { room: r2, text: 'chain me' });
            const first = (await s.post('generate', { room: r2, card })).json;
            await s.post('generate', { room: r2, card: vesper });
            // A human line ends the run — replies past it must not regen.
            await s.post('say', { room: r2, text: 'human tail' });
            await s.post('generate', { room: r2, card });

            const before = llm.requests.length;
            const sw = await s.post('messages/swipe', { id: first.id, dir: 1, chain: true });
            assert.equal(sw.status, 200);
            assert.equal(sw.json.swipe_idx, 1);
            const tail = await until(async () => {
                const ai = (await s.get(`room?id=${r2}`)).json.messages.filter(m => m.kind === 'ai');
                return ai.length === 3 && ai.slice(0, 2).every(m => (m.swipes ? JSON.parse(m.swipes).length : 0) === 2) ? ai : null;
            }, 'chain regen variants');
            assert.equal(tail[2].swipes || null, null); // past the human break — untouched
            // Vesper regenerated after Kira, against the swiped variant.
            const gens = llm.requests.slice(before).filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
            assert.equal(gens.length, 2);
            assert.deepEqual(gens.map(g => g.messages.at(-1).content.split('\n\n').at(-1)), ['Kira:', 'Vesper:']);
        } finally {
            await s.post('rooms/delete', { id: r2 });
            await s.post('cards/delete', { id: vesper });
        }
    });

    test('editing a swiped message updates the active variant', async () => {
        const gen = await s.post('generate', { room, card });
        await s.post('messages/swipe', { id: gen.json.id, dir: 1 });
        const r = await s.post('messages/update', { id: gen.json.id, text: 'hand-tuned reply' });
        assert.equal(r.json.swipe_idx, 1);
        assert.equal(JSON.parse(r.json.swipes)[1].t, 'hand-tuned reply');
        const stored = (await s.get(`room?id=${room}`)).json.messages.find(m => m.id === gen.json.id);
        assert.equal(stored.text, 'hand-tuned reply');
    });

    test('generate brackets the reply with typing on/off events', async () => {
        const st = await openStream(s, room);
        await s.post('generate', { room, card });
        const buf = await st.readFor('"off":1', 'typing off');
        const on = buf.indexOf('"type":"typing"'), msgAt = buf.indexOf('"type":"message"'), off = buf.indexOf('"off":1');
        assert.ok(on > -1 && msgAt > on && off > msgAt, 'typing on → message → typing off');
        await st.cancel();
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

    test('messages?around= windows on a deep hit and flags hasNewer', async () => {
        // Room 1 has 100+ messages by now — jump ~90 back from the tail.
        const latest = (await s.get('room?id=1')).json.messages;
        const mid = latest[10].id;
        const w = (await s.get(`messages?room=1&around=${mid}&n=10`)).json;
        const idx = w.messages.findIndex(m => m.id === mid);
        assert.ok(idx >= 0);
        // ~70% back / ~30% forward around the hit, and the live tail is
        // flagged missing so the client can offer "back to latest".
        assert.ok(w.messages.at(-1).id > mid);
        assert.equal(w.hasNewer, true);
        assert.equal(typeof w.hasMore, 'boolean');
        // At the actual tail there's nothing newer — no flag.
        const atEnd = (await s.get(`messages?room=1&around=${latest.at(-1).id}&n=10`)).json;
        assert.equal(atEnd.hasNewer, false);
    });

    test('messages/search finds text newest-first, member-gated, ≥2 chars', async () => {
        await s.post('say', { room: 1, text: 'unique-search-needle alpha' });
        await s.post('say', { room: 1, text: 'unique-search-needle beta' });
        const r = await s.get('messages/search?room=1&q=needle');
        assert.equal(r.status, 200);
        const hits = r.json.hits;
        assert.ok(hits.length >= 2);
        const ids = hits.map(h => h.id);
        assert.deepEqual(ids, [...ids].sort((a, b) => b - a)); // newest first
        assert.equal(hits[0].text, 'unique-search-needle beta');
        assert.ok(hits[0].name); // sender label rides along
        // Case-insensitive; <2 chars is a no-op.
        assert.ok((await s.get('messages/search?room=1&q=NEEDLE')).json.hits.length >= 2);
        assert.equal((await s.get('messages/search?room=1&q=x')).json.hits.length, 0);
        // Non-member gets nothing.
        const handle = 'findstranger' + Date.now();
        await s.post('register', { handle, password: 'pw123456' });
        const token = (await s.post('login', { handle, password: 'pw123456' })).json.token;
        const g = await fetch(s.base + '/api/messages/search?room=1&q=needle', { headers: { Cookie: 'mp_token=' + token } });
        assert.equal(g.status, 403);
    });
});
