// ACP agent cards: a card with acp_command is backed by a live agent
// subprocess (JSON-RPC over stdio) instead of an LLM connection. Covers
// the session lifecycle — named-trigger prompts, tool-call sys lines,
// fs/permission client requests, and the /allow /deny /stop answers.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, tmp, until } from './helpers.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-acp-agent.js');

let s, room, card, workdir, capsLog;
const msgs = async (rid = room) => (await s.get(`room?id=${rid}`)).json.messages;
const findMsg = (pred, rid = room) => until(async () => (await msgs(rid)).find(pred), 'room message');
const lastCaps = () => JSON.parse(fs.readFileSync(capsLog, 'utf8').trim().split('\n').at(-1));
before(async () => {
    workdir = tmp('acpwork');
    capsLog = path.join(tmp('caps'), 'caps.log');
    fs.writeFileSync(path.join(workdir, 'hello.txt'), 'hello from the workspace');
    s = await boot(tmp('data'), { BOLLOCKS_ACP_TURN_TIMEOUT_MS: '3000', BOLLOCKS_ACP_CANCEL_GRACE_MS: '500', BOLLOCKS_ACP_PROBE_MS: '500', FAKE_CAPS_LOG: capsLog });
    await s.login('admin');
    room = (await s.post('rooms', { name: 'Agent room' })).json.id;
    card = (await s.post('cards', {
        name: 'Devin',
        acp_command: `${process.execPath} ${FAKE}`,
        acp_cwd: workdir,
    })).json.id;
    await s.post('members', { room, cardId: card });
    await s.post('room/trigger', { room, mode: 'named' });
});
after(async () => { await s.stop(); });

