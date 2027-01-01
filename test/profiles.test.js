// Connection page APIs: api_profiles (CRUD, activate, key secrecy),
// /api/models proxying, and mem_profiles with room assignment.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, tmp, mockLLM } from './helpers.js';

let s;
let llm;
before(async () => {
    s = await boot(tmp('data'));
    llm = await mockLLM();
    await s.login('admin');
});
after(async () => { await s.stop(); await llm.close(); });

describe('api and memory profiles', () => {
    test('profile CRUD; first is auto-active; key never leaves the API', async () => {
        const p1 = (await s.post('profiles', { name: 'Mock', apiUrl: `${llm.url}/v1`, model: 'mock-7b', key: 'secret', grp: 'Local' })).json.id;
        const p2 = (await s.post('profiles', { name: 'Second', apiUrl: 'http://127.0.0.1:9/v1', model: 'm' })).json.id;
        let profiles = (await s.get('profiles')).json.profiles;
        assert.equal(profiles.find(p => p.id === p1).active, 1);
        assert.equal(profiles.find(p => p.id === p2).active, 0);
        assert.equal(profiles.find(p => p.id === p1).grp, 'Local');
        assert.equal(profiles.find(p => p.id === p2).grp, '');
        assert.ok(profiles.every(p => !('key' in p) && p.has_key !== undefined), 'api key must not be exposed');

        assert.equal((await s.post('profiles/activate', { id: p2 })).status, 200);
        profiles = (await s.get('profiles')).json.profiles;
        assert.deepEqual(profiles.map(p => [p.id, p.active]), [[p1, 0], [p2, 1]]);
        assert.equal((await s.post('profiles/activate', { id: p1 })).status, 200);

        assert.equal((await s.post('profiles/update', { id: p2, name: 'Second2', apiUrl: 'http://x/v1', model: 'y', grp: '  Remote ' })).status, 200);
        assert.equal((await s.get('profiles')).json.profiles.find(p => p.id === p2).grp, 'Remote');
        assert.equal((await s.post('profiles/delete', { id: p2 })).status, 200);

        const dup = await s.post('profiles/duplicate', { id: p1 });
        assert.equal(dup.status, 200);
        const copy = (await s.get('profiles')).json.profiles.find(p => p.id === dup.json.id);
        assert.equal(copy.name, 'Mock (copy)');
        assert.equal(copy.model, 'mock-7b');
        assert.equal(copy.grp, 'Local');   // group copied
        assert.equal(copy.active, 0);      // clones never steal the active flag
        assert.equal(copy.has_key, 1);     // key copied server-side
        assert.equal((await s.post('profiles/duplicate', { id: p1 + 9999 })).status, 404);
        assert.equal((await s.post('profiles/delete', { id: dup.json.id })).status, 200);
    });

    test('max_response 0 persists — the no-cap ceiling survives save and reload', async () => {
        const p = (await s.post('profiles', { name: 'Ceils', apiUrl: 'http://x/v1', model: 'm' })).json.id;
        assert.equal((await s.get('profiles')).json.profiles.find(q => q.id === p).max_response, 2048);
        // 0 means "no ceiling" (llmFetch's clamp only fires above it) — it
        // must survive a save and a reload, not be rewritten to the default.
        await s.post('profiles/update', { id: p, maxResponse: 0 });
        assert.equal((await s.get('profiles')).json.profiles.find(q => q.id === p).max_response, 0);
        await s.post('profiles/update', { id: p, maxResponse: 4096 });
        assert.equal((await s.get('profiles')).json.profiles.find(q => q.id === p).max_response, 4096);
        await s.post('profiles/update', { id: p, maxResponse: -5 });
        assert.equal((await s.get('profiles')).json.profiles.find(q => q.id === p).max_response, 0);
        await s.post('profiles/update', { id: p, maxResponse: '' });
        assert.equal((await s.get('profiles')).json.profiles.find(q => q.id === p).max_response, 2048);
        await s.post('profiles/delete', { id: p });
    });

    test('/api/models proxies the connection; failures surface as 502', async () => {
        const r = await s.post('models', { apiUrl: `${llm.url}/v1` });
        assert.equal(r.status, 200);
        assert.deepEqual(r.json.models, ['mock-13b', 'mock-7b']);
        assert.equal((await s.post('models', {})).status, 400);
        assert.equal((await s.post('models', { apiUrl: 'http://127.0.0.1:9/v1' })).status, 502);
    });

    test('/api/profiles/test fires a chat call — typed fields and stored-key fallback', async () => {
        // Unsaved fields alone (no profileId) reach the endpoint as typed.
        let r = await s.post('profiles/test', { apiUrl: `${llm.url}/v1`, model: 'mock-7b' });
        assert.equal(r.json.ok, true);
        assert.equal(r.json.reply, 'Mock reply.');
        assert.ok(r.json.latency >= 0);
        // A saved profile supplies the key when the field is left blank —
        // the endpoint sees the stored bearer, not an empty one.
        const p = (await s.post('profiles', { name: 'TestMe', apiUrl: `${llm.url}/v1`, model: 'mock-7b', key: 'sekret' })).json.id;
        const before = llm.requests.length;
        r = await s.post('profiles/test', { profileId: p });
        assert.equal(r.json.ok, true);
        const sent = llm.requests.slice(before).find(q => q.url.endsWith('/chat/completions'));
        assert.ok(sent, 'test call reached the endpoint');
        assert.equal(sent.headers.authorization, 'Bearer sekret');
        // Validation + failures surface as ok:false, never a thrown 500.
        assert.equal((await s.post('profiles/test', { apiUrl: `${llm.url}/v1` })).json.error, 'model required');
        assert.equal((await s.post('profiles/test', { model: 'm' })).json.error, 'api url required');
        const dead = await s.post('profiles/test', { apiUrl: 'http://127.0.0.1:9/v1', model: 'm' });
        assert.equal(dead.json.ok, false);
        await s.post('profiles/delete', { id: p });
    });

    test('sampling knobs store per profile and reach the request body', async () => {
        const p = (await s.post('profiles', { name: 'Sampler', apiUrl: `${llm.url}/v1`, model: 'mock-7b',
            sampling: { temperature: 1.2, top_p: 0.5, top_k: 40, seed: -1, logit_bias: { '50256': -100 } } })).json.id;
        const stored = (await s.get('profiles')).json.profiles.find(q => q.id === p).sampling;
        assert.equal(stored.temperature, 1.2);
        assert.equal(stored.top_k, 40);
        assert.equal(stored.seed, -1); // the random sentinel stores, generate omits it
        assert.deepEqual(stored.logit_bias, { '50256': -100 });

        // Validation: unknown keys and bad values refuse with 400s.
        assert.equal((await s.post('profiles/update', { id: p, name: 'Sampler', apiUrl: `${llm.url}/v1`, model: 'mock-7b', sampling: { bogus: 1 } })).status, 400);
        assert.equal((await s.post('profiles/update', { id: p, name: 'Sampler', apiUrl: `${llm.url}/v1`, model: 'mock-7b', sampling: { top_p: 2 } })).status, 400);
        assert.equal((await s.post('profiles/update', { id: p, name: 'Sampler', apiUrl: `${llm.url}/v1`, model: 'mock-7b', sampling: { logit_bias: { abc: 1 } } })).status, 400);

        // The test call forwards stored sampling; seed -1 stays server-side.
        await s.post('profiles/test', { profileId: p });
        let body = JSON.parse(llm.requests.at(-1).body);
        assert.equal(body.temperature, 1.2);
        assert.equal(body.top_p, 0.5);
        assert.equal(body.seed, undefined); // -1 is the random sentinel — not sent
        assert.deepEqual(body.logit_bias, { '50256': -100 });
        // Typed sampling wins over the stored map.
        await s.post('profiles/test', { profileId: p, sampling: { temperature: 0.1 } });
        body = JSON.parse(llm.requests.at(-1).body);
        assert.equal(body.temperature, 0.1);
        assert.equal(body.top_p, undefined);

        // Duplicate copies the map; delete drops it from users.settings.
        const dup = (await s.post('profiles/duplicate', { id: p })).json.id;
        assert.equal((await s.get('profiles')).json.profiles.find(q => q.id === dup).sampling.top_k, 40);
        await s.post('profiles/delete', { id: p });
        await s.post('profiles/delete', { id: dup });
        const remaining = (await s.get('profiles')).json.profiles.filter(q => q.sampling && Object.keys(q.sampling).length);
        assert.deepEqual(remaining, []);
    });

    test('chat thinking budget caps reasoning tokens on the wire', async () => {
        const prevActive = (await s.get('profiles')).json.profiles.find(q => q.active)?.id;
        // extra_body carries its own reasoning object — the chat cap must
        // merge INTO it, not replace it.
        const p = (await s.post('profiles', { name: 'Thinker', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('profiles/update', { id: p, extraBody: '{"reasoning":{"effort":"high"}}' });
        await s.post('profiles/activate', { id: p });
        assert.equal((await s.post('profiles/update', { id: p, chat: { context: 4096, response: 700, thinking: 500 } })).status, 200);
        assert.deepEqual((await s.get('profiles')).json.profiles.find(q => q.id === p).chat, { context: 4096, response: 700, thinking: 500 });
        // Validation: unknown budget keys and bad values refuse.
        assert.equal((await s.post('profiles/update', { id: p, chat: { bogus: 1 } })).status, 400);
        assert.equal((await s.post('profiles/update', { id: p, chat: { thinking: -5 } })).status, 400);

        // A real generate call: thinking → reasoning.max_tokens, merged over
        // extra_body's reasoning; response → max_tokens.
        const room = (await s.post('rooms', { name: 'ThinkRoom' })).json.id;
        const card = (await s.post('cards', { name: 'T', description: 'T is {{char}}.' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'hi' });
        llm.requests.length = 0;
        assert.equal((await s.post('generate', { room, card })).status, 200);
        let body = JSON.parse(llm.requests.find(r => r.url.endsWith('/chat/completions')).body);
        assert.equal(body.reasoning.max_tokens, 500);
        assert.equal(body.reasoning.effort, 'high');   // extra_body's reasoning survives the merge
        assert.equal(body.max_tokens, 700);            // chat.response still caps output

        // Cleared budget → no injected reasoning cap, extra_body's stays.
        await s.post('profiles/update', { id: p, chat: {} });
        assert.deepEqual((await s.get('profiles')).json.profiles.find(q => q.id === p).chat, {});
        llm.requests.length = 0;
        assert.equal((await s.post('generate', { room, card })).status, 200);
        body = JSON.parse(llm.requests.find(r => r.url.endsWith('/chat/completions')).body);
        assert.equal(body.reasoning.max_tokens, undefined);
        assert.equal(body.reasoning.effort, 'high');

        await s.post('rooms/delete', { id: room });
        await s.post('cards/delete', { id: card });
        await s.post('profiles/delete', { id: p });
        if (prevActive) await s.post('profiles/activate', { id: prevActive });
    });

    test('name-only creates fill defaults — the budgets-page draft path', async () => {
        // The budgets-page draft saves a bare {name, ...fields} — the create
        // routes fill every column the form doesn't carry.
        const inj = (await s.post('promptprofiles', { name: 'Draft inj' })).json.id;
        const pp = (await s.get('promptprofiles')).json.profiles.find(q => q.prompt_profiles_id_pk === inj);
        assert.equal(pp.name, 'Draft inj');
        assert.equal(pp.prompt_order, null);   // null → canonical order downstream
        assert.equal(pp.include_time, 0);
        const mp = (await s.post('memprofiles', { name: 'Draft mem' })).json.id;
        const mprof = (await s.get('memprofiles')).json.profiles.find(q => q.mem_profiles_id_pk === mp);
        assert.equal(mprof.mem_budget, 800);
        assert.equal(mprof.mem_gen_budget, 2000);
        assert.equal(mprof.mem_recent, 3);
        await s.post('promptprofiles/delete', { id: inj });
        await s.post('memprofiles/delete', { id: mp });
    });

    test('connection groups: add/rename/delete cascade onto members', async () => {
        // grp assigned freehand registers the group automatically.
        const p = (await s.post('profiles', { name: 'G1', apiUrl: 'http://x/v1', grp: 'Alpha' })).json.id;
        let r = await s.get('profiles');
        // 'Local'/'Remote' auto-registered by the CRUD test above.
        assert.deepEqual(r.json.groups, ['Local', 'Remote', 'Alpha']);
        assert.equal((await s.post('profiles/groups', { op: 'add', name: 'Empty' })).status, 200);
        assert.deepEqual((await s.get('profiles')).json.groups, ['Local', 'Remote', 'Alpha', 'Empty']);

        // Rename moves every member and keeps list position; merging
        // into an existing name collapses the two into one.
        assert.equal((await s.post('profiles/groups', { op: 'rename', name: 'Alpha', to: 'Local' })).status, 200);
        r = await s.get('profiles');
        assert.deepEqual(r.json.groups, ['Local', 'Remote', 'Empty']);
        assert.equal(r.json.profiles.find(q => q.id === p).grp, 'Local');
        assert.equal((await s.post('profiles/groups', { op: 'rename', name: 'Nope', to: 'X' })).status, 400);

        // Delete ungroups members; profiles survive.
        assert.equal((await s.post('profiles/groups', { op: 'delete', name: 'Local' })).status, 200);
        r = await s.get('profiles');
        assert.deepEqual(r.json.groups, ['Remote', 'Empty']);
        assert.equal(r.json.profiles.find(q => q.id === p).grp, '');
        assert.equal((await s.post('profiles/groups', { op: 'nonsense', name: 'X' })).status, 400);
        assert.equal((await s.post('profiles/delete', { id: p })).status, 200);
        await s.post('profiles/groups', { op: 'delete', name: 'Empty' });
    });

    test('memprofile CRUD and room assignment', async () => {
        const mp = (await s.post('memprofiles', { name: 'TestMem', every: 5, budget: 400, sweepPrompt: 'Sweep it YOUR way', closePrompt: 'close it', arcMembersPrompt: 'members plz' })).json.id;
        const prof = (await s.get('memprofiles')).json.profiles.find(p => p.mem_profiles_id_pk === mp);
        assert.ok(prof);
        assert.equal(prof.mem_sweep_prompt, 'Sweep it YOUR way'); // prompt dials round-trip (#96)
        assert.equal(prof.mem_close_prompt, 'close it');
        assert.equal(prof.mem_arc_members_prompt, 'members plz');
        assert.equal((await s.post('memprofiles/update', { id: mp, name: 'TestMem2' })).status, 200);
        const room = (await s.post('rooms', { name: 'MP room' })).json.id;
        assert.equal((await s.post('room/memsettings', { room, memProfile: mp })).status, 200);
        assert.equal((await s.get('rooms')).json.rooms.find(r => r.id === room).mem_profiles_id_fk, mp);
        assert.equal((await s.post('memprofiles/delete', { id: mp })).status, 200);
        // Room re-pointed at another profile rather than left dangling.
        assert.notEqual((await s.get('rooms')).json.rooms.find(r => r.id === room).mem_profiles_id_fk, mp);
        await s.post('rooms/delete', { id: room });
    });

    test('memprofile zero caps persist — 0 is "unlimited/off", not blank', async () => {
        const mp = (await s.post('memprofiles', { name: 'ZeroMem' })).json.id;
        assert.equal((await s.post('memprofiles/update', { id: mp, max: 0, maxFact: 0, maxArcs: 0, genBudget: 0, unlimited: 1 })).status, 200);
        const prof = (await s.get('memprofiles')).json.profiles.find(p => p.mem_profiles_id_pk === mp);
        assert.equal(prof.mem_max, 0);
        assert.equal(prof.mem_max_fact, 0);
        assert.equal(prof.mem_max_arcs, 0);
        assert.equal(prof.mem_gen_budget, 0);
        assert.equal(prof.mem_unlimited, 1);
        await s.post('memprofiles/delete', { id: mp });
    });

    test('chatprofile CRUD and room assignment', async () => {
        const cp = (await s.post('chatprofiles', { name: 'Chatty', after: 120, jitter: 30, maxChain: 4 })).json.id;
        const prof = (await s.get('chatprofiles')).json.profiles.find(p => p.chat_profiles_id_pk === cp);
        assert.equal(prof.chat_after, 120);
        assert.equal(prof.chat_max_chain, 4);
        assert.equal((await s.post('chatprofiles/update', { id: cp, name: 'Chattier', maxChain: 2 })).status, 200);
        assert.equal((await s.get('chatprofiles')).json.profiles.find(p => p.chat_profiles_id_pk === cp).chat_max_chain, 2);
        const room = (await s.post('rooms', { name: 'CP room' })).json.id;
        assert.equal((await s.post('room/chatsettings', { room, chatProfile: cp })).status, 200);
        const rm = (await s.get('rooms')).json.rooms.find(r => r.id === room);
        assert.equal(rm.chat_profiles_id_fk, cp);
        assert.equal(rm.chat_profile_name, 'Chattier');
        assert.equal((await s.post('chatprofiles/delete', { id: cp })).status, 200);
        // Room re-pointed at another profile rather than left dangling.
        assert.notEqual((await s.get('rooms')).json.rooms.find(r => r.id === room).chat_profiles_id_fk, cp);
        await s.post('rooms/delete', { id: room });
    });
});
