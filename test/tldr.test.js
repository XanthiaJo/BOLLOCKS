// Catch-up recaps (TLDR): a subscribed user opening a room gets a system
// line summarizing what they missed — since they last spoke, incremental
// via the stored watermark.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, tmp, mockLLM, until, asUser } from './helpers.js';

let s, ext, room, profId, kiraId;
const msgs = async () => (await s.get(`room?id=${room}`)).json.messages;

before(async () => {
    s = await boot(tmp('data'));
    ext = await mockLLM('You missed the dice win and the tin moved.');
    await s.login('admin');
    profId = (await s.post('profiles', { name: 'Cheap', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
    room = (await s.post('rooms', { name: 'TLDR room' })).json.id;
    kiraId = (await s.post('cards', { name: 'Kira' })).json.id;
    await s.post('members', { room, cardId: kiraId });
});
after(async () => { await s.stop(); await ext.close(); });

describe('catch-up recaps (tldr)', () => {

    test('subscription, firing on room open, and the incremental watermark', async () => {
        assert.equal((await s.post('tldr', { room, profileId: profId, len: 'short', minMsgs: 1 })).status, 200);
        await s.post('say', { room, cardId: kiraId, text: 'Wren moved the tin again.' });
        await s.get(`room?id=${room}`); // opening the room fires the pass
        const recap = await until(async () => (await msgs()).find(x => x.text?.includes('Catch-up for')) || null, 'recap line');
        assert.match(recap.text, /Catch-up for admin — You missed the dice win/);
        assert.equal(recap.cards_id_fk, null); // a system line
        assert.equal(recap.stype, 'tldr'); // classified for the chat-page sys toggles
        const req = JSON.parse(ext.requests.at(-1).body);
        assert.match(req.messages.at(-1).content, /moved the tin/);
        assert.match(req.messages[0].content, /catch-up recaps/);
        assert.equal(req.max_tokens, 2048); // default sub = no own cap — the connection's ceiling fills it

        // Second open with nothing missed: no second call, no second line.
        const n = ext.requests.length;
        await s.get(`room?id=${room}`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(ext.requests.length, n);

        // A later missed line re-fires — the span excludes the old recap.
        await s.post('say', { room, cardId: kiraId, text: 'Then the kettle boiled.' });
        await s.get(`room?id=${room}`);
        await until(() => ext.requests.length > n || null, 'second recap');
        const req2 = JSON.parse(ext.requests.at(-1).body);
        assert.match(req2.messages.at(-1).content, /kettle boiled/);
        assert.doesNotMatch(req2.messages.at(-1).content, /Catch-up for/);
    });

    test('a catch-up line is visible only to the subscriber', async () => {
        // Seat alice's persona — she's a member but not the subscriber.
        const aliceId = (await s.get('users')).json.users.find(u => u.handle === 'alice').id;
        await s.post('members', { room, userId: aliceId });
        const said = (await s.post('say', { room, cardId: kiraId, text: 'the cellar door creaked open' })).json;
        const n = ext.requests.length;
        await s.get(`room?id=${room}`);
        await until(() => ext.requests.length > n || null, 'targeted recap call');
        const recap = await until(async () => (await msgs()).find(x => x.for_users_id_fk) || null, 'targeted recap');
        assert.match(recap.text, /Catch-up for admin/);
        assert.equal(recap.for_users_id_fk, (await s.get('me')).json.id); // admin's id

        await asUser(s, 'alice')(async () => {
            // Her room view and unread counts never see it.
            const view = (await s.get(`room?id=${room}`)).json.messages;
            assert.ok(view.length, 'alice sees the room');
            assert.ok(!view.some(m => m.for_users_id_fk), 'no targeted lines leak');
            const un = (await s.post('rooms/unread', { seen: { [room]: said.id } })).json;
            assert.equal(un.rooms[room] || 0, 0, 'targeted line is not unread for others');
        });

        // Generation history excludes it too — it's meta for a human's eyes.
        const g = ext.requests.length;
        await s.post('generate', { room, card: kiraId });
        await until(() => ext.requests.length > g || null, 'generate call');
        assert.ok(!JSON.parse(ext.requests.at(-1).body).messages.some(m => /Catch-up for/.test(m.content)));
    });

    test('the span starts at the user\'s own last line, not the subscription', async () => {
        const r2 = (await s.post('rooms', { name: 'Spoke room' })).json.id;
        const card = (await s.post('cards', { name: 'Self' })).json.id;
        await s.post('persona', { cardId: card });
        await s.post('members', { room: r2, cardId: card });
        assert.equal((await s.post('tldr', { room: r2, profileId: profId, len: 'brief', maxTokens: 90, minMsgs: 1 })).status, 200);
        await s.post('say', { room: r2, text: 'I was here first.' });      // persona line
        await s.post('members', { room: r2, cardId: kiraId });
        await s.post('say', { room: r2, cardId: kiraId, text: 'Welcome back.' });   // missed
        await s.post('say', { room: r2, cardId: kiraId, text: 'The tin is gone.' }); // missed
        const n = ext.requests.length;
        await s.get(`room?id=${r2}`);
        await until(() => ext.requests.length > n || null, 'recap call');
        const req = JSON.parse(ext.requests.at(-1).body);
        assert.doesNotMatch(req.messages.at(-1).content, /I was here first/);
        assert.match(req.messages.at(-1).content, /tin is gone/);
        assert.equal(req.max_tokens, 90); // the subscription's own token cap
        assert.match(req.messages[0].content, /one sentence/); // 'brief' sets the prose shape
        await s.post('rooms/delete', { id: r2 });
        await s.post('persona', {}); // unpersona so later suites see none
        await s.post('cards/delete', { id: card });
    });

    test('a busy span recaps the whole tail — no silent drop past a cap', async () => {
        const r4 = (await s.post('rooms', { name: 'Busy room' })).json.id;
        await s.post('members', { room: r4, cardId: kiraId });
        await s.post('tldr', { room: r4, profileId: profId, len: 'detailed' });
        for (let i = 1; i <= 80; i++)
            await s.post('say', { room: r4, cardId: kiraId, text: `beat ${i} happened` });
        const n = ext.requests.length;
        await s.get(`room?id=${r4}`);
        await until(() => ext.requests.length > n || null, 'busy recap');
        const req = JSON.parse(ext.requests.at(-1).body);
        assert.match(req.messages.at(-1).content, /beat 1 happened/);
        assert.match(req.messages.at(-1).content, /beat 80 happened/);
        await s.post('rooms/delete', { id: r4 });
    });

    test('image captions reach the recap — sys=1 but real content', async () => {
        const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const r5 = (await s.post('rooms', { name: 'Image room' })).json.id;
        await s.post('members', { room: r5, cardId: kiraId });
        await s.post('tools/image', { worker: profId }); // caption worker → same mock
        await s.post('tldr', { room: r5, profileId: profId, len: 'short', minMsgs: 1 });
        const up = await s.post('msgimg', { room: r5, img_b64: PNG, ext: 'png' });
        await s.post('say', { room: r5, cardId: kiraId, text: 'look at this', image: up.json.file });
        // The caption lands async — poll /messages (room?id= would fire tldr early).
        const mlist = async () => (await s.get(`messages?room=${r5}`)).json.messages;
        await until(async () => (await mlist()).find(x => x.text?.startsWith('image →')) || null, 'caption line');
        const n = ext.requests.length;
        await s.get(`room?id=${r5}`);
        await until(() => ext.requests.length > n || null, 'image recap');
        const req = JSON.parse(ext.requests.at(-1).body);
        assert.match(req.messages.at(-1).content, /image →/);
        await s.post('rooms/delete', { id: r5 });
    });

    test('subscribing mid-history does not recap the past; delete unsubscribes', async () => {
        const r3 = (await s.post('rooms', { name: 'Late join' })).json.id;
        await s.post('members', { room: r3, cardId: kiraId });
        await s.post('say', { room: r3, cardId: kiraId, text: 'Ancient history nobody missed.' });
        await s.post('tldr', { room: r3, profileId: profId, len: 'short', minMsgs: 1 });
        const n = ext.requests.length;
        await s.get(`room?id=${r3}`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(ext.requests.length, n); // watermark was set at subscribe
        await s.post('tldr/delete', { room: r3 });
        await s.post('say', { room: r3, cardId: kiraId, text: 'News after unsubscribing.' });
        await s.get(`room?id=${r3}`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(ext.requests.length, n);
        await s.post('rooms/delete', { id: r3 });
    });

    test('min missed lines gates the recap — small gaps stay silent', async () => {
        const r5 = (await s.post('rooms', { name: 'Threshold room' })).json.id;
        await s.post('members', { room: r5, cardId: kiraId });
        // Default is 6 — two missed lines shouldn't be worth a recap.
        assert.equal((await s.post('tldr', { room: r5, profileId: profId, len: 'short' })).status, 200);
        assert.equal((await s.get('tldr')).json.subs.find(x => x.room === r5).minMsgs, 6);
        for (const t of ['one.', 'two.']) await s.post('say', { room: r5, cardId: kiraId, text: t });
        const n = ext.requests.length;
        await s.get(`room?id=${r5}`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(ext.requests.length, n); // under threshold — silent
        for (const t of ['three.', 'four.', 'five.', 'six.']) await s.post('say', { room: r5, cardId: kiraId, text: t });
        await s.get(`room?id=${r5}`);
        await until(() => ext.requests.length > n || null, 'threshold recap');
        const req = JSON.parse(ext.requests.at(-1).body);
        assert.match(req.messages.at(-1).content, /six\./);
        await s.post('rooms/delete', { id: r5 });
    });

    test('the bullets preset asks for bullet points', async () => {
        const r6 = (await s.post('rooms', { name: 'Bullets room' })).json.id;
        await s.post('members', { room: r6, cardId: kiraId });
        await s.post('tldr', { room: r6, profileId: profId, len: 'bullets', minMsgs: 1 });
        await s.post('say', { room: r6, cardId: kiraId, text: 'Something happened.' });
        const n = ext.requests.length;
        await s.get(`room?id=${r6}`);
        await until(() => ext.requests.length > n || null, 'bullets recap');
        const req = JSON.parse(ext.requests.at(-1).body);
        assert.match(req.messages[0].content, /at most five bullet points/);
        assert.match(req.messages[0].content, /merging related happenings/);
        await s.post('rooms/delete', { id: r6 });
    });

    test('an unknown or foreign profile refuses, a cleared profile disables', async () => {
        const r4 = (await s.post('rooms', { name: 'Guard room' })).json.id;
        assert.equal((await s.post('tldr', { room: r4, profileId: 99999, len: 'short' })).status, 403);
        assert.equal((await s.post('tldr', { room: r4, profileId: null, len: 'short' })).status, 200);
        await s.post('members', { room: r4, cardId: kiraId });
        await s.post('say', { room: r4, cardId: kiraId, text: 'Missed this too.' });
        const n = ext.requests.length;
        await s.get(`room?id=${r4}`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(ext.requests.length, n); // sub exists but no connection = off
        await s.post('rooms/delete', { id: r4 });
    });
});