describe('acp agent cards', () => {
    test('a named mention spawns the agent and lands its reply', async () => {
        await s.post('say', { room, text: 'Hey Devin, say hi' });
        const m = await findMsg(x => x.kind === 'ai' && x.name === 'Devin');
        assert.equal(m.text, 'Fake agent reply.');
        // The tool-call update pair landed as sys lines in the
        // 'Name → verb → title' convention.
        const tool = await findMsg(x => x.stype === 'tool' && /Devin → think → ponder the request/.test(x.text));
        assert.ok(tool);
        await findMsg(x => x.stype === 'tool' && /ponder the request → completed/.test(x.text));
        // A local acp_cwd means we serve fs + terminal client-side.
        assert.deepEqual(lastCaps(), { fs: { readTextFile: true, writeTextFile: true }, terminal: true });
    });

    test('a remote-style command spawns even when acp_cwd is not local', async () => {
        // nc/ssh agents live elsewhere — acp_cwd names THEIR dir; the
        // local spawn must not ENOENT when it doesn't exist here.
        const remote = (await s.post('cards', {
            name: 'Remote',
            acp_command: `${process.execPath} ${FAKE}`,
            acp_cwd: '/no/such/dir-on-this-host',
        })).json.id;
        // A second agent can't share the main room — 1:1. Its own room
        // exercises the same path.
        const r2 = (await s.post('rooms', { name: 'Remote room' })).json.id;
        await s.post('members', { room: r2, cardId: remote });
        await s.post('room/trigger', { room: r2, mode: 'named' });
        await s.post('say', { room: r2, text: 'Hey Remote, say hi' });
        const m = await findMsg(x => x.kind === 'ai' && x.name === 'Remote', r2);
        assert.equal(m.text, 'Fake agent reply.');
        // Not-local acp_cwd → no fs/terminal advertised: the agent keeps
        // its own tools on its own host, BOLLOCKS is only the text pipe.
        assert.deepEqual(lastCaps(), { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
        await s.post('rooms/delete', { id: r2 });
        await s.post('cards/delete', { id: remote });
    });

    test('an all-ACP room drops its auto-bound mem profile (#500)', async () => {
        const roomRow = async () => (await s.get('rooms')).json.rooms.find(r => r.id === room);
        // before() seated only the ACP card — the room's auto-bound
        // default profile was dropped to NULL at member-add.
        assert.equal((await roomRow()).mem_profiles_id_fk, null);
        // Under the 1:1 seat rule the only way a room leaves all-ACP is
        // the agent leaving — removing it re-binds the default…
        await s.post('members/remove', { room, cardId: card });
        assert.ok((await roomRow()).mem_profiles_id_fk);
        // …and seating it back drops the room to NULL again.
        await s.post('members', { room, cardId: card });
        assert.equal((await roomRow()).mem_profiles_id_fk, null);
    });

    test('an agent room holds exactly one AI — seating is 1:1 (#500)', async () => {
        // A second non-persona member is refused either way round…
        const plain = (await s.post('cards', { name: 'Plain' })).json.id;
        assert.equal((await s.post('members', { room, cardId: plain })).status, 400);
        const agent2 = (await s.post('cards', { name: 'Agent2', acp_command: `${process.execPath} ${FAKE}` })).json.id;
        assert.equal((await s.post('members', { room, cardId: agent2 })).status, 400);
        // …humans (persona seats) are unaffected — the room's admin is
        // already in, so this is a no-op that still answers 200.
        assert.equal((await s.post('members', { room, userId: 1 })).status, 200);
        // The rule is symmetric: a normal AI'd room refuses the agent.
        const r2 = (await s.post('rooms', { name: 'Room two' })).json.id;
        assert.equal((await s.post('members', { room: r2, cardId: plain })).status, 200);
        assert.equal((await s.post('members', { room: r2, cardId: card })).status, 400);
        // The members payload marks agent rows so the UI can flag them.
        const mems = (await s.get(`room?id=${room}`)).json.members;
        assert.equal(mems.find(m => m.cards_id_fk === card).acp, 1);
        const mems2 = (await s.get(`room?id=${r2}`)).json.members;
        assert.equal(mems2.find(m => m.cards_id_fk === plain).acp, 0);
        await s.post('cards/delete', { id: plain });
        await s.post('cards/delete', { id: agent2 });
        await s.post('rooms/delete', { id: r2 });
    });

    test('the agent sees unseen room lines as "Name: text"', async () => {
        await s.post('say', { room, text: 'Devin, readfile please' });
        const m = await findMsg(x => x.kind === 'ai' && x.name === 'Devin' && x.text.startsWith('Read:'));
        // fs/read_text_file ran server-side, confined to acp_cwd.
        assert.equal(m.text, 'Read: hello from the workspace');
    });

    test('a respawned session gets only the trigger line, not room scrollback', async () => {
        // The remote side holds the room's history — a fresh session's
        // first turn must deliver just the new line, not the room's
        // backlog (the old >0 fetch replayed the OLDEST 30 lines).
        const room2 = (await s.post('rooms', { name: 'Backlog room' })).json.id;
        await s.post('members', { room: room2, cardId: card });
        await s.post('room/trigger', { room: room2, mode: 'named' });
        await s.post('say', { room: room2, text: 'ancient setup chatter' });
        await s.post('say', { room: room2, text: 'more old talk' });
        await s.post('say', { room: room2, text: 'Devin, echo this line' });
        const m = await findMsg(x => x.kind === 'ai' && x.name === 'Devin' && x.text.startsWith('Echo:'), room2);
        assert.match(m.text, /Devin, echo this line/);
        assert.ok(!m.text.includes('ancient setup chatter'), 'no scrollback replay');
        await s.post('rooms/delete', { id: room2 });
    });

    test('permission requests wait for /allow', async () => {
        await s.post('say', { room, text: 'Devin, this needs approval' });
        await findMsg(x => x.stype === 'tool' && /permission → delete everything/.test(x.text));
        const r = await s.post('say', { room, text: '/allow' });
        assert.equal(r.status, 200);
        await findMsg(x => x.kind === 'ai' && x.name === 'Devin' && /granted/.test(x.text));
    });

    test('/deny resolves a pending request as refused', async () => {
        await s.post('say', { room, text: 'Devin, this also needs approval' });
        await findMsg(x => /permission → delete everything — reply/.test(x.text));
        await s.post('say', { room, text: '/deny' });
        await findMsg(x => x.kind === 'ai' && x.name === 'Devin' && /refused/.test(x.text));
    });

    test('/allow errors politely when nothing is pending', async () => {
        const r = await s.post('say', { room, text: '/allow' });
        assert.equal(r.status, 400);
        assert.match(r.json.error, /nothing is waiting/);
    });

    test('a hung turn is cancelled and the session survives (#481)', async () => {
        // 'hang' makes the fake emit tool updates but never answer the
        // prompt — the watchdog's session/cancel should unstick it WITHOUT
        // killing the session.
        await s.post('say', { room, text: 'Devin, hang on this one' });
        await findMsg(x => x.kind === 'sys' && /turn timed out after 3s — cancelling/.test(x.text));
        await findMsg(x => x.kind === 'sys' && /finished \(cancelled\)/.test(x.text));
        // The next mention runs on the SAME live session — count replies
        // so we wait for a NEW one, not the stale one from the first test.
        const replies = async () => (await msgs()).filter(x => x.kind === 'ai' && x.name === 'Devin' && x.text === 'Fake agent reply.').length;
        const before = await replies();
        await s.post('say', { room, text: 'Devin, still there?' });
        await until(async () => (await replies()) > before, 'same-session reply');
    });

    test('a say during a running turn is delivered when the turn drains', async () => {
        // 'hang' wedges the turn (tool updates out, no answer) — a say
        // while it runs must not vanish: when the watchdog drains the
        // turn, the pending retrigger fires a fresh turn whose backlog
        // fetch picks the say up.
        await s.post('say', { room, text: 'Devin, hang again' });
        await findMsg(x => x.kind === 'sys' && /ponder the request/.test(x.text)); // turn is actually running
        const replies = async () => (await msgs()).filter(x => x.kind === 'ai' && x.name === 'Devin' && x.text === 'Fake agent reply.').length;
        const before = await replies();
        await s.post('say', { room, text: 'Devin, hear me while you work?' });
        // Turn 1 dies to the watchdog cancel; the retriggered turn replies
        // on its own — nothing further is said.
        await findMsg(x => x.kind === 'sys' && /turn timed out after 3s — cancelling/.test(x.text));
        await until(async () => (await replies()) > before, 'reply for the mid-turn say');
    });

    test('a turn that ignores the cancel is killed and respawns (#481)', async () => {
        // 'stall' never answers — not even the cancel — so the watchdog
        // must kill the process after the grace window.
        await s.post('say', { room, text: 'Devin, stall completely' });
        await findMsg(x => x.kind === 'sys' && /didn't answer the cancel/.test(x.text));
        // Self-heal: the dead session was dropped, so the next mention
        // spawns a fresh agent and gets a normal reply.
        const replies = async () => (await msgs()).filter(x => x.kind === 'ai' && x.name === 'Devin' && x.text === 'Fake agent reply.').length;
        const before = await replies();
        await until(async () => {
            if ((await replies()) > before) return true;
            await s.post('say', { room, text: 'Devin, wake up' });
            await new Promise(r => setTimeout(r, 300));
            return false;
        }, 'respawned agent reply');
    });

    test('a dead transport is probed on trigger and the session respawns (#481)', async () => {
        const replies = async () => (await msgs()).filter(x => x.kind === 'ai' && x.name === 'Devin').length;
        const n0 = await replies();
        // 'zombie' makes the fake reply, then go fully silent — an idle
        // session whose transport died underneath it (nc lingering with
        // stdin open, the live failure shape).
        await s.post('say', { room, text: 'Devin, go zombie' });
        await until(async () => (await replies()) > n0, 'zombie reply');
        // The next trigger's probe gets silence → kill → respawn → reply.
        await s.post('say', { room, text: 'Devin, you there?' });
        await until(async () => (await replies()) > n0 + 1, 'fresh reply after zombie kill');
    });

    test('/stop cancels the in-flight turn', async () => {
        const r = await s.post('say', { room, text: '/stop' });
        assert.equal(r.status, 200);
    });

    test('the agents endpoint lists cards with session state; wake/stop work (#500)', async () => {
        const r = await s.get('agents');
        const a = r.json.agents.find(x => x.id === card);
        assert.ok(a, 'agent card listed');
        assert.match(a.acp_command, /fake-acp-agent/);
        assert.ok(a.rooms.some(x => x.id === room), 'room membership listed');
        // The zombie test left a live session — it shows with state fields.
        const sess = a.sessions.find(x => x.roomId === room);
        assert.ok(sess && !sess.dead, 'live session listed for the room');
        assert.ok('turnActive' in sess && 'permsPending' in sess && 'lastActivity' in sess);
        // Wake is idempotent on a live session; stop drops it.
        const w = await s.post('agents/session', { cardId: card, room, action: 'wake' });
        assert.equal(w.status, 200);
        const st = await s.post('agents/session', { cardId: card, room, action: 'stop' });
        assert.equal(st.status, 200);
        const r2 = await s.get('agents');
        assert.ok(!r2.json.agents.find(x => x.id === card).sessions.some(x => x.roomId === room),
            'stopped session gone from the list');
        // Waking a card that isn't seated in the room is refused.
        const alien = (await s.post('cards', { name: 'Alien', acp_command: 'true' })).json.id;
        const w2 = await s.post('agents/session', { cardId: alien, room, action: 'wake' });
        assert.equal(w2.status, 400);
        assert.match(w2.json.error, /not in that room/);
        await s.post('cards/delete', { id: alien });
    });

    test('non-acp commands are untouched', async () => {
        const r = await s.post('say', { room, text: '/bogus' });
        assert.equal(r.status, 400);
        assert.match(r.json.error, /unknown command/);
    });
});
