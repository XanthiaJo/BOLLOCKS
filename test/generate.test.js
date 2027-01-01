// Generation: the full LLM loop against a mock OpenAI-compatible endpoint —
// prompt assembly, reply parsing + speaker-tag stripping, genstats, and the
// ai_trigger policies that fire replies after a say.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, tmp, asUser, mockLLM, until, openStream } from './helpers.js';

const FAKE_ACP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-acp-agent.js');

let s;
let llm;
let dataDir;
const asKarima = fn => asUser(s, 'alice')(fn);
before(async () => {
    dataDir = tmp('data');
    s = await boot(dataDir);
    llm = await mockLLM('Kira: Mock reply!');
    await s.login('admin');
    // Point admin' active profile at the mock.
    await s.post('profiles', { name: 'Mock', apiUrl: `${llm.url}/v1`, model: 'mock-7b', key: 'secret' });
});
after(async () => { await s.stop(); await llm.close(); });

describe('generation (mock LLM)', () => {
    let room, card;
    before(async () => {
        room = (await s.post('rooms', { name: 'Gen room' })).json.id;
        card = (await s.post('cards', { name: 'Kira', description: 'Kira is {{char}}.' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'Hi Kira' });
        // Trigger-gating assertions need the recency grace off — a fresh
        // memory would otherwise inject as one of the newest mem_recent.
        const gp = (await s.post('memprofiles', { name: 'GateOff', recent: 0 })).json.id;
        await s.post('room/memsettings', { room, memProfile: gp });
    });
    after(async () => {
        await s.post('rooms/delete', { id: room });
        await s.post('cards/delete', { id: card });
    });

    test('/api/generate posts an assembled prompt and stores the reply', async () => {
        llm.requests.length = 0;
        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        assert.equal(r.json.kind, 'ai');
        assert.equal(r.json.text, 'Mock reply!'); // leading "Kira:" tag stripped
        assert.equal(r.json.name, 'Kira');

        // The mock saw the real request — assert on prompt assembly.
        const req = JSON.parse(llm.requests.find(r => r.url.endsWith('/chat/completions')).body);
        assert.equal(req.messages[0].role, 'system');
        assert.match(req.messages[0].content, /Kira is Kira/); // {{char}} substituted
        assert.ok(req.messages.at(-1).content.endsWith('Kira:')); // trailing speaker nudge (steer line above)
        const stats = (await s.get(`genstats?room=${room}`)).json.stats;
        assert.equal(stats.card, 'Kira');
        assert.equal(stats.prompt_tokens, 42);

        // And it's persisted to prompt_logs for post-hoc inspection.
        const logs = (await s.get(`promptlog?room=${room}`)).json.logs;
        assert.equal(logs[0].kind, 'reply');
        assert.equal(logs[0].cards_id_fk, card);
        assert.equal(logs[0].response, 'Kira: Mock reply!'); // raw model output, before tag-strip
        assert.equal(logs[0].prompt_tokens, 42);
        assert.ok(logs[0].request.messages.at(-1).content.endsWith('Kira:'));
    });

    test('thinking-model usage splits reasoning tokens into the log + genstats', async () => {
        const think = await mockLLM({ content: 'Kira: thought it through.',
            usage: { prompt_tokens: 42, completion_tokens: 203,
                completion_tokens_details: { reasoning_tokens: 190 } } });
        const prof = (await s.post('profiles', { name: 'ThinkMock', apiUrl: `${think.url}/v1`, model: 'mock-7b' })).json.id;
        try {
            await s.post('cards/update', { id: card, profileId: prof });
            await s.post('generate', { room, card });
            const logs = (await s.get(`promptlog?room=${room}`)).json.logs;
            assert.equal(logs[0].kind, 'reply');
            assert.equal(logs[0].completion_tokens, 203);
            assert.equal(logs[0].reasoning_tokens, 190);
            const stats = (await s.get(`genstats?room=${room}`)).json.stats;
            assert.equal(stats.reasoning_tokens, 190);
        } finally {
            await s.post('cards/update', { id: card, profileId: null });
            await s.post('profiles/delete', { id: prof });
            await think.close();
        }
    });

    test('reply failures log warn rows — http, api-error body, empty', async () => {
        let n = 0;
        const fail = await mockLLM(() => {
            n++;
            if (n === 1) return { status: 500, error: { message: 'model requires reasoning to be enabled' } };
            if (n === 2) return { error: { message: 'upstream overloaded' } };
            return { content: '' };
        });
        const prof = (await s.post('profiles', { name: 'FailMock', apiUrl: `${fail.url}/v1`, model: 'mock-7b' })).json.id;
        try {
            await s.post('cards/update', { id: card, profileId: prof });
            for (const want of ['http 500', 'api error', 'empty']) {
                const r = await s.post('generate', { room, card });
                assert.equal(r.status, 500, 'generate surfaces the failure');
                const logs = (await s.get(`promptlog?room=${room}`)).json.logs;
                assert.equal(logs[0].kind, 'reply');
                assert.equal(logs[0].warn, want);
            }
            const logs = (await s.get(`promptlog?room=${room}`)).json.logs;
            // The empty case logs two rows now — the re-ask warns first.
            assert.equal(logs[0].warn, 'empty');
            assert.equal(logs[1].warn, 'empty — retrying');
            assert.match(logs[2].response, /upstream overloaded/);
            assert.match(logs[3].response, /reasoning/);
        } finally {
            await s.post('cards/update', { id: card, profileId: null });
            await s.post('profiles/delete', { id: prof });
            await fail.close();
        }
    });

    test('the roster tags the room persona as the human player + addressee hint', async () => {
        // The owner's persona is auto-seated on room create — Kira should
        // see it in the cast, marked as the human.
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const sys = JSON.parse(llm.requests.at(-1).body).messages[0].content;
        assert.match(sys, /Also present in the scene:\n[^\n]*'s persona — the human player/);
        assert.match(sys, /'you' usually means the previous addressee/);
    });

    test('a human pivot steers the reply nudge to the new subject', async () => {
        // Two jigsaw lines, then a shoulder line sharing no topical word
        // with the run before it — the nudge must name the subject change.
        await s.post('say', { room, text: 'the jigsaw is half finished on the table' });
        await s.post('say', { room, text: 'still hunting the edge pieces for the jigsaw' });
        llm.requests.length = 0;
        await s.post('say', { room, text: 'my shoulder has been killing me all week' });
        await s.post('generate', { room, card });
        const nudge = JSON.parse(llm.requests.at(-1).body).messages.at(-1).content;
        assert.match(nudge, /changed the subject/);
        // A line that stays on-topic gets the plain anchor instead.
        llm.requests.length = 0;
        await s.post('say', { room, text: 'shoulder or not I found another jigsaw edge piece' });
        await s.post('generate', { room, card });
        const nudge2 = JSON.parse(llm.requests.at(-1).body).messages.at(-1).content;
        assert.match(nudge2, /Answer admin's latest line/);
        assert.ok(!/changed the subject/.test(nudge2));
        // And the standing clause lives in the system prompt.
        const sys = JSON.parse(llm.requests.at(-1).body).messages[0].content;
        assert.match(sys, /human player leads the conversation/i);
    });

    test('prompt_logs keeps the newest 500 per room; promptlog n reaches back to 500', async () => {
        // Seed old rows straight into the server's DB � next server-side
        // logPrompt insert runs the retention trim.
        const ldb = new DatabaseSync(path.join(dataDir, 'app.db'));
        ldb.exec('PRAGMA busy_timeout=5000');
        const ins = ldb.prepare("INSERT INTO prompt_logs (rooms_id_fk,kind,request,response) VALUES (?,?,?,?)");
        for (let i = 0; i < 505; i++) ins.run(room, 'sweep', '{}', `stale ${i}`);
        ldb.close();
        await s.post('generate', { room, card });
        const all = (await s.get(`promptlog?room=${room}&n=9999`)).json.logs;
        assert.equal(all.length, 500); // capped, not 506
        assert.equal(all[0].kind, 'reply'); // newest kept
        assert.ok(!all.some(l => l.response === 'stale 0')); // oldest trimmed
        const page = (await s.get(`promptlog?room=${room}&n=200`)).json.logs;
        assert.equal(page.length, 200); // deep fetch works past the old 100 cap
        const dflt = (await s.get(`promptlog?room=${room}`)).json.logs;
        assert.equal(dflt.length, 25); // the page default is unchanged
    });

    test('replies drop lines the model wrote for other room members', async () => {
        const ext = await mockLLM('The pork is fine.\nBuddy: *watches the fan.*\nAs Buddy says, hush.\nBud: *waves.*\n\nBuddy: *stretches.*');
        try {
            const profId = (await s.post('profiles', { name: 'Strip', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const buddy = (await s.post('cards', { name: 'Buddy', nicknames: 'Bud' })).json.id;
            const rack = (await s.post('cards', { name: 'Rack', profileId: profId })).json.id;
            const r2 = (await s.post('rooms', { name: 'Strip room' })).json.id;
            await s.post('members', { room: r2, cardId: buddy });
            await s.post('members', { room: r2, cardId: rack });
            const g = await s.post('generate', { room: r2, card: rack });
            assert.equal(g.status, 200);
            // "Buddy:" line-starts are the model speaking for him — dropped;
            // the mid-line mention stays.
            assert.equal(g.json.text, 'The pork is fine.\nAs Buddy says, hush.');
            await s.post('rooms/delete', { id: r2 });
            await s.post('cards/delete', { id: rack });
            await s.post('cards/delete', { id: buddy });
        } finally { await ext.close(); }
    });

    test('replies strip leaked reasoning tags', async () => {
        const ext = await mockLLM('</mm:think>*fans spin up.*\n<think>still thinking</think>done.');
        try {
            const profId = (await s.post('profiles', { name: 'Think', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const rack = (await s.post('cards', { name: 'Rack', profileId: profId })).json.id;
            const r2 = (await s.post('rooms', { name: 'Think room' })).json.id;
            await s.post('members', { room: r2, cardId: rack });
            const g = await s.post('generate', { room: r2, card: rack });
            assert.equal(g.status, 200);
            assert.equal(g.json.text, '*fans spin up.*\ndone.');
            await s.post('rooms/delete', { id: r2 });
            await s.post('cards/delete', { id: rack });
        } finally { await ext.close(); }
    });

    test('reasoning surfaces as a thinking sys line — provider field + leaked tags', async () => {
        const ext = await mockLLM({ content: '<think>mulling the kettle</think>The kettle boiled.', reasoning: 'structured pondering' });
        try {
            const profId = (await s.post('profiles', { name: 'Think2', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const rack = (await s.post('cards', { name: 'Rack', profileId: profId })).json.id;
            const r2 = (await s.post('rooms', { name: 'Think2 room' })).json.id;
            await s.post('members', { room: r2, cardId: rack });
            const g = await s.post('generate', { room: r2, card: rack });
            assert.equal(g.json.text, 'The kettle boiled.'); // think-tag still stripped from the reply
            const msgs = (await s.get(`room?id=${r2}`)).json.messages;
            const think = msgs.find(m => m.stype === 'thinking');
            assert.ok(think, 'no thinking sys line posted');
            assert.match(think.text, /Rack → thinking → /);
            assert.match(think.text, /structured pondering/);
            assert.match(think.text, /mulling the kettle/);
            await s.post('rooms/delete', { id: r2 });
            await s.post('cards/delete', { id: rack });
        } finally { await ext.close(); }
    });

    test('memory triggers phrase-match whole comma-separated keywords', async () => {
        const mem = (await s.post('memories', { room, content: 'SECRET PHRASE FACT', type: 'fact', triggers: 'dr pepper' })).json.id;
        const sysOf = async () => {
            llm.requests.length = 0;
            await s.post('generate', { room, card });
            return JSON.parse(llm.requests.at(-1).body).messages[0].content;
        };
        await s.post('say', { room, text: 'pass the pepper please' });
        assert.ok(!(await sysOf()).includes('SECRET PHRASE FACT')); // one word of the phrase doesn't fire it
        await s.post('say', { room, text: 'cracking open a dr pepper' });
        assert.ok((await sysOf()).includes('SECRET PHRASE FACT'));
        await s.post('memories/delete', { id: mem });
    });

    test('memory triggers match whole words inside the recent scan window', async () => {
        const mem = (await s.post('memories', { room, content: 'KING FACT', type: 'fact', triggers: 'king' })).json.id;
        const sysOf = async () => {
            llm.requests.length = 0;
            await s.post('generate', { room, card });
            return JSON.parse(llm.requests.at(-1).body).messages[0].content;
        };
        // Substring inside another word ("looking") must not fire.
        await s.post('say', { room, text: 'I am looking at the door' });
        assert.ok(!(await sysOf()).includes('KING FACT'));
        // Whole-word plural fires…
        await s.post('say', { room, text: 'long live the kings' });
        assert.ok((await sysOf()).includes('KING FACT'));
        // …and still fires a few messages back — the scan window is the
        // recent tail (~10 lines), not just the last few lines…
        for (let i = 0; i < 5; i++) await s.post('say', { room, text: 'unrelated chatter ' + i });
        assert.ok((await sysOf()).includes('KING FACT'));
        // …but a trigger that falls out of the window stops firing — a
        // dead topic shouldn't keep evoking its memories.
        for (let i = 0; i < 11; i++) await s.post('say', { room, text: 'more chatter ' + i });
        assert.ok(!(await sysOf()).includes('KING FACT'));
        await s.post('memories/delete', { id: mem });
    });

    test('ambient names and lone keyword hits do not re-evoke memories', async () => {
        // Fresh room — "Kira" has never been SAID here, she's just seated.
        const mroom = (await s.post('rooms', { name: 'Ambient room' })).json.id;
        await s.post('members', { room: mroom, cardId: card });
        const gp = (await s.post('memprofiles', { name: 'GateOffA', recent: 0 })).json.id;
        await s.post('room/memsettings', { room: mroom, memProfile: gp });
        await s.post('say', { room: mroom, text: 'just ambient chatter' });
        const sysOf = async () => {
            llm.requests.length = 0;
            await s.post('generate', { room: mroom, card });
            return JSON.parse(llm.requests.at(-1).body).messages[0].content;
        };
        try {
            // The replying card's own name used to sit in the trigger
            // haystack — every Kira reply fired every kira-keyed memory.
            const own = (await s.post('memories', { room: mroom, content: 'OWN NAME FACT', type: 'fact', triggers: 'kira' })).json.id;
            // Speaker names rode the haystack via "name: text" prefixes —
            // 'admin' is never said in content, only ever the prefix.
            const pre = (await s.post('memories', { room: mroom, content: 'PREFIX NAME FACT', type: 'fact', triggers: 'admin' })).json.id;
            // Multi-keyword memories need ≥2 distinct content hits.
            const two = (await s.post('memories', { room: mroom, content: 'TWO HIT FACT', type: 'fact', triggers: 'flapjack, tin roof' })).json.id;
            let sys = await sysOf();
            assert.ok(!sys.includes('OWN NAME FACT'), 'own-card name alone must not fire');
            assert.ok(!sys.includes('PREFIX NAME FACT'), 'speaker prefix alone must not fire');
            await s.post('say', { room: mroom, text: 'where did the flapjack go' });
            sys = await sysOf();
            assert.ok(!sys.includes('TWO HIT FACT'), 'a lone keyword hit must not fire');
            await s.post('say', { room: mroom, text: 'the flapjack hid under the tin roof, and kira saw it' });
            sys = await sysOf();
            assert.ok(sys.includes('TWO HIT FACT'), 'two distinct hits fire');
            assert.ok(sys.includes('OWN NAME FACT'), 'a name in actual content fires');
            await s.post('memories/delete', { id: own });
            await s.post('memories/delete', { id: pre });
            await s.post('memories/delete', { id: two });
        } finally { await s.post('rooms/delete', { id: mroom }); }
    });

    test('profile prompt_order reorders the system prompt', async () => {
        const mps = (await s.get('promptprofiles')).json;
        assert.equal(mps.promptBlocks.length, 15);
        const prof = mps.profiles[0];
        // 'history' stays last so the reversed sections still land in system.
        const rev = mps.promptBlocks.map(b => b.key).filter(k => k !== 'history').reverse().concat('history');
        await s.post('promptprofiles/update', { id: prof.prompt_profiles_id_pk, name: prof.name, order: rev });
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const sys = JSON.parse(llm.requests.at(-1).body).messages[0].content;
        // Reversed: instructions first, the main-prompt fallback last.
        assert.match(sys, /^You are Kira and ONLY Kira/);
        assert.ok(sys.indexOf('You are Kira and ONLY') < sys.indexOf('Description:\nKira is Kira'));
        await s.post('promptprofiles/update', { id: prof.prompt_profiles_id_pk, name: prof.name, order: null });
    });

    test('include_time injects a current-time block below history', async () => {
        const mps = (await s.get('promptprofiles')).json;
        const prof = mps.profiles[0];
        await s.post('promptprofiles/update', { id: prof.prompt_profiles_id_pk, name: prof.name, order: null, includeTime: 1 });
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const msgs = JSON.parse(llm.requests.at(-1).body).messages;
        assert.equal(msgs.at(-2).role, 'system'); // below 'history', before the nudge
        assert.match(msgs.at(-2).content, /It is now \w+,? \d+ \w+ \d{4}, \d{2}:\d{2}/);
        assert.match(msgs.at(-2).content, /Last message: just now\./);
        await s.post('promptprofiles/update', { id: prof.prompt_profiles_id_pk, name: prof.name, order: null, includeTime: 0 });
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const msgs2 = JSON.parse(llm.requests.at(-1).body).messages;
        assert.doesNotMatch(msgs2.at(-2).content, /It is now \w+.*\d{2}:\d{2}/);
    });

    test("prompt_order injects sections below 'history' after the chat", async () => {
        const mps = (await s.get('promptprofiles')).json;
        const prof = mps.profiles[0];
        const keys = mps.promptBlocks.map(b => b.key);
        const order = keys.filter(k => k !== 'instructions' && k !== 'history').concat('history', 'instructions');
        await s.post('promptprofiles/update', { id: prof.prompt_profiles_id_pk, name: prof.name, order });
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const msgs = JSON.parse(llm.requests.at(-1).body).messages;
        assert.doesNotMatch(msgs[0].content, /ONLY Kira/); // instructions left the system prompt
        assert.equal(msgs.at(-2).role, 'system');          // appended after history…
        assert.match(msgs.at(-2).content, /You are Kira and ONLY Kira/);
        assert.ok(msgs.at(-1).content.endsWith('Kira:'));  // …and before the nudge
        await s.post('promptprofiles/update', { id: prof.prompt_profiles_id_pk, name: prof.name, order: null });
    });

    test('prompt_order missing keys slot into canonical position', async () => {
        const mps = (await s.get('promptprofiles')).json;
        const prof = mps.profiles[0];
        // Stored order without 'description' (e.g. saved before the block
        // existed) must not dump it after 'history' — it goes back where
        // PROMPT_BLOCKS places it, inside the system prompt.
        const order = mps.promptBlocks.map(b => b.key).filter(k => k !== 'description');
        await s.post('promptprofiles/update', { id: prof.prompt_profiles_id_pk, name: prof.name, order });
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const msgs = JSON.parse(llm.requests.at(-1).body).messages;
        assert.match(msgs[0].content, /Description:\nKira is Kira/);
        const postSys = msgs.filter((m, i) => i > 0 && m.role === 'system');
        for (const m of postSys) assert.doesNotMatch(m.content, /Kira is Kira/);
        await s.post('promptprofiles/update', { id: prof.prompt_profiles_id_pk, name: prof.name, order: null });
    });

    test('generate with no AI member 404s; no connection surfaces a 500', async () => {
        const humansOnly = (await s.post('rooms', { name: 'Humans only' })).json.id; // new rooms seat only the owner persona
        assert.equal((await s.post('generate', { room: humansOnly })).status, 404);
        await asKarima(async () => { // alice has no api profile
            const kroom = (await s.post('rooms', { name: 'K room' })).json.id;
            const kcard = (await s.post('cards', { name: 'Solo' })).json.id;
            await s.post('members', { room: kroom, cardId: kcard });
            const r = await s.post('generate', { room: kroom, card: kcard });
            assert.equal(r.status, 500);
            assert.match(r.json.error, /no API connection/);
        });
    });

    test("trigger 'all' fires AI replies after a say", async () => {
        await s.post('room/trigger', { room, mode: 'all' });
        await s.post('members/talkativeness', { room, cardId: card, value: 100 });
        const before = (await s.get(`room?id=${room}`)).json.messages.length;
        await s.post('say', { room, text: 'anyone there?' });
        const msgs = await until(async () => {
            const m = (await s.get(`room?id=${room}`)).json.messages;
            return m.length === before + 2 ? m : null;
        }, 'auto AI reply');
        assert.equal(msgs.at(-1).kind, 'ai');
        assert.equal(msgs.at(-1).text, 'Mock reply!');
    });

    test("trigger 'all' still replies when every talkativeness roll fails", async () => {
        await s.post('room/trigger', { room, mode: 'all' });
        await s.post('members/talkativeness', { room, cardId: card, value: 0 }); // roll can never pass
        const before = (await s.get(`room?id=${room}`)).json.messages.length;
        await s.post('say', { room, text: 'is this thing on?' });
        const msgs = await until(async () => {
            const m = (await s.get(`room?id=${room}`)).json.messages;
            return m.length === before + 2 ? m : null;
        }, 'fallback AI reply');
        assert.equal(msgs.at(-1).kind, 'ai');
        await s.post('members/talkativeness', { room, cardId: card, value: 100 });
    });

    test("trigger 'named' fires only when the character is mentioned", async () => {
        await s.post('room/trigger', { room, mode: 'named' });
        const count = async () => (await s.get(`room?id=${room}`)).json.messages.filter(m => m.kind === 'ai').length;
        const n = await count();
        await s.post('say', { room, text: 'nothing addressed' });
        await new Promise(r => setTimeout(r, 300));
        assert.equal(await count(), n); // no reply
        await s.post('say', { room, text: 'hey Kira, ping' });
        await until(async () => (await count()) === n + 1 ? true : null, 'named-trigger reply');
        // Nicknames count as mentions too.
        await s.post('cards/update', { id: card, nicknames: 'Kiki' });
        await s.post('say', { room, text: 'hey Kiki, ping' });
        await until(async () => (await count()) === n + 2 ? true : null, 'nickname-trigger reply');
        await s.post('cards/update', { id: card, nicknames: '' });
        await s.post('room/trigger', { room, mode: 'manual' });
    });

    test("trigger 'all' chains replies — the second AI sees the first reply", async () => {
        // Fresh room so no earlier 'Mock reply!' pollutes the assertion.
        const room2 = (await s.post('rooms', { name: 'Chain room' })).json.id;
        const c2 = (await s.post('cards', { name: 'Moss' })).json.id;
        try {
            await s.post('members', { room: room2, cardId: card });
            await s.post('members', { room: room2, cardId: c2 });
            await s.post('room/trigger', { room: room2, mode: 'all' });
            await s.post('members/talkativeness', { room: room2, cardId: card, value: 100 });
            await s.post('members/talkativeness', { room: room2, cardId: c2, value: 100 });
            llm.requests.length = 0;
            const before = (await s.get(`room?id=${room2}`)).json.messages.length;
            await s.post('say', { room: room2, text: 'hello both' });
            const msgs = await until(async () => {
                const m = (await s.get(`room?id=${room2}`)).json.messages;
                return m.length === before + 3 ? m : null;
            }, 'two chained AI replies');
            assert.equal(msgs.at(-2).kind, 'ai');
            assert.equal(msgs.at(-1).kind, 'ai');
            // Sequential: exactly two completions calls; the first prompt has
            // no prior reply, the second carries the first reply in history.
            const reqs = llm.requests.filter(r => r.url.endsWith('/chat/completions')).map(r => r.body);
            assert.equal(reqs.length, 2);
            assert.ok(!reqs[0].includes('Mock reply!'), 'first prompt has no prior AI reply');
            assert.ok(reqs[1].includes('Mock reply!'), 'second prompt sees the first reply');
        } finally {
            await s.post('rooms/delete', { id: room2 });
            await s.post('cards/delete', { id: c2 });
        }
    });

    test("extraction strips the '(triggers: …)' label — it's not a keyword", async () => {
        const ext = await mockLLM('- [fact] Wren keeps biscuits in the blue tin. (triggers: Biscuits, Tin)');
        try {
            const profId = (await s.post('profiles', { name: 'Extract', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Ext', auto: true, every: 1, triggers: true, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Mem room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const wren = (await s.post('cards', { name: 'Wren', description: 'Wren is a kettle-bodied robot.' })).json.id;
            await s.post('members', { room: mroom, cardId: wren });
            await s.post('say', { room: mroom, text: 'Wren offered me tea.' });
            const mems = await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length ? m : null;
            }, 'smart memory');
            // Extraction sees member card sheets as authoritative context.
            const extReq = JSON.parse(ext.requests.at(-1).body);
            assert.match(extReq.messages.at(-1).content, /Wren is a kettle-bodied robot\./);
            assert.equal(mems[0].triggers, 'biscuits,tin');
            assert.doesNotMatch(mems[0].content, /triggers/i);
            await s.post('rooms/delete', { id: mroom });
            await s.post('cards/delete', { id: wren });
        } finally { await ext.close(); }
    });

    test('extraction skips a bullet identical to a live memory', async () => {
        const ext = await mockLLM('- [fact] Wren keeps biscuits in the blue tin. (triggers: Biscuits, Tin)');
        try {
            const profId = (await s.post('profiles', { name: 'ExtractDup', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ExtDup', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Dup room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren keeps biscuits in the tin.' });
            await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length ? m : null;
            }, 'first smart memory');
            // Second pass retells the same sentence — must not store twice.
            await s.post('say', { room: mroom, text: 'Wren mentioned the biscuits again.' });
            await until(async () => {
                const logs = (await s.get(`promptlog?room=${mroom}`)).json.logs;
                return logs.find(l => l.kind === 'mem' && /skipped a duplicate/.test(l.response || '')) || null;
            }, 'dupe-skip ops row');
            const mems = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
            assert.equal(mems.length, 1);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('extraction skips mechanical system lines but keeps rolls/rulings', async () => {
        const ext = await mockLLM('- [fact] Wren keeps biscuits in the blue tin. (triggers: Biscuits)');
        try {
            const profId = (await s.post('profiles', { name: 'Extract', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Ext', auto: true, every: 1, profileId: profId })).json.id;
            // The seeded room's welcome line is sys=1 — skipped; a roll is
            // sys=2 adjudication — kept.
            const mroom = (await s.get('rooms')).json.rooms.find(r => r.name === 'The House').id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: '/roll 1d20' });
            await s.post('say', { room: mroom, text: 'Wren checked the tin for biscuits.' });
            await until(() => ext.requests.length >= 1 || null, 'extraction call');
            await new Promise(r => setTimeout(r, 500)); // settle a second in-flight pass
            const bodies = ext.requests.map(r => JSON.parse(r.body).messages.at(-1).content).join('\n');
            assert.doesNotMatch(bodies, /Welcome to BOLLOCKS/);
            assert.match(bodies, /rolls 1d20/i);
        } finally { await ext.close(); }
    });

    test('mechanical system lines do not advance the extraction interval', async () => {
        const ext = await mockLLM('- [fact] Wren hums. (triggers: hum)');
        try {
            const profId = (await s.post('profiles', { name: 'Extract2', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Ext2', auto: true, every: 3, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'SysGap room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const ldb = new DatabaseSync(path.join(dataDir, 'app.db'));

            await s.post('say', { room: mroom, text: 'Wren hummed once.' });
            const logs = () => s.get(`promptlog?room=${mroom}`).then(r => r.json.logs || []);
            await until(async () => (await logs()).find(x => x.kind === 'mem-skip') || null, 'waiting mem-skip row');

            // sys=1 echoes between the eligible messages — the raw ID span
            // says 4 arrived, the eligible count says 2 (< every:3).
            ldb.prepare("INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,'web_search → noise',1)").run(mroom);
            ldb.prepare("INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,'web_search → more noise',1)").run(mroom);
            await s.post('say', { room: mroom, text: 'Wren hummed twice.' });
            await new Promise(r => setTimeout(r, 1200)); // settle the in-flight pass
            assert.equal(ext.requests.length, 0, 'sys echoes must not advance the interval');
            // Same-reason skips dedupe to a single waiting row.
            assert.equal((await logs()).filter(x => x.kind === 'mem-skip').length, 1);

            await s.post('say', { room: mroom, text: 'Wren hummed thrice.' });
            await until(() => ext.requests.length >= 1 || null, 'extraction call');
            ldb.close();
        } finally { await ext.close(); }
    });

    test('mem_activity posts extraction/state/sweep notes as mem sys lines', async () => {
        const ext = await mockLLM('- [fact] Wren hums. (triggers: hum)');
        try {
            const profId = (await s.post('profiles', { name: 'Extract3', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Ext3', auto: true, every: 1, activity: true, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'MemNote room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren hummed a tune.' });
            const note = await until(async () =>
                (await s.get(`room?id=${mroom}`)).json.messages.find(m => m.stype === 'mem_extract') || null,
                'mem sys line');
            assert.match(note.text, /^memory → extraction ran/);
            assert.equal(note.kind, 'sys');
        } finally { await ext.close(); }
    });

    test('extract detail level posts the ops text instead of counts', async () => {
        const ext = await mockLLM('- [fact] Wren hums a tune. (triggers: hum)');
        try {
            const profId = (await s.post('profiles', { name: 'ExtractD', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ExtD', auto: true, every: 1, activity: true, actExtract: 'detail', profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'MemDetail room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren hummed a tune.' });
            const note = await until(async () =>
                (await s.get(`room?id=${mroom}`)).json.messages.find(m => m.stype === 'mem_extract' && /extraction \(/.test(m.text)) || null,
                'detailed mem sys line');
            // Says what the pass did, not just that it ran — the stored
            // op carries the memory's content preview.
            assert.match(note.text, /^memory → extraction \(interval\): stored memory \d+ "Wren hums a tune\." \[fact\]/);
            const notes = (await s.get(`room?id=${mroom}`)).json.messages.filter(m => m.stype === 'mem_extract');
            assert.ok(!notes.some(m => /extraction ran/.test(m.text)), 'short form must not also post');
        } finally { await ext.close(); }
    });

    test('legacy activityDetail flag still forces every pass to its top level', async () => {
        const ext = await mockLLM('- [fact] Wren hums a tune. (triggers: hum)');
        try {
            const profId = (await s.post('profiles', { name: 'ExtractL', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ExtL', auto: true, every: 1, activity: true, activityDetail: true, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'MemLegacy room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren hummed a tune.' });
            const note = await until(async () =>
                (await s.get(`room?id=${mroom}`)).json.messages.find(m => m.stype === 'mem_extract' && /extraction \(/.test(m.text)) || null,
                'detailed mem sys line');
            assert.match(note.text, /^memory → extraction \(interval\): stored memory/);
        } finally { await ext.close(); }
    });

    test('a pass level of off mutes it while other passes still post', async () => {
        const ext = await mockLLM(body => body.includes('keyed set')
            ? '{"kettle":"on the stove"}'
            : '- [fact] Wren hums. (triggers: hum)');
        try {
            const profId = (await s.post('profiles', { name: 'LvlOff', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'LvlOff', auto: true, every: 1, activity: true,
                state: 1, stateEvery: 1, actExtract: 'off', actState: 'summary', profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'LvlOff room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren put the kettle on.' });
            const note = await until(async () =>
                (await s.get(`messages?room=${mroom}`)).json.messages.find(m => m.stype === 'mem_state') || null,
                'state sys line');
            assert.match(note.text, /^memory → scene state refreshed \(1 entries\)/);
            // The state note lands after extraction's note would have — its
            // absence by now means the pass is genuinely muted, not slow.
            const msgs = (await s.get(`messages?room=${mroom}`)).json.messages;
            assert.ok(!msgs.some(m => m.stype === 'mem_extract'), 'extract level off must post nothing');
        } finally { await ext.close(); }
    });

    test('state diffs level posts only the changed keys', async () => {
        let stateCalls = 0;
        const ext = await mockLLM(body => body.includes('keyed set')
            ? (++stateCalls === 1
                ? '{"Wren":"in the kitchen","blue tin":"on the counter","hearth fire":"burning"}'
                : '{"Wren":"by the door","blue tin":"on the counter"}')
            : '- [fact] Wren hums. (triggers: hum)');
        try {
            const profId = (await s.post('profiles', { name: 'LvlDiff', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'LvlDiff', auto: true, every: 1, activity: true,
                state: 1, stateEvery: 1, actState: 'diffs', profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'LvlDiff room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'scene one' });
            // Poll the messages route, not the room view — GET /api/room
            // fires a forced state pass on a stale snapshot, which would
            // race the pass under test.
            const first = await until(async () =>
                (await s.get(`messages?room=${mroom}`)).json.messages.find(m => m.stype === 'mem_state') || null,
                'first diffs line');
            // First snapshot is all adds.
            assert.equal(first.text, 'memory → scene state: +Wren: in the kitchen; +blue tin: on the counter; +hearth fire: burning');
            await s.post('say', { room: mroom, text: 'scene two' });
            const second = await until(async () =>
                (await s.get(`messages?room=${mroom}`)).json.messages.filter(m => m.stype === 'mem_state')[1] || null,
                'second diffs line');
            // Wren changed (~), the tin held, the fire dropped (-).
            assert.equal(second.text, 'memory → scene state: ~Wren: by the door; -hearth fire');
            const msgs = (await s.get(`messages?room=${mroom}`)).json.messages;
            assert.ok(!msgs.some(m => /refreshed \(/.test(m.text)), 'summary form must not also post');
        } finally { await ext.close(); }
    });

    test('mem sys lines sub-classify by their leading word', async () => {
        // The classifier lives at write time now (#491) — memStype maps
        // the line's leading word; MSG_SQL just surfaces the column.
        const { memStype } = await import('../src/lib/mempass.js');
        for (const [line, stype] of [
            ['extraction ran (interval) — 2 new', 'mem_extract'],
            ['scene state refreshed (3 entries)', 'mem_state'],
            ['state audit: 1 corrected, 0 retracted', 'mem_audit'],
            ['sweep merged 2 group(s)', 'mem_sweep'],
            ['arc 4 "the kettle": folded 2', 'mem_arc'],
            ['something else entirely', 'mem'],
        ]) assert.equal(memStype(line), stype, line);
        const mroom = (await s.post('rooms', { name: 'MemStype room' })).json.id;
        const ldb = new DatabaseSync(path.join(dataDir, 'app.db'));
        ldb.exec('PRAGMA busy_timeout=5000');
        ldb.prepare("INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys,stype) VALUES (?,NULL,'memory → sweep merged 2 group(s)',1,'mem_sweep')").run(mroom);
        ldb.close();
        const msgs = (await s.get(`room?id=${mroom}`)).json.messages;
        assert.equal(msgs.find(m => /sweep merged/.test(m.text))?.stype, 'mem_sweep');
    });

    test('promptAppend rides a custom prompt after the built-in instead of replacing it', async () => {
        const ext = await mockLLM('- [fact] Wren hums. (triggers: hum)');
        try {
            const profId = (await s.post('profiles', { name: 'Extract4', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'AppP', every: 1, profileId: profId,
                extractionPrompt: 'EXTRA RULE: only remember humming.',
                promptAppend: ['mem_extraction_prompt'] })).json.id;
            const mroom = (await s.post('rooms', { name: 'Append room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren hummed a tune.' });
            await until(() => ext.requests.length >= 1 || null, 'extraction call');
            let sys = JSON.parse(ext.requests.at(-1).body).messages[0].content;
            // Built-in stays in force and the custom text rides after it.
            assert.match(sys, /You extract lasting memories/);
            assert.match(sys, /EXTRA RULE: only remember humming\./);
            assert.ok(sys.indexOf('You extract lasting memories') < sys.indexOf('EXTRA RULE'));
            // Without the flag the same box replaces the default outright.
            await s.post('memprofiles/update', { id: mp, name: 'AppP', every: 1, profileId: profId,
                extractionPrompt: 'EXTRA RULE: only remember humming.', promptAppend: [] });
            ext.requests.length = 0;
            await s.post('say', { room: mroom, text: 'Wren hummed again.' });
            await until(() => ext.requests.length >= 1 || null, 'second extraction');
            sys = JSON.parse(ext.requests.at(-1).body).messages[0].content;
            // …and only the per-pass limit instruction still rides after it.
            assert.ok(sys.startsWith('EXTRA RULE: only remember humming.'), sys);
            assert.doesNotMatch(sys, /You extract lasting memories/);
            assert.match(sys, /Output no more than 1 memory bullet for this extraction\./);
        } finally { await ext.close(); }
    });

    test('chat image: non-vision model gets the uploader-funded caption bridge', async () => {
        const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const vis = await mockLLM('a red door set in a blue wall');
        const gen = await mockLLM('Wren: I see a door.');
        try {
            const vprof = (await s.post('profiles', { name: 'Vision', apiUrl: `${vis.url}/v1`, model: 'mock-vl' })).json.id;
            await s.post('tools/image', { worker: vprof });
            const gprof = (await s.post('profiles', { name: 'Gen', apiUrl: `${gen.url}/v1`, model: 'mock-7b' })).json.id;
            const mroom = (await s.post('rooms', { name: 'Img room' })).json.id;
            const wren = (await s.post('cards', { name: 'Wrenbot', profileId: gprof })).json.id;
            await s.post('members', { room: mroom, cardId: wren });
            const up = await s.post('msgimg', { room: mroom, img_b64: PNG, ext: 'png' });
            await s.post('say', { room: mroom, text: 'look at this', image: up.json.file });
            // The caption echoes into the room as a grey sys=1 line.
            const cap = await until(async () => (await s.get(`room?id=${mroom}`)).json.messages
                .find(m => m.kind === 'sys' && m.text.includes('a red door')), 'caption sys line');
            assert.match(cap.text, /^image → a red door set in a blue wall$/);
            await s.post('generate', { room: mroom, card: wren });
            await until(() => gen.requests.length >= 1 || null, 'reply call');
            const hist = JSON.parse(gen.requests.at(-1).body).messages.map(m => JSON.stringify(m.content)).join(' ');
            // The replying text model sees the caption on its own sys line.
            assert.match(hist, /sys: image → a red door set in a blue wall/);
            // The describe call went to the uploader's vision profile, once,
            // with a real image_url part.
            const d = JSON.parse(vis.requests.at(-1).body);
            assert.equal(d.messages[0].content[1].type, 'image_url');
            assert.match(d.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
            await s.post('rooms/delete', { id: mroom });
            await s.post('cards/delete', { id: wren });
        } finally { await vis.close(); await gen.close(); }
    });

    test('chat image: caption-only — no image_url part even for the worker profile', async () => {
        const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const vis = await mockLLM('Wren: I see a door.');
        try {
            const vprof = (await s.post('profiles', { name: 'Vision2', apiUrl: `${vis.url}/v1`, model: 'mock-vl' })).json.id;
            await s.post('tools/image', { worker: vprof });
            const mroom = (await s.post('rooms', { name: 'Img room2' })).json.id;
            const wren = (await s.post('cards', { name: 'WrenVL', profileId: vprof })).json.id;
            await s.post('members', { room: mroom, cardId: wren });
            const up = await s.post('msgimg', { room: mroom, img_b64: PNG, ext: 'png' });
            await s.post('say', { room: mroom, text: 'look at this', image: up.json.file });
            await s.post('generate', { room: mroom, card: wren });
            // vis also serves the describe call — pick the request carrying
            // history, not the single-message describe.
            const reply = await until(() => vis.requests.map(r => JSON.parse(r.body))
                .find(b => b.messages.length > 1), 'vision reply');
            const msgs = reply.messages;
            // The reply carries the caption as a sys line; no image parts
            // (direct attach is a deferred feature).
            assert.ok(!msgs.some(m => Array.isArray(m.content) && m.content.some(c => c.type === 'image_url')),
                'no history message carried an image_url part');
            await s.post('rooms/delete', { id: mroom });
            await s.post('cards/delete', { id: wren });
        } finally { await vis.close(); }
    });

    test('chat image: a say-triggered reply waits for the caption (describe race)', async () => {
        const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        // Vision endpoint that answers the describe call slowly — without
        // the pending-describe gate the ai_trigger reply fetches history
        // before the caption sys line exists.
        const vis = http.createServer((req, res) => {
            req.resume();
            req.on('end', () => setTimeout(() => {
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({
                    choices: [{ message: { role: 'assistant', content: 'a slow caption' }, finish_reason: 'stop' }],
                    usage: { prompt_tokens: 1, completion_tokens: 1 },
                }));
            }, 400));
        });
        await new Promise(r => vis.listen(0, '127.0.0.1', r));
        const gen = await mockLLM('Wren: got it.');
        try {
            const vprof = (await s.post('profiles', { name: 'SlowVis', apiUrl: `http://127.0.0.1:${vis.address().port}/v1`, model: 'mock-vl' })).json.id;
            await s.post('tools/image', { worker: vprof });
            const gprof = (await s.post('profiles', { name: 'GenRace', apiUrl: `${gen.url}/v1`, model: 'mock-7b' })).json.id;
            const mroom = (await s.post('rooms', { name: 'Race room' })).json.id;
            await s.post('room/trigger', { room: mroom, mode: 'all' });
            const wren = (await s.post('cards', { name: 'WrenRace', profileId: gprof })).json.id;
            await s.post('members', { room: mroom, cardId: wren });
            const up = await s.post('msgimg', { room: mroom, img_b64: PNG, ext: 'png' });
            await s.post('say', { room: mroom, text: 'look', image: up.json.file });
            // The say itself triggers the reply (ai_trigger 'all') — the
            // describe is still in flight when generateReply starts.
            await until(() => gen.requests.length >= 1 || null, 'reply call');
            const hist = JSON.parse(gen.requests.at(-1).body).messages.map(m => JSON.stringify(m.content)).join(' ');
            assert.match(hist, /sys: image → a slow caption/);
            await s.post('rooms/delete', { id: mroom });
            await s.post('cards/delete', { id: wren });
        } finally { vis.close(); await gen.close(); }
    });

    test('extraction hard-drops a keyless memory — smart memories are never canon', async () => {
        const ext = await mockLLM('- [fact] Wren keeps biscuits in the blue tin.');
        try {
            const profId = (await s.post('profiles', { name: 'Extract', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Ext', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Mem room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const wren = (await s.post('cards', { name: 'Wren', description: 'Wren is a kettle-bodied robot.' })).json.id;
            await s.post('members', { room: mroom, cardId: wren });
            await s.post('say', { room: mroom, text: 'Wren offered me tea.' });
            await until(() => ext.requests.length >= 1 || null, 'extraction call');
            // The built-in prompt now demands trigger keywords outright…
            const sys = JSON.parse(ext.requests.at(-1).body).messages[0].content;
            assert.match(sys, /\(triggers:/);
            // …and the keyless bullet above lands nothing — no memory, no canon.
            await new Promise(r => setTimeout(r, 500));
            const mems = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
            assert.ok(!mems?.length, 'keyless extraction stored nothing');
            await s.post('rooms/delete', { id: mroom });
            await s.post('cards/delete', { id: wren });
        } finally { await ext.close(); }
    });

    test('untriggered memories are canon — always injected, in their own block', async () => {
        const mem = (await s.post('memories', { room, content: 'CANON TRUTH', type: 'fact' })).json.id;
        const trig = (await s.post('memories', { room, content: 'TRIGGERED FACT', type: 'fact', triggers: 'nevermatches' })).json.id;
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const sys = JSON.parse(llm.requests.at(-1).body).messages[0].content;
        assert.match(sys, /Canon:\n- CANON TRUTH/);
        assert.ok(!sys.includes('Memories:\n- CANON TRUTH')); // not double-injected
        assert.ok(!sys.includes('TRIGGERED FACT')); // unmet keywords stay out of both blocks
        await s.post('memories/delete', { id: mem });
        await s.post('memories/delete', { id: trig });
    });

    test('event memories inject with a created timestamp', async () => {
        const ev = (await s.post('memories', { room, content: 'Wren found the flapjack tin empty.', type: 'event', triggers: 'flapjack' })).json.id;
        await s.post('say', { room, text: 'where did the flapjack go' });
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const sys = JSON.parse(llm.requests.at(-1).body).messages[0].content;
        assert.match(sys, /- \(\d{4}-\d{2}-\d{2} \d{2}:\d{2}\) Wren found the flapjack tin empty\./);
        await s.post('memories/delete', { id: ev });
    });

    test('newest mem_recent memories inject without a trigger hit', async () => {
        const mroom = (await s.post('rooms', { name: 'Recent grace room' })).json.id;
        const profId = (await s.post('profiles', { name: 'RecentLLM', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        const mp = (await s.post('memprofiles', { name: 'RecentGrace', every: 1, profileId: profId, recent: 2 })).json.id;
        try {
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('members', { room: mroom, cardId: card });
            const ids = [];
            for (const c of ['OLDEST RECENT OLD', 'MIDDLE RECENT MID', 'NEWEST RECENT NEW'])
                ids.push((await s.post('memories', { room: mroom, content: c, type: 'event', triggers: 'neverfires' })).json.id);
            llm.requests.length = 0;
            await s.post('generate', { room: mroom, card });
            const sys = JSON.parse(llm.requests.at(-1).body).messages[0].content;
            assert.ok(sys.includes('NEWEST RECENT NEW'), 'newest injects');
            assert.ok(sys.includes('MIDDLE RECENT MID'), 'second-newest injects');
            assert.ok(!sys.includes('OLDEST RECENT OLD'), 'past the window stays trigger-gated');
            for (const id of ids) await s.post('memories/delete', { id });
        } finally { await s.post('rooms/delete', { id: mroom }); }
    });

    test('arcs: API lifecycle and open-thread injection', async () => {
        const arcId = (await s.post('arcs', { room, title: 'The stolen map', summary: 'Kira suspects the guild' })).json.id;
        const arcs = (await s.get(`arcs?room=${room}`)).json.arcs;
        assert.equal(arcs[0].status, 'open');
        assert.equal(arcs[0].origin, 'user'); // API-created threads are manual
        const sysOf = async () => {
            llm.requests.length = 0;
            await s.post('generate', { room, card });
            return JSON.parse(llm.requests.at(-1).body).messages[0].content;
        };
        assert.match(await sysOf(), /Open threads:\n- The stolen map — Kira suspects the guild/);
        const sayId = (await s.post('say', { room, text: 'the guild struck again' })).json.id;
        await s.post('arcs/resolve', { id: arcId });
        assert.doesNotMatch(await sysOf(), /stolen map/); // resolved threads leave the prompt
        // Reopening re-anchors the span at the latest message and clears
        // the stale close, so a second close consolidates only the
        // continuation — not everything since the original open. (The AI
        // may reply to the say asynchronously, so only >= is reliable.)
        await s.post('arcs/update', { id: arcId, status: 'open' });
        const re = (await s.get(`arcs?room=${room}`)).json.arcs[0];
        assert.equal(re.closedId, null);
        assert.ok(re.openedId >= sayId);
        assert.equal((await s.post('arcs/delete', { id: arcId })).status, 200);
    });

    test('arc advances accumulate a dated beats timeline under the headline (#145)', async () => {
        let n = 0;
        const ext = await mockLLM(body => body.includes('keyed set') ? '{}'
            : (++n === 1
                ? '- [arc] The wreath project — Buddy sources the green fleece.'
                : '- [arc] The wreath project — Rackington seizes the hoop as evidence.'));
        try {
            const profId = (await s.post('profiles', { name: 'ArcBeats', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcBeats', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Beats room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('members', { room: mroom, cardId: card });
            await s.post('say', { room: mroom, text: 'the wreath saga begins' });
            await until(async () => (await s.get(`arcs?room=${mroom}`)).json.arcs.length || null, 'arc opened');
            await s.post('say', { room: mroom, text: 'the wreath saga escalates' });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs[0];
                return a?.beats ? a : null;
            }, 'arc advanced');
            // Latest note stays the headline; the outgoing summary became a dated beat.
            assert.equal(arc.summary, 'Rackington seizes the hoop as evidence.');
            assert.match(arc.beats, /^\d{4}-\d{2}-\d{2}: Buddy sources the green fleece\.$/);
            // The beats ride as sub-lines under the open-threads headline.
            llm.requests.length = 0;
            await s.post('generate', { room: mroom, card });
            const sys = JSON.parse(llm.requests.at(-1).body).messages[0].content;
            assert.match(sys, /The wreath project — Rackington seizes the hoop as evidence\.\n {2}- \d{4}-\d{2}-\d{2}: Buddy sources the green fleece\./);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('arc close consolidates the span and folds only on-thread smart memories', async () => {
        let extCalls = 0;
        const ext = await mockLLM(body => {
            const sys = JSON.parse(body).messages[0].content;
            if (sys.includes('file stored memories')) {
                // Candidates come back numbered newest-first — pick by
                // content, not position.
                const pick = JSON.parse(body).messages[1].content.match(/^(\d+)\).*poison/im);
                return 'Members: ' + (pick ? pick[1] : 'none');
            }
            if (sys.includes('chronicler')) return 'Wren hid the poison in the tin.';
            // Extraction calls: first writes the on-thread memory, later
            // ones an unrelated memory in the same span window.
            return ++extCalls === 1
                ? 'Wren hid the poison in the tin. (triggers: poison)'
                : 'Karima admired the new curtains. (triggers: curtains)';
        });
        try {
            const profId = (await s.post('profiles', { name: 'ExtractCons', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ExtCons', every: 1, triggers: true, profileId: profId, arcProfileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Cons room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const mcard = (await s.post('cards', { name: 'Narrator' })).json.id;
            await s.post('members', { room: mroom, cardId: mcard });
            const arcId = (await s.post('arcs', { room: mroom, title: 'The Poisoning' })).json.id;
            await s.post('say', { room: mroom, text: 'Wren looked shifty.' });
            // Extraction writes the span's on-thread smart memory first.
            await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length ? m : null;
            }, 'smart memory');
            // A second extraction adds an unrelated memory to the same
            // span window — the close must not clump it under the thread.
            await s.post('say', { room: mroom, text: 'the curtains look nice' });
            await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length >= 2 ? m : null;
            }, 'second smart memory');
            // Resolving the arc consolidates: the chronicler's reply becomes
            // the chapter summary and the span's triggered memory folds in.
            await s.post('arcs/resolve', { id: arcId });
            await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs[0];
                return a?.summary?.includes('poison in the tin') ? a : null;
            }, 'consolidated summary');
            // Point generation back at the main mock to read its prompt.
            const mockId = (await s.get('profiles')).json.profiles.find(p => p.name === 'Mock').id;
            await s.post('profiles/activate', { id: mockId });
            const sysOf = async () => {
                llm.requests.length = 0;
                await s.post('generate', { room: mroom, card: mcard });
                return JSON.parse(llm.requests.find(r => r.url.endsWith('/chat/completions')).body).messages[0].content;
            };
            // No trigger in context → neither the chapter nor the detail injects.
            assert.ok(!(await sysOf()).includes('poison'));
            // The folded detail's trigger pulls the whole chapter back up,
            // detail riding under the headline as an indented sub-line.
            await s.post('say', { room: mroom, text: 'where did the poison go?' });
            const fired = await sysOf();
            assert.match(fired, /Earlier events:\n- The Poisoning — Wren hid the poison in the tin/);
            assert.match(fired, /\n {2}- Wren hid the poison in the tin/);
            // The arcs endpoint surfaces folded extractions for the UI toggle —
            // exactly the on-thread member, never the unrelated one.
            const arcNow = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs[0];
                return a?.mems?.length === 1 ? a : null;
            }, 'folded member');
            assert.equal(arcNow.mems[0].content, 'Wren hid the poison in the tin.');
            // Both close calls spend the profile generation budget — no
            // fixed cap for a reasoning model's thinking to eat.
            const reqs = ext.requests.map(r => JSON.parse(r.body));
            assert.equal(reqs.find(b => b.messages?.[0]?.content?.includes('chronicler'))?.max_tokens, 2000);
            assert.equal(reqs.find(b => b.messages?.[0]?.content?.includes('file stored memories'))?.max_tokens, 2000);
            // The memories endpoint names the story a folded row lives under
            // — the Memories tab renders it as a 'story ▸' link.
            const mems = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
            assert.equal(mems.find(m => m.content === 'Wren hid the poison in the tin.').arc_title, 'The Poisoning');
            // The off-thread memory stayed top-level and injects standalone.
            await s.post('say', { room: mroom, text: 'what about the curtains?' });
            assert.match(await sysOf(), /Karima admired the new curtains/);
            await s.post('rooms/delete', { id: mroom });
            await s.post('cards/delete', { id: mcard });
        } finally { await ext.close(); }
    });

    test('extraction parses [arc*] tags and keeps typed memory tags', async () => {
        const ext = await mockLLM('- [event] Wren offered tea. (triggers: tea)\n- [arc-open] The tea debt — Wren owes a service.\n- [arc] The tea debt — Wren promised biscuits too.');
        try {
            const profId = (await s.post('profiles', { name: 'ExtractArc', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ExtArc', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Arc room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren offered me tea.' });
            const arcs = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs;
                return a?.length ? a : null;
            }, 'open arc');
            // [arc-open] created it; the [arc] beat overwrote the summary.
            assert.equal(arcs[0].title, 'The tea debt');
            assert.equal(arcs[0].status, 'open');
            assert.equal(arcs[0].origin, 'smart'); // extraction-opened thread
            assert.match(arcs[0].summary, /biscuits/);
            // The memory bullet kept its [event] type instead of flattening to fact.
            const mems = await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length ? m : null;
            }, 'smart memory');
            assert.equal(mems[0].type, 'event');
            // The extraction prompt carries the thread instructions: the
            // pending-situation check, the tag vocabulary, exact-title reuse
            // and the worked example the 8b extractor leans on.
            const extSys = () => JSON.parse(ext.requests.at(-1).body).messages[0].content;
            assert.match(extSys(), /pending situation/);
            assert.match(extSys(), /\[arc-open\]/);
            assert.match(extSys(), /title EXACTLY/);
            assert.match(extSys(), /missing boots/);
            // A second pass injects open titles so the model can advance/close.
            await s.post('say', { room: mroom, text: 'Wren still owes me.' });
            await until(() => ext.requests.length >= 2 || null, 'second extraction');
            assert.match(extSys(), /Currently open threads: The tea debt/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('extraction files the run\'s memory under the arc line that follows it', async () => {
        const ext = await mockLLM('- [event] Karima discovered her boots are missing. (triggers: boots)\n- [arc-open] The missing boots — Karima needs them for the outing');
        try {
            const profId = (await s.post('profiles', { name: 'ArcLink', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcLink', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Arc link room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'where are my boots?' });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs?.[0];
                return a?.mems?.length ? a : null;
            }, 'memory folded under the new thread');
            assert.equal(arc.title, 'The missing boots');
            assert.equal(arc.status, 'open');
            assert.match(arc.mems[0].content, /boots are missing/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('close consolidation never folds a memory dated after the close anchor', async () => {
        let extCalls = 0;
        const ext = await mockLLM(body => {
            const sys = JSON.parse(body).messages[0].content;
            if (sys.includes('file stored memories')) return 'Members: 1';
            if (sys.includes('chronicler')) return 'It ended.';
            return ++extCalls === 1 ? 'On-thread beat. (triggers: beat)' : '';
        });
        try {
            const profId = (await s.post('profiles', { name: 'ArcBound', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcBound', every: 1, profileId: profId, arcProfileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Bound room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const arcId = (await s.post('arcs', { room: mroom, title: 'The Bound Thread' })).json.id;
            await s.post('say', { room: mroom, text: 'something happened' });
            await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length ? m : null;
            }, 'on-thread memory');
            // A memory future-dated past the close anchor can never be a
            // beat of the thread — the candidate pool must exclude it.
            const ldb = new DatabaseSync(path.join(dataDir, 'app.db'));
            ldb.exec('PRAGMA busy_timeout=5000');
            const mid = ldb.prepare("INSERT INTO memories (content,type,origin,created) VALUES (?,?,?,datetime('now','+2 days'))")
                .run('Post-close news.', 'fact', 'smart').lastInsertRowid;
            ldb.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)').run(mroom, mid);
            ldb.prepare('INSERT INTO memory_triggers (memories_id_fk,word) VALUES (?,?)').run(mid, 'news');
            ldb.close();
            await s.post('arcs/resolve', { id: arcId });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs[0];
                return a?.mems?.length ? a : null;
            }, 'consolidated fold');
            // 'Members: 1' with newest-first ordering would name the
            // future-dated row if the bound were missing.
            assert.equal(arc.mems.length, 1);
            assert.equal(arc.mems[0].content, 'On-thread beat.');
            const mems = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
            const future = mems.find(m => m.id === mid);
            assert.equal(future.room_arcs_id_fk, null);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('a mention revives a dropped arc instead of opening a duplicate', async () => {
        const ext = await mockLLM('- [arc] The conservatory build — glazing resumed after the frost');
        try {
            const profId = (await s.post('profiles', { name: 'ArcRevive', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcRevive', every: 1, profileId: profId, arcProfileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Revive room' })).json.id;
            // The long-running project fell off the open-arc cap unfinished.
            const aId = (await s.post('arcs', { room: mroom, title: 'The conservatory build' })).json.id;
            await s.post('arcs/update', { id: aId, status: 'dropped' });
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'back to the glazing today' });
            const arc = await until(async () => {
                const arcs = (await s.get(`arcs?room=${mroom}`)).json.arcs;
                return arcs.length === 1 && arcs[0].status === 'open' ? arcs[0] : null;
            }, 'revived arc');
            assert.equal(arc.id, aId); // same thread — history not split
            assert.match(arc.summary, /glazing resumed/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('cap-dropped arc anchors its close — the fold window ends at last activity', async () => {
        const ext = await mockLLM(body => {
            const sys = JSON.parse(body).messages[0].content;
            if (sys.includes('file stored memories')) return 'Members: 1';
            if (sys.includes('chronicler')) return 'The feud cooled off.';
            return '- [fact] A filler fact. (triggers: filler)';
        });
        try {
            const profId = (await s.post('profiles', { name: 'CapArcLLM', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'CapArc', every: 1, profileId: profId, arcProfileId: profId, maxArcs: 1 })).json.id;
            const mroom = (await s.post('rooms', { name: 'Cap arc room' })).json.id;
            // Seed BEFORE linking the profile: an earlier say's async pass
            // would cap-drop on un-backdated `updated` ties mid-setup.
            await s.post('say', { room: mroom, text: 'the feud finally cooled' });
            const aOld = (await s.post('arcs', { room: mroom, title: 'The old feud' })).json.id;
            const aNew = (await s.post('arcs', { room: mroom, title: 'The fresh lead' })).json.id;
            // One memory inside the thread's span, one landing days later —
            // the bug folded the late one because the window ran open→now.
            const mIn = (await s.post('memories', { room: mroom, content: 'Wren owed Blake a debt from the feud.', type: 'event', triggers: 'debt,feud' })).json.id;
            const mLate = (await s.post('memories', { room: mroom, content: 'Karima redecorated the lounge.', type: 'event', triggers: 'lounge' })).json.id;
            for (const id of [mIn, mLate]) await s.post('memories/update', { id, origin: 'smart' });
            // Backdate: thread active 4→3 days ago, in-window memory ~3.5d
            // ago, late memory stays at now (after close+1d bound).
            const ldb = new DatabaseSync(path.join(dataDir, 'app.db'), { timeout: 5000 });
            const ago = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 19).replace('T', ' ');
            ldb.prepare('UPDATE messages SET send_date=? WHERE rooms_id_fk=?').run(ago(4), mroom);
            ldb.prepare('UPDATE room_arcs SET created=?, updated=?, opened_messages_id_fk=(SELECT MIN(messages_id_pk) FROM messages WHERE rooms_id_fk=?) WHERE room_arcs_id_pk=?')
                .run(ago(4), ago(3), mroom, aOld);
            ldb.prepare('UPDATE memories SET created=? WHERE memories_id_pk=?').run(ago(3.5), mIn);
            ldb.close();
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            // Extraction run → cap keeps only the freshest open arc (aNew),
            // drops aOld, consolidates it against the bounded window.
            await s.post('say', { room: mroom, text: 'tick' });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs.find(x => x.id === aOld);
                return a?.status === 'dropped' && a.mems?.length ? a : null;
            }, 'cap-drop consolidation');
            assert.equal(arc.mems.length, 1);
            assert.equal(arc.mems[0].id, mIn);
            // 'Members: 1' + newest-first candidates would grab the late
            // memory if the close weren't anchored at the arc's last beat.
            const late = (await s.get(`memories?card=0&room=${mroom}`)).json.memories.find(m => m.id === mLate);
            assert.equal(late.room_arcs_id_fk, null);
            const kept = (await s.get(`arcs?room=${mroom}`)).json.arcs.find(x => x.id === aNew);
            assert.equal(kept.status, 'open');
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('member fold rejects picks that share no content word with the thread', async () => {
        let extCalls = 0;
        const ext = await mockLLM(body => {
            const sys = JSON.parse(body).messages[0].content;
            // The model over-picks — names both candidates. The gate must
            // keep only the one sharing a content word with the thread.
            if (sys.includes('file stored memories')) return 'Members: 1, 2';
            if (sys.includes('chronicler')) return 'It ended.';
            return ++extCalls === 1 ? 'On-thread beat. (triggers: beat)' : 'Karima admired the new curtains. (triggers: curtains)';
        });
        try {
            const profId = (await s.post('profiles', { name: 'ArcGate', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcGate', every: 1, profileId: profId, arcProfileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Gate room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const arcId = (await s.post('arcs', { room: mroom, title: 'The Bound Thread' })).json.id;
            await s.post('say', { room: mroom, text: 'something happened' });
            await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length >= 1 ? m : null;
            }, 'first smart memory');
            await s.post('say', { room: mroom, text: 'more happened' });
            await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length >= 2 ? m : null;
            }, 'second smart memory');
            await s.post('arcs/resolve', { id: arcId });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs[0];
                return a?.status === 'resolved' && a.mems?.length ? a : null;
            }, 'gated fold');
            // 'beat' shares 'thread' with the title; 'curtains' shares
            // nothing — the pick folds but the mismatch stays top-level.
            assert.equal(arc.mems.length, 1);
            assert.equal(arc.mems[0].content, 'On-thread beat.');
            const mems = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
            assert.equal(mems.find(m => /curtains/.test(m.content)).room_arcs_id_fk, null);
            await until(async () => {
                const l = (await s.get(`promptlog?room=${mroom}&n=50`)).json.logs;
                return l?.some(x => x.kind === 'mem' && /shared no thread words/.test(x.response || '')) ? l : null;
            }, 'gated-pick log row');
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('a bullet files under the preceding arc line when none follows it', async () => {
        // Models that read the prompt literally can lead with the arc line —
        // the bullet still files under it instead of staying top-level.
        const ext = await mockLLM('- [arc-open] The misplaced boots — someone moved them\n- [event] Karima found her boots in the hall. (triggers: boots)');
        try {
            const profId = (await s.post('profiles', { name: 'ArcPre', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcPre', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Pre-arc room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'my boots turned up' });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs?.[0];
                return a?.mems?.length ? a : null;
            }, 'memory folded under the preceding arc');
            assert.equal(arc.title, 'The misplaced boots');
            assert.match(arc.mems[0].content, /boots in the hall/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('runaway arc titles cap at a word boundary — overflow leads the summary', async () => {
        // No " — " delimiter: the whole prose line would otherwise become
        // the title, breaking fuzzy matching and retrieval firing.
        const prose = 'Karima shipped the stable bench at midnight on Christmas Eve and settled into bed with the boys while Sir Rackington declared he would read the issue aloud to make his incident reports legally sound';
        const ext = await mockLLM(`- [arc-open] ${prose}`);
        try {
            const profId = (await s.post('profiles', { name: 'ArcLong', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcLong', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Long arc room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'the bench shipped' });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs?.[0];
                return a?.title ? a : null;
            }, 'capped arc');
            assert.ok(arc.title.length <= 80, `title was ${arc.title.length} chars`);
            assert.doesNotMatch(arc.title, / $/); // cut on a word boundary
            // The overflow is preserved — it leads the summary, not lost.
            assert.match(arc.summary, /incident reports legally sound/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('[arc-close] keeps the written summary when the chronicler yields nothing', async () => {
        let n = 0;
        const ext = await mockLLM(body => {
            const sys = JSON.parse(body).messages[0].content;
            if (sys.includes('file stored memories')) return 'Members: none';
            if (sys.includes('chronicler')) return ''; // failed pass must not blank it
            return ++n === 1
                ? '- [arc-open] The biscuit audit — counting the crumbs'
                : '- [arc-close] The biscuit audit — settled over biscuits';
        });
        try {
            const profId = (await s.post('profiles', { name: 'ArcCloseSum', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcCloseSum', every: 1, profileId: profId, arcProfileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Close sum room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'crumbs were counted' });
            await until(async () => (await s.get(`arcs?room=${mroom}`)).json.arcs?.[0]?.status === 'open' || null, 'open arc');
            await s.post('say', { room: mroom, text: 'the audit concluded' });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs?.[0];
                return a?.status === 'resolved' ? a : null;
            }, 'resolved arc');
            assert.match(arc.summary, /settled over biscuits/);
            // The fold outcome lands in the prompt log — Debug tab can
            // answer "did it fold" (0 candidates, clean zero — not a warn).
            const logs = await until(async () => {
                const l = (await s.get(`promptlog?room=${mroom}&n=50`)).json.logs;
                return l?.some(x => x.kind === 'mem' && /folded|no fold candidates/.test(x.response || '')) ? l : null;
            }, 'mem fold-outcome row');
            const memRow = logs.find(x => x.kind === 'mem' && /folded|no fold candidates/.test(x.response || ''));
            assert.match(memRow.response, /folded 0 of \d+ candidates|no fold candidates/);
            assert.equal(memRow.warn, null);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('unanchored arcs summarize only post-creation messages, not room history', async () => {
        const ext = await mockLLM(body => {
            const sys = JSON.parse(body).messages[0].content;
            if (sys.includes('file stored memories')) return 'Members: none';
            if (sys.includes('chronicler')) return 'It wrapped up.';
            return '';
        });
        try {
            const profId = (await s.post('profiles', { name: 'ArcAnchor', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcAnchor', every: 1, profileId: profId, arcProfileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Anchor room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'ANCIENT_HISTORY_MARKER' });
            await until(() => ext.requests.length >= 1 || null, 'first extraction');
            // Backdate the pre-arc history so a same-second send_date tie
            // can't pull it into the derived span.
            const ldb = new DatabaseSync(path.join(dataDir, 'app.db'));
            ldb.exec('PRAGMA busy_timeout=5000');
            ldb.prepare("UPDATE messages SET send_date=datetime('now','-2 days') WHERE rooms_id_fk=?").run(mroom);
            ldb.close();
            // API-created arcs carry no message anchors — the span must
            // derive from arc.created, not open at message 0.
            const arcId = (await s.post('arcs', { room: mroom, title: 'The late thread' })).json.id;
            await s.post('say', { room: mroom, text: 'the thread played out' });
            await s.post('arcs/resolve', { id: arcId });
            await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs?.[0];
                return a?.summary === 'It wrapped up.' ? a : null;
            }, 'consolidated summary');
            const chron = ext.requests.map(r => JSON.parse(r.body))
                .find(b => b.messages[0].content.includes('chronicler'));
            assert.ok(chron, 'chronicler call ran');
            assert.match(chron.messages[1].content, /the thread played out/);
            assert.doesNotMatch(chron.messages[1].content, /ANCIENT_HISTORY_MARKER/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('sweep arc-done resolves a matching open thread and folds its beats', async () => {
        const ext = await mockLLM('- [event] A filler beat. (triggers: filler)');
        const sw = await mockLLM('- [arc-done 1, 2] The tin caper — Wren hid the tin and Blake found it');
        try {
            const extId = (await s.post('profiles', { name: 'SwpDoneExt', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const swId = (await s.post('profiles', { name: 'SwpDoneLLM', apiUrl: `${sw.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'SwpDone', every: 1, profileId: extId, sweep: true, sweepEvery: 1, sweepProfileId: swId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Done match room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            // The open thread the sweep's done proposal should resolve —
            // before the fix the proposal was silently discarded.
            const arcId = (await s.post('arcs', { room: mroom, title: 'The tin caper', summary: 'the tin is missing' })).json.id;
            const e1 = (await s.post('memories', { room: mroom, content: 'Wren hid the blue tin under the counter.', type: 'event', triggers: 'tin,hide' })).json.id;
            const e2 = (await s.post('memories', { room: mroom, content: 'Blake found the blue tin behind the flour.', type: 'event', triggers: 'tin,found' })).json.id;
            for (const id of [e1, e2]) await s.post('memories/update', { id, origin: 'smart' });
            await s.post('say', { room: mroom, text: 'tick' });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs.find(x => x.id === arcId);
                return a?.status === 'resolved' ? a : null;
            }, 'sweep resolves the open thread');
            assert.equal(arc.mems.length, 2);
            assert.deepEqual(arc.mems.map(m => m.id).sort(), [e1, e2].sort());
            assert.match(arc.summary, /Blake found it/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); await sw.close(); }
    });

    test('extraction stores up to one memory per two excerpt messages — and no more', async () => {
        // The per-pass ceiling scales with the window: ceil(excerpt / 2).
        // A one-message window stays at one; wider windows lift it, valid
        // bullets past it are cut, and the limit rides the prompt itself so
        // a custom extraction prompt gets the same ceiling.
        const reply = ['- [fact] Wren keeps biscuits in the blue tin. (triggers: biscuits, tin)',
            '- [event] Wren offered tea to the guests. (triggers: tea)',
            '- [preference] Wren prefers black tea over green. (triggers: black tea)',
            '- [relationship] Wren dotes on her guests. (triggers: guests)'].join('\n');
        for (const [messages, want] of [[1, 1], [4, 2], [6, 3]]) {
            const ext = await mockLLM(reply);
            try {
                const profId = (await s.post('profiles', { name: 'ExtractN', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
                const mp = (await s.post('memprofiles', { name: 'ExtN', auto: true, every: messages, profileId: profId })).json.id;
                const mroom = (await s.post('rooms', { name: 'Mem many room' })).json.id;
                await s.post('room/memsettings', { room: mroom, memProfile: mp });
                for (let i = 0; i < messages; i++) await s.post('say', { room: mroom, text: `Wren noted happening number ${i}.` });
                await until(async () => {
                    const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                    return m?.length >= want ? m : null;
                }, `${want} smart memories`);
                await new Promise(r => setTimeout(r, 200)); // let any extra inserts land
                assert.equal((await s.get(`memories?card=0&room=${mroom}`)).json.memories.length, want, `${messages} messages`);
                const bodies = ext.requests.map(r => r.body).filter(b => b.startsWith('{')).map(b => JSON.parse(b));
                const sys = bodies.find(b => b.messages?.[0]?.content?.includes('Output no more than')).messages[0].content;
                assert.match(sys, new RegExp(`Output no more than ${want} memory bullet${want === 1 ? '' : 's'} for this extraction\\.`));
                await s.post('rooms/delete', { id: mroom });
            } finally { await ext.close(); }
        }
    });

    test('each memory files under its own adjacent arc line in a multi-memory pass', async () => {
        // Arc lines don't count against the memory limit and each memory
        // claims the arc line that follows IT — never the thread of an
        // earlier bullet. A trailing memory with no arc line stays
        // top-level.
        const ext = await mockLLM([
            '- [event] Karima discovered her boots are missing. (triggers: boots)',
            '- [arc-open] The missing boots — Karima needs them for the outing',
            '- [relationship] Buddy adores guarding the boot rack for Karima. (triggers: buddy, boot rack)',
            '- [arc-open] Buddy\'s vigil — Buddy has been guarding the rack all morning',
            '- [fact] The boot rack stands by the kitchen door. (triggers: boot rack, kitchen door)',
        ].join('\n'));
        try {
            const profId = (await s.post('profiles', { name: 'ArcEach', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ArcEach', auto: true, every: 6, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Arc each room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            for (let i = 0; i < 6; i++) await s.post('say', { room: mroom, text: `Scene beat number ${i}.` });
            const arcs = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs || [];
                return a.length === 2 && a.every(x => x.mems?.length) ? a : null;
            }, 'both threads holding their own memory');
            const byTitle = Object.fromEntries(arcs.map(a => [a.title, a]));
            assert.deepEqual(byTitle['The missing boots'].mems.map(m => m.content), ['Karima discovered her boots are missing.']);
            assert.deepEqual(byTitle["Buddy's vigil"].mems.map(m => m.content), ['Buddy adores guarding the boot rack for Karima.']);
            const mems = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
            assert.equal(mems.length, 3);
            assert.equal(mems.find(m => m.content.startsWith('The boot rack stands')).room_arcs_id_fk, null);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('empty/truncated extraction retries once and the pass warns in prompt_logs', async () => {
        let n = 0;
        const ext = await mockLLM(() => ++n === 1
            ? { content: '', finish_reason: 'length' }
            : '- [fact] retried fact lands. (triggers: retried)');
        try {
            const profId = (await s.post('profiles', { name: 'Retry', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Retry', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Retry room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren offered me tea.' });
            const mems = await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length ? m : null;
            }, 'retried memory');
            assert.equal(mems[0].content, 'retried fact lands.');
            assert.equal(ext.requests.length, 2);
            // The retry appends a brief-answer nudge to the failed request.
            const retryMsgs = JSON.parse(ext.requests[1].body).messages;
            assert.match(retryMsgs.at(-1).content, /briefly/);
            const logs = (await s.get(`promptlog?room=${mroom}`)).json.logs;
            assert.equal(logs.length, 3);
            assert.equal(logs[2].warn, 'empty'); // first attempt
            assert.equal(logs[1].warn, null);    // recovered retry
            assert.equal(logs[0].kind, 'mem');   // pass outcome row
            assert.match(logs[0].response, /stored memory/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('persistent empty output still no-ops, but every attempt logs a warn row', async () => {
        const ext = await mockLLM(() => ({ content: '' }));
        try {
            const profId = (await s.post('profiles', { name: 'Empty', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Empty', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Empty room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren offered me tea.' });
            const logs = await until(async () => {
                const l = (await s.get(`promptlog?room=${mroom}`)).json.logs;
                return l?.length >= 2 ? l : null;
            }, 'two warned log rows');
            assert.equal(logs[0].warn, 'empty');
            assert.equal(logs[1].warn, 'empty');
            assert.ok(!(await s.get(`memories?card=0&room=${mroom}`)).json.memories?.length);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('extraction skips land in prompt_logs as mem-skip rows', async () => {
        // Memory profile with no extraction connection — the pass can't run,
        // and the Debug log should say why instead of staying silent.
        const mp = (await s.post('memprofiles', { name: 'NoConn', auto: true, every: 1 })).json.id;
        const mroom = (await s.post('rooms', { name: 'Skip room' })).json.id;
        await s.post('room/memsettings', { room: mroom, memProfile: mp });
        await s.post('say', { room: mroom, text: 'Wren offered me tea.' });
        const logs = await until(async () => {
            const l = (await s.get(`promptlog?room=${mroom}`)).json.logs;
            return l?.some(x => x.kind === 'mem-skip') ? l : null;
        }, 'mem-skip row');
        const skip = logs.find(x => x.kind === 'mem-skip');
        assert.match(skip.warn, /no extraction profile/);
        assert.equal(skip.cards_id_fk, null);
        await s.post('rooms/delete', { id: mroom });
    });

    test('api_profiles.extra_body merges into every LLM request body', async () => {
        const ext = await mockLLM('- [fact] xbody fact. (triggers: xbody)');
        try {
            const profId = (await s.post('profiles', { name: 'XBody', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            await s.post('profiles/update', { id: profId, name: 'XBody', apiUrl: `${ext.url}/v1`, model: 'mock-7b', extraBody: '{"reasoning":{"exclude":true}}' });
            const mp = (await s.post('memprofiles', { name: 'XB', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'XBody room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'Wren offered me tea.' });
            await until(() => ext.requests.length >= 1 || null, 'extraction call');
            const req = JSON.parse(ext.requests.at(-1).body);
            assert.equal(req.reasoning.exclude, true);
            assert.equal(req.model, 'mock-7b'); // caller fields still win
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('scene-state rows inject as a Scene block, never canon', async () => {
        const st = (await s.post('memories', { room, content: 'Wren is in the kitchen', type: 'state' })).json.id;
        llm.requests.length = 0;
        await s.post('generate', { room, card });
        const sys = JSON.parse(llm.requests.at(-1).body).messages[0].content;
        assert.match(sys, /Scene \(as of [^)]*, (just now|~\d+ \w+ ago) — sampled state[^)]*\):\n- Wren is in the kitchen/);
        assert.ok(!sys.includes('Canon:\n- Wren is in the kitchen'));
        await s.post('memories/delete', { id: st });
    });

    test('scene-state pass diffs a keyed JSON set — supersedes changed, tombstones absent', async () => {
        // One mock serves both calls: the extraction prompt gets a fact
        // bullet; the state prompt (asks for a "keyed set") gets a different
        // JSON set per run.
        let stateCalls = 0;
        const ext = await mockLLM(body => body.includes('keyed set')
            ? (++stateCalls === 1
                ? '{"Wren":"in the kitchen","blue tin":"on the counter","hearth fire":"burning","time":"10:09 AM"}'
                : '{"Wren":"by the door","blue tin":"on the counter"}')
            : '- [fact] Wren keeps biscuits in the blue tin. (triggers: biscuits)');
        try {
            const profId = (await s.post('profiles', { name: 'State', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'State', auto: true, every: 1,
                state: 1, stateEvery: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'State room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const states = async () =>
                ((await s.get(`memories?card=0&room=${mroom}`)).json.memories || []).filter(m => m.type === 'state');
            await s.post('say', { room: mroom, text: 'scene one' });
            const first = await until(async () => {
                const st = await states();
                return st.length === 3 ? st : null;
            }, 'first snapshot');
            const byKey = Object.fromEntries(first.map(m => [m.state_key, m]));
            assert.equal(byKey['Wren'].content, 'Wren — in the kitchen');
            assert.equal(byKey['blue tin'].content, 'blue tin — on the counter');
            // Clock-time subjects are dropped mechanically — a snapshot of
            // "now" is stale by the next tick; the prompt ban is advisory.
            assert.ok(!byKey['time']);
            await s.post('say', { room: mroom, text: 'scene two' });
            // Second run: Wren's new value supersedes via a fresh row (the
            // old one stays as history), the unchanged tin keeps its row,
            // the absent fire is retracted as a self-referencing tombstone.
            const all = await until(async () => {
                const st = await states();
                const live = st.filter(m => !m.superseded_by_memories_id_fk);
                return live.length === 2 && live.some(m => m.content === 'Wren — by the door') ? st : null;
            }, 'diffed snapshot');
            const live = all.filter(m => !m.superseded_by_memories_id_fk);
            const liveByKey = Object.fromEntries(live.map(m => [m.state_key, m]));
            const newWren = liveByKey['Wren'];
            assert.notEqual(newWren.memories_id_pk, byKey['Wren'].memories_id_pk);
            const oldWren = all.find(m => m.memories_id_pk === byKey['Wren'].memories_id_pk);
            assert.equal(oldWren.superseded_by_memories_id_fk, newWren.memories_id_pk);
            assert.equal(liveByKey['blue tin'].memories_id_pk, byKey['blue tin'].memories_id_pk);
            const fire = all.find(m => m.state_key === 'hearth fire');
            assert.equal(fire.superseded_by_memories_id_fk, fire.memories_id_pk);
            assert.ok(live.every(m => !m.triggers)); // state is never trigger-gated
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('a correcting state pass triggers the audit immediately', async () => {
        // sweepEvery=99 — the cadence path can't fire inside a few
        // extractions, so any audit call proves the trigger. First pass
        // is all adds (no audit); the second rewrites Wren's row (a chg —
        // the pass just contradicted its own history), firing a forced
        // audit that fixes the invented replacement row.
        let stateCalls = 0, auditCalls = 0;
        const ext = await mockLLM(body => {
            if (body.includes('audit scene-state')) { auditCalls++; return '- [fix] Wren — on the floor'; }
            if (body.includes('keyed set'))
                return ++stateCalls === 1
                    ? '{"Wren":"in the kitchen","blue tin":"on the counter"}'
                    : '{"Wren":"being carried downstairs","blue tin":"on the counter"}';
            return '- [fact] Wren hums. (triggers: hum)';
        });
        try {
            const profId = (await s.post('profiles', { name: 'ATrig', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'ATrig', auto: true, every: 1,
                state: 1, stateEvery: 1, sweep: 1, sweepEvery: 99, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'ATrig room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const states = async () =>
                ((await s.get(`memories?card=0&room=${mroom}`)).json.memories || []).filter(m => m.type === 'state');
            await s.post('say', { room: mroom, text: 'Wren settles into the kitchen.' });
            await until(async () => (await states()).length === 2 ? true : null, 'first snapshot');
            assert.equal(auditCalls, 0); // add-only diff — nothing contradicted, no audit
            await s.post('say', { room: mroom, text: 'Wren says she never left the floor.' });
            const all = await until(async () => {
                const st = await states();
                return st.some(m => m.content === 'Wren — on the floor' && !m.superseded_by_memories_id_fk) ? st : null;
            }, 'audit-corrected row');
            assert.equal(auditCalls, 1);
            const carry = all.find(m => m.content === 'Wren — being carried downstairs');
            const floor = all.find(m => m.content === 'Wren — on the floor');
            assert.equal(carry.superseded_by_memories_id_fk, floor.memories_id_pk);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('state audit corrects rows the pass anchored on (#303)', async () => {
        // The pass sees its own previous set — the mock makes it carry the
        // stale set forward verbatim (the anchoring failure the audit is
        // for). The audit runs on the same sweep cadence and applies the
        // chat's truth: fix supersedes, retract tombstones.
        const ext = await mockLLM(body => {
            if (body.includes('audit scene-state'))
                return '- [fix] blue tin — in the cupboard\n- [retract] hearth fire\n- [fix] nobody — dropped unknown subject';
            if (body.includes('keyed set'))
                return '{"blue tin":"on the counter","hearth fire":"burning"}';
            if (body.includes('deduplicate')) return '- none';
            return '- [fact] Wren hums. (triggers: hum)';
        });
        try {
            const profId = (await s.post('profiles', { name: 'Audit', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Audit', auto: true, every: 1,
                state: 1, stateEvery: 1, sweep: 1, sweepEvery: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Audit room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const states = async () =>
                ((await s.get(`memories?card=0&room=${mroom}`)).json.memories || []).filter(m => m.type === 'state');
            await s.post('say', { room: mroom, text: 'Wren put the blue tin away in the cupboard, and the fire has gone out.' });
            const all = await until(async () => {
                const st = await states();
                const live = st.filter(m => !m.superseded_by_memories_id_fk);
                return live.length === 1 && live[0].content === 'blue tin — in the cupboard' ? st : null;
            }, 'audited state set');
            // The fix superseded the stale row (chain kept for history)…
            const tin = all.filter(m => m.state_key === 'blue tin');
            const liveTin = tin.find(m => !m.superseded_by_memories_id_fk);
            const oldTin = tin.find(m => m.superseded_by_memories_id_fk);
            assert.equal(oldTin?.content, 'blue tin — on the counter');
            assert.equal(oldTin?.superseded_by_memories_id_fk, liveTin.memories_id_pk);
            // …the retract tombstoned the fire (self-pointing supersede)…
            const fire = all.find(m => m.state_key === 'hearth fire');
            assert.equal(fire.superseded_by_memories_id_fk, fire.memories_id_pk);
            // …and the unmatched subject created nothing.
            assert.ok(!all.some(m => m.state_key === 'nobody'));
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('state audit spends the profile generation budget, not a fixed cap', async () => {
        // The audit used to cap at 800 tokens whatever the profile said. It
        // now spends the same budget as every other memory call: the
        // profile's generation budget — or, when the profile opts into
        // unlimited, the connection ceiling (a non-positive max_tokens is
        // the caller's "no cap" opt-in: it never reaches the wire, since
        // OpenAI-style endpoints reject it — the field is omitted).
        for (const [profile, want] of [[{}, 2000], [{ genBudget: 650 }, 650], [{ unlimited: true }, 2048]]) {
            const ext = await mockLLM(body => {
                if (body.includes('audit scene-state')) return '- none';
                if (body.includes('keyed set')) return '{"blue tin":"on the counter"}';
                if (body.includes('deduplicate')) return '- none';
                return '- [fact] Wren hums. (triggers: hum)';
            });
            try {
                const profId = (await s.post('profiles', { name: 'Budget', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
                const mp = (await s.post('memprofiles', { name: 'Budget', auto: true, every: 1,
                    state: 1, stateEvery: 1, sweep: 1, sweepEvery: 1, profileId: profId, ...profile })).json.id;
                const mroom = (await s.post('rooms', { name: 'Budget room' })).json.id;
                await s.post('room/memsettings', { room: mroom, memProfile: mp });
                await s.post('say', { room: mroom, text: 'Wren put the blue tin away in the cupboard.' });
                const audit = await until(async () => ext.requests
                    .map(r => JSON.parse(r.body))
                    .find(b => b.messages?.[0]?.content?.includes('audit scene-state')) || null, 'state audit request');
                assert.equal(audit.max_tokens, want, JSON.stringify(profile));
                await s.post('rooms/delete', { id: mroom });
            } finally { await ext.close(); }
        }
    });

    test('state pass drops container-keyed occupancy rows', async () => {
        // "beanbag: has admin on it" is the occupant's location keyed
        // backwards — the fact belongs under the occupant ("admin: on the
        // beanbag"). The prompt bans the form; the writer drops it.
        const ext = await mockLLM(body => body.includes('keyed set')
            ? '{"admin":"on the beanbag","beanbag":"has admin on it","the hat":"on admin\'s head","blue tin":"on the counter"}'
            : '- [event] A filler beat. (triggers: filler)');
        try {
            const profId = (await s.post('profiles', { name: 'Occ', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Occ', every: 1,
                state: 1, stateEvery: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Occ room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const states = async () =>
                ((await s.get(`memories?card=0&room=${mroom}`)).json.memories || []).filter(m => m.type === 'state');
            await s.post('say', { room: mroom, text: 'scene one' });
            const live = await until(async () => {
                const st = await states();
                return st.length === 3 ? st : null;
            }, 'filtered snapshot');
            const byKey = Object.fromEntries(live.map(m => [m.state_key, m]));
            assert.equal(byKey['admin'].content, 'admin — on the beanbag');
            assert.ok(!byKey['beanbag']); // occupant-as-keyed-container dropped
            // Member-named value is fine when the fact is the key's own —
            // the hat's location IS "on admin's head".
            assert.equal(byKey['the hat'].content, "the hat — on admin's head");
            assert.equal(byKey['blue tin'].content, 'blue tin — on the counter');
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('state pass inverts occupant claims into per-member rows', async () => {
        // "duvet: covering admin" is a member's location keyed to the
        // container — if the member leaves, only a full-value rewrite could
        // fix it, which the model may not bother with. The writer inverts
        // it to a per-member row ("admin — under the duvet") so a departure
        // supersedes the member's own key, and the container row never
        // exists to go stale. The model's own row for a member wins.
        let stateCalls = 0;
        const ext = await mockLLM(body => body.includes('keyed set')
            ? (++stateCalls === 1
                ? '{"duvet":"covering admin and the hat","blue tin":"on the counter"}'
                // Pass two: admin left — but the model also carried the stale
                // duvet row forward verbatim. Her own key wins the conflict
                // and the stale container row still drops.
                : '{"admin":"in the kitchen","duvet":"covering admin and the hat","blue tin":"on the counter"}')
            : '- [event] A filler beat. (triggers: filler)');
        try {
            const profId = (await s.post('profiles', { name: 'Inv', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Inv', every: 1,
                state: 1, stateEvery: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Inv room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const states = async () =>
                ((await s.get(`memories?card=0&room=${mroom}`)).json.memories || []).filter(m => m.type === 'state');
            await s.post('say', { room: mroom, text: 'scene one' });
            // Pass one: the duvet row inverts to a member row for admin —
            // "the hat" isn't a member so it earns nothing.
            const first = await until(async () => {
                const st = await states();
                return st.length === 2 ? st : null;
            }, 'inverted snapshot');
            const byKey = Object.fromEntries(first.map(m => [m.state_key, m]));
            assert.equal(byKey['admin'].content, 'admin — under the duvet');
            assert.ok(!byKey['duvet']);
            const adminRow = byKey['admin'];
            await s.post('say', { room: mroom, text: 'scene two' });
            const all = await until(async () => {
                const st = await states();
                const live = st.filter(m => !m.superseded_by_memories_id_fk);
                return live.some(m => m.state_key === 'admin' && m.content === 'admin — in the kitchen') ? st : null;
            }, 'departure diff');
            const live = all.filter(m => !m.superseded_by_memories_id_fk);
            const liveByKey = Object.fromEntries(live.map(m => [m.state_key, m]));
            assert.ok(!liveByKey['duvet']);
            const oldAdmin = all.find(m => m.memories_id_pk === adminRow.memories_id_pk);
            assert.equal(oldAdmin.superseded_by_memories_id_fk, liveByKey['admin'].memories_id_pk);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('state pass fuzzy-chains a renamed subject key instead of tombstone+insert', async () => {
        // The extractor paraphrased a subject between passes — "Buddy's ear"
        // → "Buddy". Without the fuzzy fallback that's a retraction plus a
        // fresh row for one unchanging subject; the fuzzy match chains it.
        let stateCalls = 0;
        const ext = await mockLLM(body => body.includes('keyed set')
            ? (++stateCalls === 1
                ? '{"Buddy\'s ear":"upright, tracking the door","blue tin":"on the counter"}'
                : '{"Buddy":"by the door","blue tin":"on the counter"}')
            : '- [event] A filler beat. (triggers: filler)');
        try {
            const profId = (await s.post('profiles', { name: 'Fuzzy', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Fuzzy', every: 1,
                state: 1, stateEvery: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Fuzzy room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const states = async () =>
                ((await s.get(`memories?card=0&room=${mroom}`)).json.memories || []).filter(m => m.type === 'state');
            await s.post('say', { room: mroom, text: 'scene one' });
            const first = await until(async () => {
                const st = await states();
                return st.length === 2 ? st : null;
            }, 'first snapshot');
            const ear = first.find(m => m.state_key === "Buddy's ear");
            await s.post('say', { room: mroom, text: 'scene two' });
            const all = await until(async () => {
                const st = await states();
                const live = st.filter(m => !m.superseded_by_memories_id_fk);
                return live.some(m => m.state_key === 'Buddy') ? st : null;
            }, 'renamed snapshot');
            const live = all.filter(m => !m.superseded_by_memories_id_fk);
            // "Buddy" chains the old "Buddy's ear" row — an update, not a
            // retraction: the old row points at the new head.
            const newBuddy = live.find(m => m.state_key === 'Buddy');
            const oldEar = all.find(m => m.memories_id_pk === ear.memories_id_pk);
            assert.equal(oldEar.superseded_by_memories_id_fk, newBuddy.memories_id_pk);
            assert.equal(live.length, 2); // Buddy + blue tin
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('extraction is pure-ADD — a stray [supersede] tag stores without retiring', async () => {
        const ext = await mockLLM('- [supersede 1][fact] The blue tin is now empty. (triggers: tin)');
        try {
            const profId = (await s.post('profiles', { name: 'Sup', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Sup', auto: true, every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Sup room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            // A live smart memory a stray tag would once have retired —
            // seeded via the API (origin 'user') then promoted, since
            // extraction is the only producer of 'smart' rows.
            const oldId = (await s.post('memories', { room: mroom, content: 'The blue tin is full of biscuits.', type: 'fact', triggers: 'tin' })).json.id;
            await s.post('memories/update', { id: oldId, origin: 'smart' });
            await s.post('say', { room: mroom, text: 'Wren ate the last biscuit.' });
            const mems = await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.find(x => x.content === 'The blue tin is now empty.') ? m : null;
            }, 'stored memory');
            const old = mems.find(m => m.memories_id_pk === oldId);
            const neu = mems.find(m => m.content === 'The blue tin is now empty.');
            // The tag stripped, the bullet stored — and nothing retired:
            // retirement is the compare stage's job (dedupe/sweep).
            assert.equal(neu.type, 'fact');
            assert.equal(old.superseded_by_memories_id_fk, null);
            // The prompt lists current memories as context — unnumbered,
            // with no tag channel for the writer to retire through.
            assert.match(ext.requests.at(-1).body, /Current memories \(context — do not re-write what is already known\):\\n- The blue tin is full/);
            assert.doesNotMatch(ext.requests.at(-1).body, /supersede/i);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('replies pin their injected context — mem_ctx column and variant m/a', async () => {
        const mroom = (await s.post('rooms', { name: 'Pin room' })).json.id;
        await s.post('members', { room: mroom, cardId: card });
        const memId = (await s.post('memories', { room: mroom, content: 'The chapel hides a tin vault.', type: 'fact', triggers: 'tin' })).json.id;
        const arcId = (await s.post('arcs', { room: mroom, title: 'The vault hunt' })).json.id;
        await s.post('say', { room: mroom, text: 'the tin again' });
        const gen = (await s.post('generate', { room: mroom, card })).json;
        // The original reply's pin: every injected memory + open arc id.
        const ctx = JSON.parse(gen.mem_ctx);
        assert.ok(ctx.m.includes(memId));
        assert.ok(ctx.a.includes(arcId));
        // A swipe regen carries its own pin — and the folded variant 0
        // inherits the original generation's.
        await s.post('messages/swipe', { id: gen.id, dir: 1 });
        const msg = (await s.get(`messages?room=${mroom}`)).json.messages.find(m => m.id === gen.id);
        const swipes = JSON.parse(msg.swipes);
        assert.ok(swipes[1].m.includes(memId));
        assert.ok(swipes[1].a.includes(arcId));
        assert.deepEqual(swipes[0].m, ctx.m);
        assert.deepEqual(swipes[0].a, ctx.a);
        await s.post('rooms/delete', { id: mroom });
    });

    test('extraction auto-dedupes an untagged retelling of a live event', async () => {
        const ext = await mockLLM('- [event] Sir Rackington cleared Buddy and named Blake the flapjack thief. (triggers: flapjack, crumbs, blake, culprit)');
        try {
            const profId = (await s.post('profiles', { name: 'Ded', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Ded', every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Ded room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const oldId = (await s.post('memories', { room: mroom, content: 'A flapjack vanished overnight, leaving crumbs near Buddy.', type: 'event', triggers: 'flapjack,crumbs,buddy,mystery' })).json.id;
            await s.post('memories/update', { id: oldId, origin: 'smart' });
            // No [supersede] tag in the mock — the script must chain the
            // retelling on trigger overlap by itself.
            await s.post('say', { room: mroom, text: 'case closed' });
            const mems = await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                const old = m?.find(x => x.memories_id_pk === oldId);
                return old?.superseded_by_memories_id_fk ? m : null;
            }, 'deduped memory');
            const old = mems.find(m => m.memories_id_pk === oldId);
            const neu = mems.find(m => m.memories_id_pk === old.superseded_by_memories_id_fk);
            assert.match(neu.content, /named Blake the flapjack thief/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('dormancy pruning tombstones unfired smart memories; firing resets the clock', async () => {
        const ext = await mockLLM('- [event] A filler event. (triggers: filler)');
        try {
            const profId = (await s.post('profiles', { name: 'Prn', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Prn', every: 1, profileId: profId, pruneMessages: 5, recent: 0 })).json.id;
            const mroom = (await s.post('rooms', { name: 'Prune room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('members', { room: mroom, cardId: card }); // generate needs a non-persona member
            // Rows the sweep must NOT touch: canon (no triggers — always
            // injected by design) and user memories (origin guard).
            const dormant = (await s.post('memories', { room: mroom, content: 'A stale event nobody mentions.', type: 'event', triggers: 'staleword' })).json.id;
            await s.post('memories/update', { id: dormant, origin: 'smart' });
            const canon = (await s.post('memories', { room: mroom, content: 'The house is old.', type: 'fact' })).json.id;
            await s.post('memories/update', { id: canon, origin: 'smart' });
            const userMem = (await s.post('memories', { room: mroom, content: 'Blake keeps a wrench.', type: 'fact', triggers: 'wrench' })).json.id;
            const fired = (await s.post('memories', { room: mroom, content: 'The flapjack mystery gripped the room.', type: 'event', triggers: 'flapjack' })).json.id;
            await s.post('memories/update', { id: fired, origin: 'smart' });
            // Seeded rows must predate the watermark message's send_date
            // (second resolution) so the age gate can match them.
            await new Promise(r => setTimeout(r, 1100));
            await s.post('say', { room: mroom, text: 'any news on the flapjack?' }); // msg1
            // Fire `fired` — its trigger hits and it makes the prompt, so
            // the sweep stamps last_fired = the room's newest message.
            const g = await s.post('generate', { room: mroom, card });
            assert.equal(g.status, 200); // msg2 = the reply
            for (let i = 0; i < 4; i++) await s.post('say', { room: mroom, text: 'chatter ' + i }); // msgs 3-6
            const get = async id => (await s.get(`memories?card=0&room=${mroom}`)).json.memories.find(x => x.memories_id_pk === id);
            // Watermark is now msg1: dormant (never fired) tombstones while
            // fired's stamp (msg1) is not < the watermark, so it lives.
            await until(async () => (await get(dormant))?.superseded_by_memories_id_fk === dormant || null, 'dormant tombstone');
            const f = await get(fired);
            assert.equal(f.superseded_by_memories_id_fk, null);
            assert.ok(f.last_fired_at, 'firing stamps last_fired_at');
            assert.equal((await get(canon)).superseded_by_memories_id_fk, null);
            assert.equal((await get(userMem)).superseded_by_memories_id_fk, null);
            // One more message pushes the watermark past the stamp — an
            // LRU retire, not an age-based delete.
            await s.post('say', { room: mroom, text: 'even more chatter' }); // msg7
            await until(async () => (await get(fired))?.superseded_by_memories_id_fk === fired || null, 'fired tombstone');
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('cap pressure runs a consolidation sweep before retiring', async () => {
        const ext = await mockLLM('- [event] Something unrelated. (triggers: zzz)');
        try {
            const profId = (await s.post('profiles', { name: 'Cns', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Cns', every: 1, profileId: profId, maxEvent: 2 })).json.id;
            const mroom = (await s.post('rooms', { name: 'Consolid room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            // Two tellings of one event, seeded direct so dedupeNew never
            // scored them at insert. Plus the mock's filler each tick = 3
            // live events > cap 2 — the sweep must merge the pair, not
            // retire a row.
            const e1 = (await s.post('memories', { room: mroom, content: 'A flapjack vanished overnight, leaving crumbs near Buddy.', type: 'event', triggers: 'flapjack,crumbs,buddy,mystery' })).json.id;
            const e2 = (await s.post('memories', { room: mroom, content: 'Rackington named Blake the flapjack thief after the crumbs.', type: 'event', triggers: 'flapjack,crumbs,blake,culprit' })).json.id;
            for (const id of [e1, e2]) await s.post('memories/update', { id, origin: 'smart' });
            await s.post('say', { room: mroom, text: 'tick' });
            const mems = await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.find(x => x.memories_id_pk === e1)?.superseded_by_memories_id_fk === e2 ? m : null;
            }, 'consolidated chain');
            // Chained under the newer telling — NOT self-tombstoned, and
            // the surviving head stays live because the merge satisfied cap.
            assert.equal(mems.find(x => x.memories_id_pk === e1).superseded_by_memories_id_fk, e2);
            assert.equal(mems.find(x => x.memories_id_pk === e2).superseded_by_memories_id_fk, null);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('dedupe does not chain events sharing only possessive fragments', async () => {
        const ext = await mockLLM("- [event] The dog's bone went missing. (triggers: dog's bone, missing)");
        try {
            const profId = (await s.post('profiles', { name: 'Pos', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Pos', every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Pos room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            // Shares only the 's possessive fragment with the incoming row —
            // a junk token, not evidence of a retelling.
            const oldId = (await s.post('memories', { room: mroom, content: "The cat's bowl was filled.", type: 'event', triggers: "cat's bowl, filled" })).json.id;
            await s.post('memories/update', { id: oldId, origin: 'smart' });
            await s.post('say', { room: mroom, text: 'a pet thing happened' });
            await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.some(x => /dog's bone/.test(x.content)) ? m : null;
            }, 'new memory');
            const old = (await s.get(`memories?card=0&room=${mroom}`)).json.memories
                .find(x => x.memories_id_pk === oldId);
            assert.equal(old.superseded_by_memories_id_fk, null); // stays live
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('llm sweep merges duplicates on its own profile and cadence', async () => {
        const ext = await mockLLM('- [event] A filler beat. (triggers: filler)');
        const sw = await mockLLM('- [supersede 1] [supersede 2] Wren keeps biscuits in the blue tin. (triggers: biscuits, tin)');
        try {
            const extId = (await s.post('profiles', { name: 'SweepExt', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const swId = (await s.post('profiles', { name: 'SweepLLM', apiUrl: `${sw.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Swp', every: 1, profileId: extId, sweep: true, sweepEvery: 2, sweepProfileId: swId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Sweep room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            // Two phrasings of one fact, seeded as smart — entries 1) and 2)
            // on the sweep's numbered list.
            const e1 = (await s.post('memories', { room: mroom, content: 'Wren stashes biscuits in the blue tin.', type: 'fact', triggers: 'biscuits,tin' })).json.id;
            const e2 = (await s.post('memories', { room: mroom, content: 'The blue tin is where Wren keeps her biscuits.', type: 'fact', triggers: 'tin,biscuits,wren' })).json.id;
            for (const id of [e1, e2]) await s.post('memories/update', { id, origin: 'smart' });
            // sweepEvery=2 — the first extraction does not call the sweep mock.
            const swCalls = () => sw.requests.filter(r => r.url.endsWith('/chat/completions')).length;
            await s.post('say', { room: mroom, text: 'tick 1' });
            await until(() => ext.requests.filter(r => r.url.endsWith('/chat/completions')).length >= 1 || null, 'first extraction');
            assert.equal(swCalls(), 0);
            await s.post('say', { room: mroom, text: 'tick 2' });
            const mems = await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.find(x => x.memories_id_pk === e1)?.superseded_by_memories_id_fk ? m : null;
            }, 'sweep merge');
            assert.equal(swCalls(), 1);
            // The sweep prompt carries the numbered live list.
            const swReq = JSON.parse(sw.requests.find(r => r.url.endsWith('/chat/completions')).body);
            assert.match(swReq.messages[0].content, /deduplicate stored memories/);
            assert.match(swReq.messages[1].content, /1\) \[fact\] Wren stashes biscuits/);
            // Both seeds retire under the same merged head.
            const e1m = mems.find(x => x.memories_id_pk === e1), e2m = mems.find(x => x.memories_id_pk === e2);
            assert.equal(e1m.superseded_by_memories_id_fk, e2m.superseded_by_memories_id_fk);
            const head = mems.find(x => x.memories_id_pk === e1m.superseded_by_memories_id_fk);
            assert.match(head.content, /keeps biscuits in the blue tin/);
            assert.equal(head.origin, 'smart');
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); await sw.close(); }
    });

    test('variant arc titles advance the open thread instead of duplicating', async () => {
        let n = 0;
        const replies = [
            '- [event] Buddy glared at Karima. (triggers: glare)\n- [arc-open] Buddy vs Karima rivalry — the feud continues',
            '- [event] Buddy lies by the hoop. (triggers: wreath)\n- [arc-open] The wreath project — the hoop waits to be filled',
            '- [event] Buddy delivered fleece. (triggers: fleece)\n- [arc-open] Buddy\'s investment in the wreath — he sourced the green fleece',
            '- [event] A truce. (triggers: truce)\n- [arc-open] Buddy and Karima make up — peace declared',
        ];
        const ext = await mockLLM(() => replies[Math.min(n++, replies.length - 1)]);
        try {
            const profId = (await s.post('profiles', { name: 'ArcVar', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'AV', every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Arc variant room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const buddy = (await s.post('cards', { name: 'Buddy' })).json.id;
            const karima = (await s.post('cards', { name: 'Karima' })).json.id;
            await s.post('members', { room: mroom, cardId: buddy });
            await s.post('members', { room: mroom, cardId: karima });
            let want = 0;
            for (const text of ['they argued', 'hoop sighted', 'fleece fetched', 'made up']) {
                want++;
                await s.post('say', { room: mroom, text });
                await until(() => ext.requests.length >= want || null, 'extraction');
            }
            const arcs = (await s.get(`arcs?room=${mroom}`)).json.arcs;
            assert.equal(arcs.length, 3);
            // Variant title matched the open wreath arc — same arc, new summary.
            const wreath = arcs.find(a => a.title === 'The wreath project');
            assert.match(wreath.summary, /green fleece/);
            // Names never count as shared words: "make up" shares Buddy+Karima
            // with the rivalry arc but nothing else — it opens its own arc
            // and the rivalry's summary is untouched.
            const rivalry = arcs.find(a => a.title === 'Buddy vs Karima rivalry');
            assert.equal(rivalry.summary, 'the feud continues');
            assert.ok(arcs.find(a => a.title === 'Buddy and Karima make up'));
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('llm sweep proposes threads: arc-done folds members, arc-open opens', async () => {
        const ext = await mockLLM('- [event] A filler beat. (triggers: filler)');
        const sw = await mockLLM('- [arc-done 1, 2] The tin caper — Wren hid the tin and Blake found it\n'
            + '- [arc-open 3] The kitchen debt — Wren still owes a wash-up');
        try {
            const extId = (await s.post('profiles', { name: 'SwpArcExt', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const swId = (await s.post('profiles', { name: 'SwpArcLLM', apiUrl: `${sw.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'SwpArc', every: 1, profileId: extId, sweep: true, sweepEvery: 1, sweepProfileId: swId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Sweep arc room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            // Three seeded beats — 1)+2) the completed saga, 3) the still-open one.
            const e1 = (await s.post('memories', { room: mroom, content: 'Wren hid the blue tin under the counter.', type: 'event', triggers: 'tin,hide' })).json.id;
            const e2 = (await s.post('memories', { room: mroom, content: 'Blake found the blue tin behind the flour.', type: 'event', triggers: 'tin,found' })).json.id;
            const e3 = (await s.post('memories', { room: mroom, content: 'Wren promised to wash up the dishes.', type: 'event', triggers: 'dishes,debt' })).json.id;
            for (const id of [e1, e2, e3]) await s.post('memories/update', { id, origin: 'smart' });
            await s.post('say', { room: mroom, text: 'tick' });
            const arcs = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs;
                return a?.length === 2 ? a : null;
            }, 'sweep arcs');
            const done = arcs.find(a => a.title === 'The tin caper');
            const open = arcs.find(a => a.title === 'The kitchen debt');
            // Completed saga: resolved chapter with exactly the cited beats folded.
            assert.equal(done.status, 'resolved');
            assert.equal(done.origin, 'smart');
            assert.equal(done.mems.length, 2);
            assert.deepEqual(done.mems.map(m => m.id).sort(), [e1, e2].sort());
            // Still-open situation: an open thread — its member stays live standalone.
            assert.equal(open.status, 'open');
            assert.equal(open.origin, 'smart');
            assert.equal(open.mems.length, 0);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); await sw.close(); }
    });

    test('context threshold alone triggers extraction when the interval is unmet', async () => {
        const ext = await mockLLM('- [fact] threshold fact. (triggers: threshold)');
        try {
            const profId = (await s.post('profiles', { name: 'Thr', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            // Interval 100 can never be met here — only the % of max_context
            // accumulated since the watermark can fire the pass.
            const mp = (await s.post('memprofiles', { name: 'Thr', every: 100, contextThreshold: 1, activity: true, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Threshold room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const st = await openStream(s, mroom);
            await s.post('say', { room: mroom, text: 'short beat' }); // ~2 tok — far under 1%
            // tok = chars/4; 1% of the default 6400 max_context needs ≥64 tok.
            await s.post('say', { room: mroom, text: 'x'.repeat(400) });
            await until(() => ext.requests.length || null, 'threshold-triggered pass');
            // Exactly one request total — the short say above never fired a
            // pass, and its text still joined the extracted span.
            assert.equal(ext.requests.filter(r => r.url.endsWith('/chat/completions')).length, 1);
            assert.match(JSON.parse(ext.requests.at(-1).body).messages.at(-1).content, /short beat/);
            // The pass signals activity over SSE: start (mem_activity) → done.
            const ev = await st.readFor('"phase":"done"', 'mem done event');
            assert.ok(ev.includes('"phase":"start"'));
            await st.cancel();
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('a failed pass does not advance the watermark — the next pass re-reads the span', async () => {
        let n = 0;
        const ext = await mockLLM(() => ++n <= 2 ? { content: '' } : '- [fact] span fact lands. (triggers: span)');
        try {
            const profId = (await s.post('profiles', { name: 'WM', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'WM', every: 1, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Watermark room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            await s.post('say', { room: mroom, text: 'first beat' });
            // llmCall retries once in-call: two attempts, both empty → the
            // pass no-ops and mem_last_messages_id_fk stays put.
            await until(() => ext.requests.length >= 2 || null, 'two failed attempts');
            await s.post('say', { room: mroom, text: 'second beat' });
            const mems = await until(async () => {
                const m = (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
                return m?.length ? m : null;
            }, 'memory after retry');
            assert.equal(mems[0].content, 'span fact lands.');
            // The retrying pass re-read from the stale watermark: both beats
            // are in its excerpt.
            const retryReq = JSON.parse(ext.requests.at(-1).body);
            assert.match(retryReq.messages.at(-1).content, /first beat/);
            assert.match(retryReq.messages.at(-1).content, /second beat/);
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('per-type cap tombstones the oldest live memory of that type', async () => {
        const ext = await mockLLM('- [event] A distinct newer happening. (triggers: happening)');
        try {
            const profId = (await s.post('profiles', { name: 'Cap', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Cap', every: 1, profileId: profId, maxEvent: 1 })).json.id;
            const mroom = (await s.post('rooms', { name: 'Cap room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            // Live smart event with disjoint triggers — the consolidation
            // sweep can't merge the pair, so the cap itself must retire one.
            const old = (await s.post('memories', { room: mroom, content: 'An older unrelated episode.', type: 'event', triggers: 'zephyr' })).json.id;
            await s.post('memories/update', { id: old, origin: 'smart' });
            await s.post('say', { room: mroom, text: 'tick' });
            const get = async () => (await s.get(`memories?card=0&room=${mroom}`)).json.memories;
            await until(async () =>
                (await get()).find(x => x.memories_id_pk === old)?.superseded_by_memories_id_fk === old || null,
                'oldest event tombstoned');
            const fresh = (await get()).find(x => /newer happening/.test(x.content));
            assert.equal(fresh.superseded_by_memories_id_fk, null); // newest keeps its slot
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('stale-snapshot refresh carries the silence lapse — the scene drifts over quiet hours', async () => {
        // Own server: the test backdates rows directly so refreshStaleState
        // sees a >30min-old snapshot and a multi-hour silence.
        const dir = tmp('data');
        const srv = await boot(dir);
        await srv.login('admin');
        const stateBodies = [];
        const ext = await mockLLM(body => body.includes('keyed set')
            ? (stateBodies.push(body), '{"Wren":"drifted to the sofa"}')
            : '- [event] A filler beat. (triggers: filler)');
        try {
            const profId = (await srv.post('profiles', { name: 'Drift', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await srv.post('memprofiles', { name: 'Drift', every: 1,
                state: 1, stateEvery: 1, profileId: profId })).json.id;
            const mroom = (await srv.post('rooms', { name: 'Drift room' })).json.id;
            await srv.post('room/memsettings', { room: mroom, memProfile: mp });
            const cardId = (await srv.post('cards', { name: 'Wren' })).json.id;
            await srv.post('members', { room: mroom, cardId });
            await srv.post('say', { room: mroom, text: 'scene one' });
            await until(() => stateBodies.length === 1 ? true : null, 'first snapshot');
            assert.ok(!stateBodies[0].includes('passed in silence')); // cadence passes never lapse
            // The mock logs the request before the pass commits — wait for
            // the live row or the rewind below misses it: refresh then
            // reads stAt=0 (an epoch lapse) or finds fresh rows and skips.
            await until(async () => (await srv.get(`memories?card=0&room=${mroom}`)).json.memories
                .some(m => m.type === 'state' && !m.superseded_by_memories_id_fk) || null, 'first snapshot commit');
            // Rewind 3h: snapshot and the last message both stale — the chat
            // has been silent since.
            const old = new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 19).replace('T', ' ');
            const db = new DatabaseSync(path.join(dir, 'app.db'), { timeout: 5000 });
            db.prepare('UPDATE memories SET created=?').run(old);
            db.prepare('UPDATE messages SET send_date=?').run(old);
            // The resume message is inserted, not said — say fires a cadence
            // pass that could commit before generate's stale read and
            // suppress the refresh this test exists to check.
            db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text) VALUES (?,?,?)').run(mroom, cardId, 'hello again');
            db.close();
            assert.equal((await srv.post('generate', { room: mroom, card: cardId })).status, 200);
            const lapse = stateBodies.find(b => b.includes('passed in silence'));
            assert.ok(lapse, 'refresh pass should carry the lapse instruction');
            assert.match(lapse, /About 3 hours passed in silence/);
            // And the drifted position is live state, injected into replies.
            const st = (await srv.get(`memories?card=0&room=${mroom}`)).json.memories
                .filter(m => m.type === 'state' && !m.superseded_by_memories_id_fk);
            assert.ok(st.some(m => m.content === 'Wren — drifted to the sofa'));
        } finally { await srv.stop(); await ext.close(); }
    });

    test('opening a quiet room drifts its frozen scene — view-refresh carries the silence', async () => {
        const dir = tmp('data');
        const srv = await boot(dir);
        await srv.login('admin');
        const stateBodies = [];
        const ext = await mockLLM(body => body.includes('keyed set')
            ? (stateBodies.push(body), '{"Wren":"drifted to the sofa"}')
            : '- [event] A filler beat. (triggers: filler)');
        try {
            const profId = (await srv.post('profiles', { name: 'DriftV', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await srv.post('memprofiles', { name: 'DriftV', every: 1,
                state: 1, stateEvery: 1, profileId: profId })).json.id;
            const mroom = (await srv.post('rooms', { name: 'Drift-view room' })).json.id;
            await srv.post('room/memsettings', { room: mroom, memProfile: mp });
            const cardId = (await srv.post('cards', { name: 'Wren' })).json.id;
            await srv.post('members', { room: mroom, cardId });
            await srv.post('say', { room: mroom, text: 'scene one' });
            await until(() => stateBodies.length === 1 ? true : null, 'first snapshot');
            // Same committed-row wait — the view-refresh must see pass 1's
            // rows, not a mid-flight pass (stAt=0 lapses as an epoch drift,
            // and the try-latch blocks a correct retry for 30min).
            await until(async () => (await srv.get(`memories?card=0&room=${mroom}`)).json.memories
                .some(m => m.type === 'state' && !m.superseded_by_memories_id_fk) || null, 'first snapshot commit');
            // Rewind 2h: snapshot and the last message both stale — nobody
            // speaks, the room just gets opened.
            const old = new Date(Date.now() - 2 * 36e5).toISOString().slice(0, 19).replace('T', ' ');
            const db = new DatabaseSync(path.join(dir, 'app.db'), { timeout: 5000 });
            db.prepare('UPDATE memories SET created=?').run(old);
            db.prepare('UPDATE messages SET send_date=?').run(old);
            db.close();
            await srv.get(`room?id=${mroom}`);
            const lapse = await until(() => stateBodies.find(b => b.includes('passed in silence')) || null, 'view lapse pass');
            assert.match(lapse, /About 2 hours passed in silence/);
            const st = (await srv.get(`memories?card=0&room=${mroom}`)).json.memories
                .filter(m => m.type === 'state' && !m.superseded_by_memories_id_fk);
            assert.ok(st.some(m => m.content === 'Wren — drifted to the sofa'));
        } finally { await srv.stop(); await ext.close(); }
    });

    test('arc close retitles the record to what the thread became', async () => {
        const ext = await mockLLM(body => {
            const sys = JSON.parse(body).messages[0].content;
            if (sys.includes('file stored memories')) return 'Members: none';
            if (sys.includes('chronicler')) return 'Wren lost the trial but kept the spoon.\nTitle: The Spoon Verdict';
            return 'A filler beat. (triggers: filler)';
        });
        try {
            const profId = (await s.post('profiles', { name: 'Retitle', apiUrl: `${ext.url}/v1`, model: 'mock-7b' })).json.id;
            const mp = (await s.post('memprofiles', { name: 'Retitle', every: 1, profileId: profId, arcProfileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Retitle room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const arcId = (await s.post('arcs', { room: mroom, title: 'The Tea Protocol' })).json.id;
            await s.post('say', { room: mroom, text: 'the verdict came down' });
            await s.post('arcs/resolve', { id: arcId });
            const arc = await until(async () => {
                const a = (await s.get(`arcs?room=${mroom}`)).json.arcs[0];
                return a?.summary?.includes('spoon') ? a : null;
            }, 'consolidated summary');
            // The drifted title is renamed; the summary carries no Title line.
            assert.equal(arc.title, 'The Spoon Verdict');
            assert.equal(arc.summary, 'Wren lost the trial but kept the spoon.');
            await s.post('rooms/delete', { id: mroom });
        } finally { await ext.close(); }
    });

    test('save-and-regen refreshes the AI replies after an edit, in order', async () => {
        const r2 = (await s.post('rooms', { name: 'Regen room' })).json.id;
        const vesper = (await s.post('cards', { name: 'Vesper' })).json.id;
        try {
            await s.post('members', { room: r2, cardId: card });
            await s.post('members', { room: r2, cardId: vesper });
            const said = (await s.post('say', { room: r2, text: 'the tin was green' })).json;
            await s.post('generate', { room: r2, card });
            await s.post('generate', { room: r2, card: vesper });
            // A human line ends the run — replies past it must not regen.
            await s.post('say', { room: r2, text: 'humans keep talking' });
            await s.post('generate', { room: r2, card });
            const before = llm.requests.length;
            const up = await s.post('messages/update', { id: said.id, text: 'the tin was RED', regen: true });
            assert.equal(up.status, 200);
            const tail = await until(async () => {
                const ai = (await s.get(`room?id=${r2}`)).json.messages.filter(m => m.kind === 'ai');
                return ai.length === 3 && ai.slice(0, 2).every(m => (m.swipes ? JSON.parse(m.swipes).length : 0) === 2) ? ai : null;
            }, 'regen variants');
            assert.equal(tail[2].swipes || null, null); // past the human break — untouched
            // The run regenerated in original speaking order, and the
            // first regen already saw the edited text.
            const gens = llm.requests.slice(before).filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
            assert.equal(gens.length, 2);
            assert.deepEqual(gens.map(g => g.messages.at(-1).content.split('\n\n').at(-1)), ['Kira:', 'Vesper:']);
            assert.ok(JSON.stringify(gens[0]).includes('the tin was RED'));
        } finally {
            await s.post('rooms/delete', { id: r2 });
            await s.post('cards/delete', { id: vesper });
        }
    });

    test('swipe/edit rewrite canon: the old variant\'s extraction retracts and the window re-reads', async () => {
        // One mock serves both the reply connection and the extraction
        // profile — extraction calls carry the 'Recent chat:' excerpt,
        // replies don't. The bullet echoes which variant it read so
        // retract/restore is observable by memory id.
        let variant = 0;
        const llm = await mockLLM(body => {
            if (body.includes('Recent chat:'))
                return `- [event] chat saw variant ${body.match(/Variant (\d+)/)?.[1] || '0'}. (triggers: variant)`;
            return { content: `Variant ${++variant}`, reasoning: `t${variant}` };
        });
        try {
            const profId = (await s.post('profiles', { name: 'Canon', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
            await s.post('profiles/activate', { id: profId });
            const mp = (await s.post('memprofiles', { name: 'Canon', auto: true, every: 1, activity: true, profileId: profId })).json.id;
            const mroom = (await s.post('rooms', { name: 'Canon room' })).json.id;
            await s.post('room/memsettings', { room: mroom, memProfile: mp });
            const kira = (await s.post('cards', { name: 'Kira', description: 'Kira.' })).json.id;
            await s.post('members', { room: mroom, cardId: kira });
            const mems = async () => (await s.get(`memories?card=0&room=${mroom}`)).json.memories
                .filter(m => m.origin === 'smart' && /variant/.test(m.content));
            const live = async txt => (await mems()).find(m => m.content.includes(txt) && !m.superseded_by_memories_id_fk);
            const extCalls = () => llm.requests.filter(r => r.body.includes('Recent chat:')).length;

            // Pass 1 extracts the say; pass 2 the reply — wait between so
            // the runs don't overlap windows.
            const said = await s.post('say', { room: mroom, text: 'hello' });
            const v0 = await until(async () => await live('variant 0') || null, 'variant-0 memory');
            const gen = await s.post('generate', { room: mroom, card: kira }); // 'Variant 1'
            const mid = gen.json.id;
            const v1 = await until(async () => await live('variant 1') || null, 'variant-1 memory');

            // Swipe past the end → 'Variant 2': the run that read Variant 1
            // retracts (self-supersede + retracted flag) and the window
            // re-reads — a fresh extraction call and a new memory row.
            const callsBefore = extCalls();
            assert.equal((await s.post('messages/swipe', { id: mid, dir: 1 })).status, 200);
            const v2 = await until(async () => await live('variant 2') || null, 'variant-2 memory');
            const dead = (await mems()).find(m => m.id === v1.id);
            assert.equal(dead.superseded_by_memories_id_fk, dead.id, 'old variant\'s memory should tombstone');
            assert.equal(dead.retracted, 1);
            assert.ok(extCalls() > callsBefore, 'a re-read should have fired');

            // Flip back → the window's text matches the original run
            // again: its memories restore verbatim (same ids) and no
            // extraction call fires — a lookup, not a re-read.
            const callsAtFlip = extCalls();
            assert.equal((await s.post('messages/swipe', { id: mid, dir: -1 })).status, 200);
            await until(async () => !(await mems()).find(m => m.id === v1.id).superseded_by_memories_id_fk || null,
                'variant-1 memory restored');
            assert.equal((await mems()).find(m => m.id === v1.id).retracted, 0);
            assert.equal((await mems()).find(m => m.id === v2.id).retracted, 1);
            assert.equal(extCalls(), callsAtFlip, 'flip-back restores instead of re-reading');

            // Editing a message inside an extracted window rewrites it too —
            // the old run's memory is out of live canon and a fresh row
            // takes its place. (v0's row may already be auto-superseded by
            // a retelling rather than flagged retracted — dead either way.)
            await s.post('messages/update', { id: said.json.id, text: 'hey there' });
            await until(async () => await live('variant 0').then(m => m && m.id !== v0.id ? m : null) || null,
                're-read after edit');
            assert.ok((await mems()).find(m => m.id === v0.id).superseded_by_memories_id_fk);
            await s.post('rooms/delete', { id: mroom });
            await s.post('cards/delete', { id: kira });
        } finally { await llm.close(); }
    });
});

describe('spontaneous chat sweep (#231)', () => {
    let srv, mllm;
    before(async () => {
        mllm = await mockLLM('Kira: Speaking up on my own!');
        srv = await boot(tmp('sweep'), { BOLLOCKS_CHATSWEEP_MS: '300' });
        await srv.login('admin');
        await srv.post('profiles', { name: 'Mock', apiUrl: `${mllm.url}/v1`, model: 'mock-7b' });
    });
    after(async () => { await srv.stop(); await mllm.close(); });

    test('a linked, quiet room fires an unprompted AI reply — capped by max_chain', async () => {
        const prof = (await srv.post('chatprofiles', { name: 'Chatty', after: 1, jitter: 0, maxChain: 2 })).json.id;
        const room = (await srv.post('rooms', { name: 'Sweep room' })).json.id;
        const card = (await srv.post('cards', { name: 'Kira' })).json.id;
        await srv.post('members', { room, cardId: card });
        await srv.post('members/talkativeness', { room, cardId: card, value: 100 });
        await srv.post('room/chatsettings', { room, chatProfile: prof });
        await srv.post('say', { room, text: 'quiet start' });

        const aiCount = async () =>
            (await srv.get(`messages?room=${room}`)).json.messages.filter(m => m.kind === 'ai').length;
        await until(async () => (await aiCount()) >= 1 ? true : null, 'first spontaneous reply');
        // Second fires too (chain 2 allowed) — then the cap holds forever.
        await until(async () => (await aiCount()) >= 2 ? true : null, 'second spontaneous reply');
        await new Promise(r => setTimeout(r, 2500));
        assert.equal(await aiCount(), 2, 'max_chain caps the monologue at 2');
        // The spontaneity nudge rode the last prompt — and did not also
        // steer the model to answer the absent human's latest line.
        const last = mllm.requests.map(r => JSON.parse(r.body)).at(-1);
        const final = last.messages.at(-1).content;
        assert.match(final, /quiet for .*nobody prompted you/);
        assert.match(final, /On your own initiative/);
        assert.match(final, /may be away/);
        assert.doesNotMatch(final, /latest line/);
        assert.match(final, /Kira:$/);
    });

    test('an all-agent room never sweeps an unprompted prompt at the agent (#500)', async () => {
        const prof = (await srv.post('chatprofiles', { name: 'Chatty2', after: 1, jitter: 0, maxChain: 2 })).json.id;
        const room = (await srv.post('rooms', { name: 'Agent sweep room' })).json.id;
        const agent = (await srv.post('cards', { name: 'Agent', acp_command: `${process.execPath} ${FAKE_ACP}` })).json.id;
        await srv.post('members', { room, cardId: agent });
        await srv.post('members/talkativeness', { room, cardId: agent, value: 100 });
        await srv.post('room/chatsettings', { room, chatProfile: prof });
        await srv.post('say', { room, text: 'quiet start' });
        await new Promise(r => setTimeout(r, 1500));
        const msgs = (await srv.get(`messages?room=${room}`)).json.messages;
        assert.ok(!msgs.some(m => m.kind === 'ai'), 'the agent was never sweep candidacy');
    });

    test('rooms with no chat profile never fire', async () => {
        const room = (await srv.post('rooms', { name: 'Silent room' })).json.id;
        const card = (await srv.post('cards', { name: 'Kira2' })).json.id;
        await srv.post('members', { room, cardId: card });
        await srv.post('say', { room, text: 'nobody home' });
        await new Promise(r => setTimeout(r, 1200));
        const msgs = (await srv.get(`messages?room=${room}`)).json.messages;
        assert.ok(!msgs.some(m => m.kind === 'ai'), 'unlinked room stayed silent');
    });
});
