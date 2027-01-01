// Tool-calling: profile opts in via tools=[web_search]; generateReply runs
// the model's tool_calls through the registry and re-asks. The search
// backend is stubbed with a tiny SearXNG-shaped mock.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boot, tmp, mockLLM, asUser, until } from './helpers.js';
import { toolsFor, runTool, toolCatalog } from '../src/lib/tools.js';
import { setParamOverrides, setToolConns, setSearchBackends, setToolDirect, isToolDirect } from '../src/lib/toolcfg.js';
import { db, createUser, migrateSchema } from '../src/db.js';

// A connection object shaped like the api_profiles row generateReply
// builds — the gate reads users_id_fk + api_profiles_id_pk off it. The
// tool_conns table FK-references api_profiles, so the pid needs a row.
const boundConn = (uid, pid, tools) => {
    db.prepare('INSERT OR IGNORE INTO api_profiles (api_profiles_id_pk,users_id_fk,name) VALUES (?,?,?)')
        .run(pid, uid, 'bound' + pid);
    setToolConns(uid, tools);
    return { users_id_fk: uid, api_profiles_id_pk: pid };
};

describe('tool registry', () => {
    test('toolsFor collapses bound tools into the use_tool catalog def', async () => {
        // No owner / no bindings → no tools offered.
        assert.equal(toolsFor({}).length, 0);
        const uid = createUser('gate_' + Date.now(), 'pw');
        assert.equal(toolsFor({ users_id_fk: uid, api_profiles_id_pk: 1 }).length, 0);
        // Binding is per-connection: profile 2 sees them, profile 1 doesn't.
        const conn = boundConn(uid, 2, { web_search: [2], get_time: [2], nope: [2] });
        assert.equal(toolsFor({ users_id_fk: uid, api_profiles_id_pk: 1 }).length, 0);
        const defs = toolsFor(conn);
        assert.equal(defs.length, 1);
        assert.equal(defs[0].function.name, 'use_tool');
        assert.match(defs[0].function.description, /describe:true/);
        // The prompt block lists name+description; use_tool still serves
        // the full index + schemas on demand.
        const cat = toolCatalog(conn);
        assert.deepEqual(cat.map(t => t.name).sort(), ['get_time', 'web_search']);
        assert.match(cat[0].description, /Search the web|current time/i);
        const list = await runTool('use_tool', '{}', conn);
        const listed = JSON.parse(list.slice(list.indexOf('['), list.lastIndexOf(']') + 1));
        assert.deepEqual(listed.map(d => d.name).sort(), ['get_time', 'web_search']);
        assert.ok(listed.find(d => d.name === 'web_search').parameters.required.includes('query'));
        assert.doesNotMatch(list, /nope/);
        // A direct tool_call by an unbound connection is rejected too.
        assert.match(await runTool('web_search', '{"query":"x"}', { users_id_fk: uid, api_profiles_id_pk: 9 }), /Unknown tool/);
    });

    test('direct call style ships the real defs alongside use_tool', () => {
        const uid = createUser('direct_' + Date.now(), 'pw');
        for (const pid of [2, 9])
            db.prepare('INSERT OR IGNORE INTO api_profiles (api_profiles_id_pk,users_id_fk,name) VALUES (?,?,?)')
                .run(pid, uid, 'bound' + pid);
        setToolConns(uid, { get_time: [2, 9], web_search: [2] });
        const conn = { users_id_fk: uid, api_profiles_id_pk: 2 };
        // Default stays catalog.
        assert.deepEqual(toolsFor(conn).map(d => d.function.name), ['use_tool']);
        assert.equal(isToolDirect(conn), false);
        // Flagged: real defs ship (schemas included — no describe hop)
        // with use_tool kept as the index fallback.
        setToolDirect(uid, [2]);
        assert.equal(isToolDirect(conn), true);
        const defs = toolsFor(conn);
        assert.deepEqual(defs.map(d => d.function.name).sort(), ['get_time', 'use_tool', 'web_search']);
        const gt = defs.find(d => d.function.name === 'get_time');
        // Schemas ship, function-level prose stays out — but use_tool's
        // own description remains (it's the index fallback).
        assert.equal(gt.function.description, undefined);
        assert.ok(gt.function.parameters);
        assert.ok(defs.find(d => d.function.name === 'use_tool').function.description);
        // A bound-but-unflagged connection on the same owner stays catalog.
        assert.deepEqual(toolsFor({ users_id_fk: uid, api_profiles_id_pk: 9 }).map(d => d.function.name), ['use_tool']);
    });

    test('runTool reports unknown tools and bad args instead of throwing', async () => {
        assert.match(await runTool('nope', '{}'), /Unknown tool/);
        assert.match(await runTool('web_search', '{bad'), /malformed/);
    });

    test('web_search names the failure — unset vs dead vs genuinely empty', async () => {
        // In-process there are no env backends; a fresh user has no
        // search_backends → the "not set up" error, not a silent empty.
        const uid = createUser('searchless_' + Date.now(), 'pw');
        const conn = boundConn(uid, 3, { web_search: [3] });
        assert.match(await runTool('web_search', '{"query":"x"}', conn), /not set up/);
        // A dead backend reports itself by name.
        db.prepare(`UPDATE users SET settings=json_set(COALESCE(settings,'{}'),'$.search_backends',json(?)) WHERE users_id_pk=?`)
            .run(JSON.stringify([{ name: 'broken-searx', url: 'http://127.0.0.1:1/', key: '' }]), uid);
        const out = await runTool('web_search', '{"query":"x"}', conn);
        assert.match(out, /every search backend failed/);
        assert.match(out, /broken-searx/);
    });

    test('use_tool describes schemas and validates required params', async () => {
        const conn = boundConn(createUser('describe_' + Date.now(), 'pw'), 4, { web_search: [4], get_time: [4] });
        const desc = JSON.parse(await runTool('use_tool', '{"name":"web_search","describe":true}', conn));
        assert.equal(desc.name, 'web_search');
        assert.equal(desc.parameters.properties.query.type, 'string');
        assert.match(await runTool('use_tool', '{"name":"nope"}', conn), /Unknown tool: nope/);
        assert.match(await runTool('use_tool', '{"name":"web_search"}', conn), /missing required parameter\(s\): query/);
        assert.match(await runTool('use_tool', '{"name":"use_tool"}', conn), /name a function/);
        // arguments may arrive as a JSON string too.
        const out = await runTool('use_tool', '{"name":"get_time","arguments":"{\\"timezone\\":\\"Europe/London\\"}"}', conn);
        assert.match(out, /\(Europe\/London\)/);
    });

    test('use_tool tolerates envelope fumbles — invented names, aliases, flattened args', async () => {
        const conn = boundConn(createUser('fumble_' + Date.now(), 'pw'), 4, { web_search: [4], get_time: [4] });
        // An invented index name (the live 'list_functions' failure) gets
        // the index back instead of a dead-end error.
        const idx = await runTool('use_tool', '{"name":"list_functions"}', conn);
        assert.match(idx, /Unknown tool: list_functions/);
        assert.match(idx, /"name":"web_search"/);
        // Missing required args carry the schema inline for self-repair.
        assert.match(await runTool('use_tool', '{"name":"web_search"}', conn), /schema: .*"query"/);
        // Name + arg-bag aliases.
        assert.match(await runTool('use_tool', '{"tool":"get_time","args":{"timezone":"Europe/London"}}', conn), /\(Europe\/London\)/);
        assert.match(await runTool('use_tool', '{"function_name":"get_time","parameters":{"timezone":"Europe/London"}}', conn), /\(Europe\/London\)/);
        // Flattened top-level args ({name, timezone}) work too.
        assert.match(await runTool('use_tool', '{"name":"get_time","timezone":"Europe/London"}', conn), /\(Europe\/London\)/);
    });

    test('get_time returns UTC and honours a timezone arg', async () => {
        const utc = await runTool('get_time', '{}');
        assert.match(utc, /Current time \(UTC\): \d{4}-\d{2}-\d{2}T/);
        const tz = await runTool('get_time', '{"timezone":"Europe/London"}');
        assert.match(tz, /\(Europe\/London\)/);
        assert.match(await runTool('get_time', '{"timezone":"Not/AZone"}'), /unknown timezone/);
    });

    test('built-in param overrides retune the schema describe returns', async () => {
        const uid = createUser('ovr_tester', 'pw');
        const conn = boundConn(uid, 5, { web_search: [5] });
        const describe = () => runTool('use_tool', '{"name":"web_search","describe":true}', conn)
            .then(JSON.parse);
        assert.equal((await describe()).parameters.properties.query.description, 'The search query');
        setParamOverrides(uid, { web_search: [{ name: 'query', type: 'string', required: false, description: 'words to look up' }] });
        const ovr = await describe();
        assert.equal(ovr.parameters.properties.query.description, 'words to look up');
        assert.deepEqual(ovr.parameters.required, []);
        // The registry def is untouched for everyone else.
        const otherConn = boundConn(createUser('ovr_other', 'pw'), 6, { web_search: [6] });
        const other = JSON.parse(await runTool('use_tool', '{"name":"web_search","describe":true}', otherConn));
        assert.equal(other.parameters.properties.query.description, 'The search query');
    });

});

describe('reply tool loop (mock LLM + mock searx)', () => {
    let s, llm, searx, dataDir;
    before(async () => {
        searx = http.createServer((req, res) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ results: [
                { title: 'Earl Grey', content: 'A black tea flavoured with bergamot.', url: 'https://tea.example/earl' },
            ] }));
        });
        await new Promise(r => searx.listen(0, '127.0.0.1', r));
        const searxUrl = `http://127.0.0.1:${searx.address().port}`;

        // First hop: the model asks for web_search via use_tool. Second hop
        // (request now contains a role:tool message): it answers with the result.
        llm = await mockLLM(body => JSON.parse(body).messages.some(m => m.role === 'tool')
            ? { content: 'Kira: It is Earl Grey, obviously.' }
            : { content: '', finish_reason: 'tool_calls', tool_calls: [
                { id: 'call_1', type: 'function', function: { name: 'use_tool', arguments: '{"name":"web_search","arguments":{"query":"earl grey tea"}}' } },
            ] });
        dataDir = tmp('tools');
        s = await boot(dataDir);
        await s.login('admin');
        // The only backend is the in-app one — no env fallbacks exist.
        await s.post('tools/backend', { apiUrl: searxUrl });
    });
    after(async () => { await s.stop(); await llm.close(); searx.close(); });

    test('generate executes web_search and feeds the result back', async () => {
        const profId = (await s.post('profiles', { name: 'Tools', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('tools/conns', { name: 'web_search', conns: [profId] });
        const card = (await s.post('cards', { name: 'Kira', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Tools room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'What tea is this?' });

        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        assert.equal(r.json.text, 'It is Earl Grey, obviously.');

        // Every tool result posts as a system message (per-device display
        // is the chat page's sys-line toggles; no room gate any more).
        const sys = (await s.get(`room?id=${room}`)).json.messages.find(m => m.kind === 'sys');
        assert.match(sys.text, /^Kira → web_search → .*Earl Grey/s);
        assert.equal(sys.stype, 'tool'); // classified for the chat-page sys toggles

        // Hop 1 carried the tool defs; hop 2 carried the tool result.
        const reqs = llm.requests.filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
        assert.equal(reqs.length, 2);
        assert.equal(reqs[0].tools[0].function.name, 'use_tool');
        // The Functions block carries the bound catalog — name + one-line
        // description — so the model knows what exists without a discovery hop.
        assert.match(reqs[0].messages[0].content, /available functions are listed/);
        assert.match(reqs[0].messages[0].content, /Functions: web_search\./);
        // Only bound tools are named (github isn't bound to this conn).
        assert.doesNotMatch(reqs[0].messages[0].content, /github/);
        // No recall tool bound → no "you hold more" clause (it names tools).
        assert.doesNotMatch(reqs[0].messages[0].content, /more than this prompt shows/);
        const toolMsg = reqs[1].messages.find(m => m.role === 'tool');
        assert.equal(toolMsg.tool_call_id, 'call_1');
        assert.match(toolMsg.content, /Earl Grey — A black tea flavoured with bergamot\./);

        const logs = (await s.get(`promptlog?room=${room}`)).json.logs;
        assert.ok(logs.some(l => l.kind === 'reply-tool'));
    });

    test('the Functions pointer sells recall only when a recall tool is bound', async () => {
        const profId = (await s.post('profiles', { name: 'Recall', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('tools/conns', { name: 'memory_search', conns: [profId] });
        const card = (await s.post('cards', { name: 'Kira2', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Recall room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'Do you remember the fall?' });

        const nReqs = () => llm.requests.filter(r => r.url.endsWith('/chat/completions')).length;
        const before = nReqs();
        await s.post('generate', { room, card });
        const req = JSON.parse(llm.requests.filter(r => r.url.endsWith('/chat/completions'))[before].body);
        assert.match(req.messages[0].content, /more than this prompt shows/);
        assert.match(req.messages[0].content, /call memory_search/);
    });

    test('a custom tool-use prompt replaces the built-in instruction and keeps the recall pointer', async () => {
        const profId = (await s.post('profiles', { name: 'CustomPrompt', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('tools/conns', { name: 'memory_search', conns: [profId] });
        const card = (await s.post('cards', { name: 'Kira3', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Custom prompt room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'Do you remember the fall?' });
        const systemPrompt = async () => {
            const before = llm.requests.filter(r => r.url.endsWith('/chat/completions')).length;
            await s.post('generate', { room, card });
            return JSON.parse(llm.requests.filter(r => r.url.endsWith('/chat/completions'))[before].body).messages[0].content;
        };
        await s.post('tools/prompt', { prompt: 'Check the archives before denying a memory.' });
        try {
            const sys = await systemPrompt();
            assert.match(sys, /Check the archives before denying a memory\./);
            assert.doesNotMatch(sys, /available functions are listed/);
            // The bound catalog and recall pointer describe the connection's
            // bindings — a stored prompt can't — so both ride after it.
            assert.match(sys, /Functions: memory_search/);
            assert.match(sys, /more than this prompt shows/);
            assert.match(sys, /call memory_search/);
        } finally { await s.post('tools/prompt', { prompt: '' }); }
        // Blank restores the built-in instruction.
        assert.match(await systemPrompt(), /available functions are listed/);
    });

    test('/tool runs a bound tool as the user and posts the result', async () => {
        // The admin's first (auto-active) profile is the caller's connection;
        // web_search is bound to it from the previous test.
        const profId = (await s.get('profiles')).json.profiles[0].id;
        await s.post('tools/conns', { name: 'web_search', conns: [profId] });
        const room = (await s.post('rooms', { name: 'Slash room' })).json.id;

        const msg = await s.post('say', { room, text: '/tool web_search earl grey tea' });
        assert.equal(msg.json.kind, 'sys');
        assert.equal(msg.json.stype, 'tool');
        assert.match(msg.json.text, /^admin → web_search → .*Earl Grey/s);

        // JSON args form works the same way.
        const j = await s.post('say', { room, text: '/tool web_search {"query":"earl grey"}' });
        assert.match(j.json.text, /^admin → web_search → .*Earl Grey/s);

        // An own-member-card name between tool and args runs the call
        // under that card's pinned connection — the sys line still names
        // the caller, 'You (as Card) → tool → …'.
        const card = (await s.post('cards', { name: 'Sir Toolsworth', profileId: profId })).json.id;
        await s.post('members', { room, cardId: card });
        const c = await s.post('say', { room, text: '/tool web_search Sir Toolsworth earl grey' });
        assert.match(c.json.text, /^admin \(as Sir Toolsworth\) → web_search → .*Earl Grey/s);

        // name=value and bare words reach their params — get_time's only
        // param is optional `timezone`.
        await s.post('tools/conns', { name: 'get_time', conns: [profId] });
        const tz = await s.post('say', { room, text: '/tool get_time Europe/London' });
        assert.match(tz.json.text, /\(Europe\/London\)/);
        const kv = await s.post('say', { room, text: '/tool get_time timezone=Europe/London' });
        assert.match(kv.json.text, /\(Europe\/London\)/);

        // Unknown/unbound tools and missing required args refuse, no message.
        assert.equal((await s.post('say', { room, text: '/tool bogus x' })).status, 400);
        assert.equal((await s.post('say', { room, text: '/tool github XanthiaJo/BOLLOCKS' })).status, 400);
        assert.equal((await s.post('say', { room, text: '/tool github Sir Toolsworth x' })).status, 400);
        assert.equal((await s.post('say', { room, text: '/tool' })).status, 400);
        await s.post('rooms/delete', { id: room });
    });

    test('/tool history searches and pages the room', async () => {
        const profId = (await s.get('profiles')).json.profiles[0].id;
        await s.post('tools/conns', { name: 'history', conns: [profId] });
        const room = (await s.post('rooms', { name: 'Hist room' })).json.id;
        for (const t of ['one', 'two', 'three', 'four']) await s.post('say', { room, text: t });
        // A real message id for the before= boundary — pull it from the room view.
        const four = (await s.get(`room?id=${room}`)).json.messages.find(m => m.text === 'four').id;

        // search first — a later tool line would itself contain the term.
        const found = await s.post('say', { room, text: '/tool history search=two' });
        assert.match(found.json.text, /#\d+ \S+: two/);
        assert.match(found.json.text, /"two" — 1 message:/); // the sys line says what was asked
        assert.doesNotMatch(found.json.text, /: one|: three/);

        // before=<id of 'four'> — the earlier tool line sits outside it.
        const page = await s.post('say', { room, text: `/tool history before=${four}` });
        assert.match(page.json.text, /before #\d+ — \d+ messages:/);
        assert.match(page.json.text, /: one|: three/);
        assert.doesNotMatch(page.json.text, /: four|#\d+ \S+ → history →/); // 'four' and the earlier tool line are both outside

        // Unbounded reads back newest-first including tool sys lines —
        // that re-fetchability is the point.
        const all = await s.post('say', { room, text: '/tool history' });
        assert.match(all.json.text, /latest — \d+ messages:/);
        assert.match(all.json.text, /#\d+ \S+: four/);
        assert.match(all.json.text, /#\d+ sys: \S+ → history →/); // earlier tool lines are re-fetchable
        await s.post('rooms/delete', { id: room });
    });

    test('/tool history windows by days, since and until', async () => {
        const profId = (await s.get('profiles')).json.profiles[0].id;
        await s.post('tools/conns', { name: 'history', conns: [profId] });
        const room = (await s.post('rooms', { name: 'Hist date room' })).json.id;
        for (const t of ['oldnews', 'freshnews']) await s.post('say', { room, text: t });
        // Backdate one message so the windows have something to exclude.
        const ldb = new DatabaseSync(path.join(dataDir, 'app.db'));
        ldb.exec('PRAGMA busy_timeout=5000');
        ldb.prepare("UPDATE messages SET send_date='2026-12-20 10:00:00' WHERE rooms_id_fk=? AND text='oldnews'").run(room);
        ldb.close();
        // days=1 keeps today only — "last week" requests get a date mode
        // instead of forcing the model to guess ids or keywords.
        const day = await s.post('say', { room, text: '/tool history days=1' });
        assert.match(day.json.text, /: freshnews/);
        assert.doesNotMatch(day.json.text, /: oldnews/);
        assert.match(day.json.text, /last 1d — \d+ message/);
        // since+until pin a single day — the backdated row is in, today's out.
        const win = await s.post('say', { room, text: '/tool history since=2026-12-20 until=2026-12-20' });
        assert.match(win.json.text, /: oldnews/);
        assert.doesNotMatch(win.json.text, /: freshnews/);
        assert.match(win.json.text, /since 2026-12-20, until 2026-12-20/);
        // A bare-date until includes that whole day, not just midnight.
        const incl = await s.post('say', { room, text: '/tool history until=2026-12-20' });
        assert.match(incl.json.text, /: oldnews/);
        // Malformed dates refuse instead of silently widening to everything.
        const bad = await s.post('say', { room, text: '/tool history since=december' });
        assert.match(bad.json.text, /YYYY-MM-DD/);
        await s.post('rooms/delete', { id: room });
    });

    test('/tool history count pages from the range anchor', async () => {
        const profId = (await s.get('profiles')).json.profiles[0].id;
        await s.post('tools/conns', { name: 'history', conns: [profId] });
        const room = (await s.post('rooms', { name: 'Hist anchor room' })).json.id;
        for (const t of ['pg1', 'pg2', 'pg3', 'pg4']) await s.post('say', { room, text: t });
        const msgs = (await s.get(`room?id=${room}`)).json.messages;
        const id = t => msgs.find(m => m.text === t).id;
        // days=N is a start bound — count takes the window's OLDEST N,
        // not the newest tail (#513).
        const win = await s.post('say', { room, text: '/tool history days=1 count=2' });
        assert.match(win.json.text, /: pg1/);
        assert.match(win.json.text, /: pg2/);
        assert.doesNotMatch(win.json.text, /: pg3|: pg4/);
        // after=<id> is a start bound too — the two right after it
        // (previously newest-N skipped the span in between).
        const fwd = await s.post('say', { room, text: `/tool history after=${id('pg2')} count=2` });
        assert.match(fwd.json.text, /: pg3/);
        assert.match(fwd.json.text, /: pg4/);
        // before=<id> stays end-anchored — newest N older than it.
        const back = await s.post('say', { room, text: `/tool history before=${id('pg4')} count=2` });
        assert.match(back.json.text, /: pg2/);
        assert.match(back.json.text, /: pg3/);
        assert.doesNotMatch(back.json.text, /: pg1|: pg4/);
        // until-only is an end bound — newest N of the window. Backdate
        // the chat to yesterday so today's tool lines fall outside it.
        const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
        const ldb = new DatabaseSync(path.join(dataDir, 'app.db'));
        ldb.exec('PRAGMA busy_timeout=5000');
        ldb.prepare("UPDATE messages SET send_date=? WHERE rooms_id_fk=? AND text LIKE 'pg%'").run(`${y} 10:00:00`, room);
        ldb.close();
        const end = await s.post('say', { room, text: `/tool history until=${y} count=2` });
        assert.match(end.json.text, /: pg3/);
        assert.match(end.json.text, /: pg4/);
        assert.doesNotMatch(end.json.text, /: pg1|: pg2/);
        await s.post('rooms/delete', { id: room });
    });

    test('/tool history search matches chat + image captions, not other sys', async () => {
        const profId = (await s.get('profiles')).json.profiles[0].id;
        await s.post('tools/conns', { name: 'history', conns: [profId] });
        const room = (await s.post('rooms', { name: 'Hist sys room' })).json.id;
        await s.post('say', { room, text: 'needleword from a person' });
        await s.post('say', { room, text: '/sys Tester → web_search → needleword in a tool echo' });
        // Image-caption rows come only from the vision pass — producers
        // write stype='image' now (#491), so seed the row the same way.
        const ldb = new DatabaseSync(path.join(dataDir, 'app.db'));
        ldb.exec('PRAGMA busy_timeout=5000');
        ldb.prepare("INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys,stype) VALUES (?,NULL,'image → needleword caption on the door',1,'image')").run(room);
        ldb.close();
        const found = await s.post('say', { room, text: '/tool history search=needleword' });
        assert.match(found.json.text, /: needleword from a person/);
        assert.match(found.json.text, /sys: image → needleword caption/);
        assert.doesNotMatch(found.json.text, /tool echo/); // non-image sys lines don't match
        await s.post('rooms/delete', { id: room });
    });

    test('/tool history search stems words and ANDs terms', async () => {
        const profId = (await s.get('profiles')).json.profiles[0].id;
        await s.post('tools/conns', { name: 'history', conns: [profId] });
        const room = (await s.post('rooms', { name: 'Hist fts room' })).json.id;
        await s.post('say', { room, text: 'nearly fainted at midnight' });
        await s.post('say', { room, text: 'just the midnight chimes' });
        await s.post('say', { room, text: 'the stool had fallen over by the sink' });
        // 'faint' stems to the same root as 'fainted' — a LIKE substring
        // never reached this. 'midnight'-only noise is AND'd out.
        const found = await s.post('say', { room, text: '/tool history search=faint midnight' });
        assert.match(found.json.text, /: nearly fainted at midnight/);
        assert.doesNotMatch(found.json.text, /: just the midnight chimes/);
        // Irregular forms: 'fell' expands to its group and hits 'fallen'.
        const fell = await s.post('say', { room, text: '/tool history search=fell' });
        assert.match(fell.json.text, /: the stool had fallen over/);
        // Partial words FTS can't tokenize still fall back to substring —
        // neither 'dnight' nor 'chim' is a token, so LIKE must find it.
        const partial = await s.post('say', { room, text: '/tool history search=dnight chim' });
        assert.match(partial.json.text, /: just the midnight chimes/);
        await s.post('rooms/delete', { id: room });
    });

    test('tool sys lines drop from prompt history after a reply (history-bound)', async () => {
        const profId = (await s.get('profiles')).json.profiles[0].id;
        // web_search is bound to profiles[0] from the first test; history
        // being bound is the recall path that enables ephemerality.
        await s.post('tools/conns', { name: 'history', conns: [profId] });
        const card = (await s.post('cards', { name: 'Rem', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Recall room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'What tea?' });
        await s.post('generate', { room, card }); // → 'Rem → web_search → …' + reply

        const hop1Of = async () => {
            const at = llm.requests.length;
            await s.post('generate', { room, card });
            return llm.requests.slice(at).filter(r => r.url.endsWith('/chat/completions'))
                .map(r => JSON.parse(r.body))
                .find(r => !r.messages.some(m => m.role === 'tool'));
        };
        // The tool line has a real reply after it — gone from history.
        assert.doesNotMatch(JSON.stringify((await hop1Of()).messages), /→ web_search →/);

        // Without a recall path the same lines stay injected.
        await s.post('tools/conns', { name: 'history', conns: [] });
        assert.match(JSON.stringify((await hop1Of()).messages), /→ web_search →/);
        await s.post('rooms/delete', { id: room });
    });

    test('history binding keeps followed chat lines in prompt history', async () => {
        // Regression (2027-01-01 live): the canRecall clause's `m.stype
        // IN ('tool','thinking')` is NULL for say/ai rows — NOT (NULL
        // AND EXISTS follower) filtered them, so a bound connection's
        // history held only the last line and a regen prompt held no
        // chat at all (replies replayed a stale scene).
        const profId = (await s.get('profiles')).json.profiles[0].id;
        await s.post('tools/conns', { name: 'history', conns: [profId] });
        const card = (await s.post('cards', { name: 'Kira', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Hist keep room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'first lantern line' });
        await s.post('generate', { room, card }); // the reply arms the EXISTS follower
        await s.post('say', { room, text: 'second lantern line' });

        const at = llm.requests.length;
        await s.post('generate', { room, card });
        const req = llm.requests.slice(at).filter(r => r.url.endsWith('/chat/completions'))
            .map(r => JSON.parse(r.body)).at(-1);
        assert.match(JSON.stringify(req.messages), /first lantern line/);

        // The swipe regen is the case that went fully chat-free on live:
        // every chat row before beforeId has a follower.
        const ai = (await s.get(`room?id=${room}`)).json.messages.filter(m => m.kind === 'ai').at(-1);
        const at2 = llm.requests.length;
        assert.equal((await s.post('messages/swipe', { id: ai.id, dir: 1 })).status, 200);
        const req2 = llm.requests.slice(at2).filter(r => r.url.endsWith('/chat/completions'))
            .map(r => JSON.parse(r.body)).at(-1);
        const tr2 = JSON.stringify(req2.messages);
        assert.match(tr2, /first lantern line/);
        assert.match(tr2, /second lantern line/);

        await s.post('rooms/delete', { id: room });
        await s.post('cards/delete', { id: card });
    });

    test('tools/connTools rewrites one connection\'s whole tool set — the transposed gate', async () => {
        const profId = (await s.get('profiles')).json.profiles[0].id;
        const otherId = (await s.post('profiles', { name: 'Other', apiUrl: 'http://x/v1', model: 'm' })).json.id;
        await s.post('tools/conns', { name: 'web_search', conns: [profId, otherId] });
        await s.post('tools/conns', { name: 'get_time', conns: [profId] });
        // Bind the connection to a different set in one call: web_search
        // out, history + get_time in.
        let r = await s.post('tools/connTools', { conn: profId, tools: ['get_time', 'history'] });
        assert.equal(r.status, 200);
        const cat = (await s.get('tools')).json.tools;
        assert.deepEqual(cat.find(t => t.name === 'web_search').conns, [otherId]); // other bindings untouched
        assert.deepEqual(cat.find(t => t.name === 'get_time').conns, [profId]);
        assert.deepEqual(cat.find(t => t.name === 'history').conns, [profId]);
        // Guards: foreign/unknown names and profiles are rejected.
        assert.equal((await s.post('tools/connTools', { conn: profId, tools: ['nope'] })).status, 400);
        assert.equal((await s.post('tools/connTools', { conn: 999999, tools: [] })).status, 404);
        // Empty set unbinds the connection everywhere.
        await s.post('tools/connTools', { conn: profId, tools: [] });
        const cat2 = (await s.get('tools')).json.tools;
        assert.deepEqual(cat2.find(t => t.name === 'get_time').conns, []);
        assert.deepEqual(cat2.find(t => t.name === 'history').conns, []);
    });

    test('edit regen re-calls the tool — the reply\'s own old echo stays out of the prompt', async () => {
        const profId = (await s.get('profiles')).json.profiles[0].id;
        const card = (await s.post('cards', { name: 'ReKira', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Regen tools room' })).json.id;
        await s.post('members', { room, cardId: card });
        const said = (await s.post('say', { room, text: 'What tea is this?' })).json;
        assert.equal((await s.post('generate', { room, card })).status, 200);

        const before = llm.requests.length;
        assert.equal((await s.post('messages/update', { id: said.id, text: 'What tea is it REALLY?', regen: true })).status, 200);
        await until(async () => {
            const a = (await s.get(`room?id=${room}`)).json.messages.find(m => m.kind === 'ai');
            return (a?.swipes ? JSON.parse(a.swipes).length : 0) === 2 ? a : null;
        }, 'regen swipe variant');

        // The regen's first hop must not contain the reply's OWN stale
        // echo ('ReKira → web_search → …') — that line is an output of
        // the generation being replaced; read back as a chat line it
        // hands the model the old result and the tool never re-fires.
        const gens = llm.requests.slice(before).filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
        assert.doesNotMatch(JSON.stringify(gens[0].messages), /→ web_search →/);
        // The tool did re-fire: a later hop carries a role:tool result…
        assert.ok(gens.some(g => g.messages.some(m => m.role === 'tool')));
        // …and each pass's echo folded into its own variant's payload —
        // sys lines travel with their variant now, never tail rows.
        const a = (await s.get(`room?id=${room}`)).json.messages.find(m => m.kind === 'ai');
        const folded = JSON.parse(a.swipes).flatMap(v => v.s || []).filter(t => t.includes('→ web_search →'));
        assert.equal(folded.length, 2);
        assert.ok(!(await s.get(`room?id=${room}`)).json.messages.some(m => m.stype === 'tool'));
        await s.post('rooms/delete', { id: room });
    });
});

describe('search backends (users.settings)', () => {
    let s, llm, searx;
    before(async () => {
        searx = http.createServer((req, res) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ results: [
                { title: 'From the in-app connection', content: 'A stored search profile answered this.', url: 'https://searx.example/x' },
            ] }));
        });
        await new Promise(r => searx.listen(0, '127.0.0.1', r));
        llm = await mockLLM(body => JSON.parse(body).messages.some(m => m.role === 'tool')
            ? { content: 'Kira: Answered via the stored connection.' }
            : { content: '', finish_reason: 'tool_calls', tool_calls: [
                { id: 'call_1', type: 'function', function: { name: 'use_tool', arguments: '{"name":"web_search","arguments":{"query":"anything"}}' } },
            ] });
        // NO BOLLOCKS_SEARX_URL — the only backend is the in-app profile.
        s = await boot(tmp('searchconn'));
        await s.login('admin');
    });
    after(async () => { await s.stop(); await llm.close(); searx.close(); });

    test('backend add/delete round-trips through users.settings', async () => {
        const bad = await s.post('tools/backend', { apiUrl: 'ftp://x' });
        assert.equal(bad.status, 400);
        assert.equal((await s.post('tools/backend', { apiUrl: `http://127.0.0.1:${searx.address().port}` })).status, 200);
        let r = await s.get('tools');
        assert.equal(r.json.backends.searchConns.length, 1);
        assert.equal(r.json.backends.searchConns[0].url, `http://127.0.0.1:${searx.address().port}`);
        assert.equal(r.json.backends.searchConns[0].name, `127.0.0.1:${searx.address().port}`); // hostname fallback
        // Index-addressed delete.
        assert.equal((await s.post('tools/backend/delete', { index: 5 })).status, 404);
        assert.equal((await s.post('tools/backend/delete', { index: 0 })).status, 200);
        r = await s.get('tools');
        assert.equal(r.json.backends.searchConns.length, 0);
        // And it's not an api_profile — nothing appears in the profiles list.
        assert.ok(!(await s.get('profiles')).json.profiles.some(p => p.api_url.includes('searx')));
    });

    test('web_search uses the stored search backend, no env needed', async () => {
        await s.post('tools/backend', { name: 'House searx', apiUrl: `http://127.0.0.1:${searx.address().port}` });
        const profId = (await s.post('profiles', { name: 'Tools', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('tools/conns', { name: 'web_search', conns: [profId] });
        const card = (await s.post('cards', { name: 'Kira', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Search conn room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'Look something up' });

        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        assert.equal(r.json.text, 'Answered via the stored connection.');
        const toolMsg = llm.requests.map(r => JSON.parse(r.body)).flatMap(b => b.messages).find(m => m.role === 'tool');
        assert.match(toolMsg.content, /From the in-app connection/);
    });

    test('a spec-backed backend resolves any JSON search API — no adapter needed', async () => {
        // Brave-shaped endpoint: key rides a header, results nested under
        // web.results with description/url field names — reachable only
        // via spec, since the URL sniffs to neither tavily nor searx.
        const seen = [];
        const brave = http.createServer((req, res) => {
            let body = '';
            req.on('data', d => { body += d; });
            req.on('end', () => {
                seen.push({ url: req.url, token: req.headers['x-subscription-token'], body });
                res.setHeader('Content-Type', 'application/json');
                // Both paths carry the row — the GET spec reads web.results,
                // the POST spec reads top-level results.
                const item = { title: 'Spec hit', description: 'mapped from a nested array', content: 'mapped from a nested array', url: 'https://x.example/r' };
                res.end(JSON.stringify({ web: { results: [item] }, results: [item] }));
            });
        });
        await new Promise(r => brave.listen(0, '127.0.0.1', r));
        try {
            const base = `http://127.0.0.1:${brave.address().port}`;
            // Spec validation: object with a required results path.
            assert.equal((await s.post('tools/backend', { apiUrl: base, spec: 'nope' })).status, 400);
            assert.equal((await s.post('tools/backend', { apiUrl: base, spec: {} })).status, 400);
            assert.equal((await s.post('tools/backend', { apiUrl: base, spec: { results: 'bad path!' } })).status, 400);
            // The earlier searx backend answers first — clear it so the
            // spec backend is the only one in the chain.
            assert.equal((await s.post('tools/backend/delete', { index: 0 })).status, 200);
            const add = await s.post('tools/backend', {
                name: 'Brave-ish',
                apiUrl: `${base}/res/v1/web/search?q={{query}}&count={{count}}`,
                key: 'BSAK-test',
                spec: { header: 'x-subscription-token', results: 'web.results' },
            });
            assert.equal(add.status, 200);
            const profId = (await s.post('profiles', { name: 'SpecGen', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
            await s.post('tools/conns', { name: 'web_search', conns: [profId] });
            const card = (await s.post('cards', { name: 'Kira', profileId: profId })).json.id;
            const room = (await s.post('rooms', { name: 'Spec room' })).json.id;
            await s.post('members', { room, cardId: card });
            await s.post('say', { room, text: 'Search' });
            const reqBefore = llm.requests.length; // earlier tests' tool msgs accumulate
            const r = await s.post('generate', { room, card });
            assert.equal(r.status, 200);
            const toolMsg = llm.requests.slice(reqBefore).map(x => JSON.parse(x.body)).flatMap(b => b.messages).find(m => m.role === 'tool');
            assert.match(toolMsg.content, /Spec hit — mapped from a nested array \(https:\/\/x\.example\/r\)/);
            // The key rode the named header; query + count filled the template.
            assert.equal(seen[0].token, 'BSAK-test');
            assert.match(seen[0].url, /q=anything/);
            assert.match(seen[0].url, /count=5/);
            // GET exposes the spec for the settings panel.
            assert.equal((await s.get('tools')).json.backends.searchConns
                .find(c => c.name === 'Brave-ish').spec.results, 'web.results');
            // A POST spec — key/query ride a JSON body template (Tavily
            // shape) — resolves without any adapter too.
            assert.equal((await s.post('tools/backend/delete', { index: 0 })).status, 200);
            assert.equal((await s.post('tools/backend', {
                name: 'Tavily-ish', apiUrl: `${base}/search`,
                key: 'tvly-test',
                spec: { method: 'POST', body: '{"api_key":"{{key}}","query":"{{query}}","max_results":{{count}}}', results: 'results', desc: 'content' },
            })).status, 200);
            // runTool reads the test-process db — bind in-process like
            // the registry tests do (the HTTP add above only covers the
            // route's validation).
            const uid = createUser('specpost_' + Date.now(), 'pw');
            setSearchBackends(uid, [{ name: 'Tavily-ish', url: `${base}/search`, key: 'tvly-test',
                spec: { method: 'POST', body: '{"api_key":"{{key}}","query":"{{query}}","max_results":{{count}}}', results: 'results', desc: 'content' } }]);
            const conn = boundConn(uid, 8, { web_search: [8] });
            const out = await runTool('web_search', '{"query":"post shape"}', conn);
            assert.match(out, /Spec hit — mapped from a nested array/);
            assert.match(seen.at(-1).body, /"api_key":"tvly-test"/);
            assert.match(seen.at(-1).body, /"query":"post shape"/);
            await s.post('rooms/delete', { id: room });
            await s.post('cards/delete', { id: card });
        } finally { brave.close(); }
    });

    test('GET /api/tools lists the registry and the user’s backends', async () => {
        const r = await s.get('tools');
        assert.equal(r.status, 200);
        assert.deepEqual(r.json.tools.map(t => t.name), ['web_search', 'get_time', 'history', 'memory_search', 'web_fetch', 'github']);
        assert.ok(r.json.tools[0].description.length > 10);
        // The backend added above shows as a search connection.
        assert.equal(r.json.backends.searchConns.length, 1);
        assert.ok(r.json.backends.searchConns.every(c => c.url));
        // No env fallbacks — the saved list is the whole chain.
    });

    test('tools/conns binds a tool to connections — the invocation gate', async () => {
        const p1 = (await s.post('profiles', { name: 'Gate A', apiUrl: `${llm.url}/v1`, model: 'm' })).json.id;
        const p2 = (await s.post('profiles', { name: 'Gate B', apiUrl: `${llm.url}/v1`, model: 'm' })).json.id;
        // Validation: unknown tool, unknown profile.
        assert.equal((await s.post('tools/conns', { name: 'nope', conns: [p1] })).status, 404);
        assert.equal((await s.post('tools/conns', { name: 'web_search', conns: [p1 + 9999] })).status, 400);
        // Bind get_time to p1 only; GET reports the binding per tool.
        assert.equal((await s.post('tools/conns', { name: 'get_time', conns: [p1] })).status, 200);
        let r = await s.get('tools');
        assert.deepEqual(r.json.tools.find(t => t.name === 'get_time').conns, [p1]);
        // Rebind to both, then unbind entirely.
        assert.equal((await s.post('tools/conns', { name: 'get_time', conns: [p1, p2] })).status, 200);
        assert.equal((await s.post('tools/conns', { name: 'get_time', conns: [] })).status, 200);
        r = await s.get('tools');
        assert.deepEqual(r.json.tools.find(t => t.name === 'get_time').conns, []);
    });

    test('tools/image edits the caption worker binding', async () => {
        const p1 = (await s.post('profiles', { name: 'Vis A', apiUrl: `${llm.url}/v1`, model: 'm' })).json.id;
        assert.equal((await s.post('tools/image', { worker: p1 + 9999 })).status, 400);
        assert.equal((await s.post('tools/image', { worker: p1, prompt: 'caption it tersely' })).status, 200);
        const r = await s.get('tools');
        assert.equal(r.json.img.worker, p1);
        assert.equal(r.json.img.prompt, 'caption it tersely');
        // Clear again.
        assert.equal((await s.post('tools/image', { worker: null })).status, 200);
        assert.equal((await s.get('tools')).json.img.worker, null);
    });

    test('tools/params saves and resets built-in overrides', async () => {
        assert.equal((await s.post('tools/params', { tool: 'nope', params: [] })).status, 404);
        assert.equal((await s.post('tools/params', { tool: 'web_search', params: [{ name: 'bogus' }] })).status, 400);
        assert.equal((await s.post('tools/params', { tool: 'web_search', params: [
            { name: 'query', type: 'string', required: false, description: 'words to look up' },
        ] })).status, 200);
        let r = await s.get('tools');
        const ws = r.json.tools.find(t => t.name === 'web_search');
        assert.equal(ws.parameters.properties.query.description, 'words to look up');
        assert.equal(ws.overridden, true);
        assert.equal((await s.post('tools/params', { tool: 'web_search', reset: true })).status, 200);
        r = await s.get('tools');
        assert.equal(r.json.tools.find(t => t.name === 'web_search').parameters.properties.query.description, 'The search query');
        assert.equal(r.json.tools.find(t => t.name === 'web_search').overridden, false);
    });

    test('tools/hops sets the user-wide reply tool budget', async () => {
        assert.equal((await s.get('tools')).json.maxHops, 5); // default
        assert.equal((await s.post('tools/hops', { maxHops: 0 })).status, 400);
        assert.equal((await s.post('tools/hops', { maxHops: 2.5 })).status, 400);
        assert.equal((await s.post('tools/hops', { maxHops: 21 })).status, 400);
        assert.equal((await s.post('tools/hops', { maxHops: 'x' })).status, 400);
        assert.equal((await s.post('tools/hops', { maxHops: 9 })).status, 200);
        assert.equal((await s.get('tools')).json.maxHops, 9);
        await s.post('tools/hops', { maxHops: 5 });
    });

    test('tools/prompt stores the tool-use prompt override — blank restores the built-in', async () => {
        const g = async () => (await s.get('tools')).json;
        assert.equal((await g()).toolSystemPrompt, '');
        // The editor's placeholder is the real built-in, served like the
        // other override defaults — never a hand-kept copy.
        assert.match((await g()).toolPromptDefault, /^You have tools:/);
        assert.equal((await s.post('tools/prompt', { prompt: 42 })).status, 400);
        assert.equal((await s.post('tools/prompt', { prompt: 'x'.repeat(12001) })).status, 400);
        assert.equal((await s.post('tools/prompt', { prompt: 'Check first, then answer.' })).status, 200);
        assert.equal((await g()).toolSystemPrompt, 'Check first, then answer.');
        assert.equal((await s.post('tools/prompt', { prompt: '' })).status, 200);
        assert.equal((await g()).toolSystemPrompt, '');
    });

});

describe('custom tools', () => {
    // Echo endpoint: reports method, path, query, headers and body back as
    // JSON so tests can assert exactly what runHttpTool sent.
    let ep, uid;
    before(async () => {
        ep = http.createServer((req, res) => {
            let body = '';
            req.on('data', d => { body += d; });
            req.on('end', () => {
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }));
            });
        });
        await new Promise(r => ep.listen(0, '127.0.0.1', r));
        uid = createUser('tooluser', 'pw');
        db.prepare(`INSERT INTO custom_tools (users_id_fk,name,description,parameters,config) VALUES (?,?,?,?,?)`)
            .run(uid, 'get_thing', 'Fetch a thing by id',
                JSON.stringify({ type: 'object', properties: { id: { type: 'string', description: 'the id' } }, required: ['id'] }),
                JSON.stringify({ method: 'GET', url: `http://127.0.0.1:${ep.address().port}/thing?id={{id}}`, headers: { 'X-Test': 'yes' } }));
        db.prepare(`INSERT INTO custom_tools (users_id_fk,name,description,parameters,config) VALUES (?,?,?,?,?)`)
            .run(uid, 'post_thing', 'Post args', '{}',
                JSON.stringify({ method: 'POST', url: `http://127.0.0.1:${ep.address().port}/submit` }));
    });
    after(() => ep.close());

    test('custom tools join the tool catalog per-user', () => {
        const conn = boundConn(uid, 7, { web_search: [7], get_thing: [7], nope: [7] });
        const defs = toolsFor(conn);
        assert.equal(defs.length, 1);
        assert.equal(defs[0].function.name, 'use_tool');
        assert.match(toolCatalog(conn).map(t => t.name).join(','), /get_thing/);
        // Another user's tools are invisible.
        assert.equal(toolsFor({ users_id_fk: uid + 999, api_profiles_id_pk: 7 }).length, 0);
        // The custom schema is visible via describe.
        return runTool('use_tool', '{"name":"get_thing","describe":true}', conn)
            .then(out => assert.equal(JSON.parse(out).parameters.properties.id.type, 'string'));
    });

    test('runTool executes the custom HTTP call with templating', async () => {
        const out = JSON.parse(await runTool('get_thing', '{"id":"a b&c"}', { users_id_fk: uid }));
        assert.equal(out.method, 'GET');
        assert.equal(out.url, '/thing?id=a%20b%26c'); // url-encoded
        assert.equal(out.headers['x-test'], 'yes');
    });

    test('runTool sends args as JSON body on POST with no template', async () => {
        const out = JSON.parse(await runTool('post_thing', '{"q":"hi","n":2}', { users_id_fk: uid }));
        assert.equal(out.method, 'POST');
        assert.equal(out.headers['content-type'], 'application/json');
        assert.deepEqual(JSON.parse(out.body), { q: 'hi', n: 2 });
    });

    test('runTool reports unknown custom tools and bad configs', async () => {
        assert.match(await runTool('nope', '{}', { users_id_fk: uid }), /Unknown tool/);
        db.prepare(`INSERT INTO custom_tools (users_id_fk,name,parameters,config) VALUES (?,?,?,?)`)
            .run(uid, 'bad_url', '{}', JSON.stringify({ method: 'GET', url: 'notaurl' }));
        assert.match(await runTool('bad_url', '{}', { users_id_fk: uid }), /Error: bad url/);
    });
});

describe('custom tool CRUD + reply loop', () => {
    let s, llm, ep;
    const seen = [];
    before(async () => {
        ep = http.createServer((req, res) => {
            let body = '';
            req.on('data', d => { body += d; });
            req.on('end', () => {
                seen.push({ method: req.method, url: req.url, body });
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ temp: 21 }));
            });
        });
        await new Promise(r => ep.listen(0, '127.0.0.1', r));
        llm = await mockLLM(body => {
            const msgs = JSON.parse(body).messages;
            // The result-processor pass has a tell-tale system prompt.
            if (msgs[0]?.content?.includes('distill raw tool output'))
                return { content: 'DISTILLED: it is warm in Paris' };
            return msgs.some(m => m.role === 'tool')
                ? { content: 'Kira: It is 21 degrees.' }
                : { content: '', finish_reason: 'tool_calls', tool_calls: [
                    { id: 'call_1', type: 'function', function: { name: 'use_tool', arguments: '{"name":"get_weather","arguments":{"city":"Paris"}}' } },
                ] };
        });
        s = await boot(tmp('customtools'));
        await s.login('admin');
    });
    after(async () => { await s.stop(); await llm.close(); ep.close(); });

    const spec = () => ({
        name: 'get_weather', description: 'Get the weather for a city',
        params: [{ name: 'city', type: 'string', required: true, description: 'city name' }],
        method: 'GET', url: `http://127.0.0.1:${ep.address().port}/weather?city={{city}}`,
    });

    test('create validates and lists the tool', async () => {
        assert.match((await s.post('tools', { ...spec(), name: 'web_search' })).json.error, /built-in/);
        assert.ok((await s.post('tools', { ...spec(), name: 'bad name!' })).json.error);
        assert.ok((await s.post('tools', { ...spec(), url: 'ftp://x' })).json.error);
        assert.ok((await s.post('tools', { ...spec(), description: '' })).json.error);

        const r = await s.post('tools', spec());
        assert.equal(r.status, 200);
        assert.ok(r.json.id > 0);
        assert.match((await s.post('tools', spec())).json.error, /already have a tool/);

        const list = (await s.get('tools')).json;
        const mine = list.customTools.find(t => t.name === 'get_weather');
        assert.equal(mine.description, 'Get the weather for a city');
        assert.equal(mine.parameters.properties.city.type, 'string');
        assert.deepEqual(mine.parameters.required, ['city']);
        assert.equal(mine.config.url, spec().url);
    });

    test('update and delete round-trip', async () => {
        const id = (await s.get('tools')).json.customTools.find(t => t.name === 'get_weather').id;
        const r = await s.post('tools/update', { id, description: 'Weather, updated' });
        assert.equal(r.status, 200);
        let t = (await s.get('tools')).json.customTools.find(x => x.id === id);
        assert.equal(t.description, 'Weather, updated');
        assert.equal(t.parameters.properties.city.type, 'string'); // params preserved
        assert.equal(t.config.method, 'GET'); // config preserved
        await s.post('tools/delete', { id });
        assert.ok(!(await s.get('tools')).json.customTools.some(x => x.id === id));
    });

    test('custom tools are per-user', async () => {
        await s.post('tools', spec());
        const asBob = await asUser(s, 'bob')(async () => (await s.get('tools')).json.customTools);
        assert.ok(!asBob.some(t => t.name === 'get_weather'));
        const upd = await asUser(s, 'bob')(async () => s.post('tools/update', { id: 1, description: 'hijack' }));
        assert.equal(upd.status, 404);
    });

    test('a reply can call the custom tool end-to-end', async () => {
        // Recreate (deleted above), wire it to a profile, generate.
        await s.post('tools', spec());
        const profId = (await s.post('profiles', { name: 'Wx', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('tools/conns', { name: 'get_weather', conns: [profId] });
        const card = (await s.post('cards', { name: 'Kira', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Wx room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'Weather in Paris?' });
        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        assert.equal(r.json.text, 'It is 21 degrees.');
        assert.ok(seen.some(q => q.url === '/weather?city=Paris'));
        const reqs = llm.requests.filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
        assert.equal(reqs[0].tools[0].function.name, 'use_tool');
        assert.match(reqs[0].messages[0].content, /available functions are listed/);
        // Custom tools are named in the list alongside built-ins.
        assert.match(reqs[0].messages[0].content, /Functions: get_weather\./);
        assert.match(reqs[1].messages.find(m => m.role === 'tool').content, /"temp":21/);
    });

    test('/tool bare words fill params in order; name=value names them', async () => {
        // A two-param tool proves positional ordering through the say path.
        await s.post('tools', {
            name: 'multi', description: 'two params',
            params: [{ name: 'a', type: 'string', required: true, description: 'first' },
                     { name: 'b', type: 'string', description: 'second' }],
            method: 'GET', url: `http://127.0.0.1:${ep.address().port}/w?a={{a}}&b={{b}}`,
        });
        const profId = (await s.get('profiles')).json.profiles[0].id;
        await s.post('tools/conns', { name: 'multi', conns: [profId] });
        const room = (await s.post('rooms', { name: 'Multi args' })).json.id;
        seen.length = 0;
        const m = await s.post('say', { room, text: '/tool multi one two' });
        assert.match(m.json.text, /^admin → multi →/);
        assert.match(seen.at(-1).url, /a=one&b=two/);
        await s.post('say', { room, text: '/tool multi b=two a=one' });
        assert.match(seen.at(-1).url, /a=one&b=two/);
        // With a card arg, the card name must not leak into the params.
        const card = (await s.post('cards', { name: 'Multi Card', profileId: profId })).json.id;
        await s.post('members', { room, cardId: card });
        const mc = await s.post('say', { room, text: '/tool multi Multi Card one two' });
        assert.match(mc.json.text, /^admin \(as Multi Card\) → multi →/);
        assert.match(seen.at(-1).url, /a=one&b=two/);
        await s.post('rooms/delete', { id: room });
    });

    test('a configured processor distills the tool result on a cheap model', async () => {
        const cheapId = (await s.post('profiles', { name: 'Cheap', apiUrl: `${llm.url}/v1`, model: 'cheap-1b' })).json.id;
        const id = (await s.get('tools')).json.customTools.find(t => t.name === 'get_weather').id;
        const upd = await s.post('tools/update', { id, procProfileId: cheapId, procPrompt: 'report just the temperature' });
        assert.equal(upd.status, 200);
        const cfg = (await s.get('tools')).json.customTools.find(t => t.id === id).config;
        assert.equal(cfg.proc_profile_id, cheapId);
        assert.equal(cfg.proc_prompt, 'report just the temperature');
        // A params-only update must not wipe the processor config.
        await s.post('tools/update', { id, params: [{ name: 'city', type: 'string', required: true, description: 'city name' }] });
        assert.equal((await s.get('tools')).json.customTools.find(t => t.id === id).config.proc_profile_id, cheapId);

        const card = (await s.post('cards', { name: 'Kira2', profileId: (await s.get('profiles')).json.profiles.find(p => p.name === 'Wx').id })).json.id;
        const room = (await s.post('rooms', { name: 'Processor room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'Weather in Paris?' });
        assert.equal((await s.post('generate', { room, card })).status, 200);
        const reqs = llm.requests.filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
        // The processor ran on the cheap profile and its output is what the
        // calling model saw as the tool result.
        const procReq = reqs.find(b => b.model === 'cheap-1b');
        assert.ok(procReq, 'expected a chat/completions call on the cheap profile');
        assert.match(procReq.messages[1].content, /"temp":21/);
        const lastReq = reqs.at(-1);
        assert.equal(lastReq.messages.find(m => m.role === 'tool').content, 'DISTILLED: it is warm in Paris');
    });

    test('tools/config sets and clears built-in processing', async () => {
        const pid = (await s.post('profiles', { name: 'Cheap2', apiUrl: `${llm.url}/v1`, model: 'cheap' })).json.id;
        assert.equal((await s.post('tools/config', { tool: 'nope', procProfileId: pid, procPrompt: 'x' })).status, 404);
        // No prompt → stored blank; procFor falls back to PROC_DEFAULT at run time.
        assert.equal((await s.post('tools/config', { tool: 'web_search', procProfileId: pid })).status, 200);
        assert.equal((await s.get('tools')).json.tools.find(t => t.name === 'web_search').proc.prompt, '');
        assert.equal((await s.post('tools/config', { tool: 'web_search', procProfileId: 9999, procPrompt: 'x' })).status, 400);
        assert.equal((await s.post('tools/config', { tool: 'web_search', procProfileId: pid, procPrompt: 'extract facts' })).status, 200);
        assert.equal((await s.get('tools')).json.tools.find(t => t.name === 'web_search').proc.profile_name, 'Cheap2');
        assert.equal((await s.post('tools/config', { tool: 'web_search', procProfileId: null })).status, 200);
        assert.equal((await s.get('tools')).json.tools.find(t => t.name === 'web_search').proc, null);
    });
});

describe('github tool (mock api)', () => {
    let gh;
    const send = (res, status, body) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
    };
    before(async () => {
        gh = http.createServer((req, res) => {
            const p = new URL(req.url, 'http://x').pathname;
            if (p === '/repos/o/r') return send(res, 200, {
                full_name: 'o/r', description: 'a test repo', stargazers_count: 5,
                forks_count: 1, open_issues_count: 2, default_branch: 'dev',
                language: 'JavaScript', license: { spdx_id: 'MIT' }, pushed_at: '2026-01-02T00:00:00Z',
            });
            if (p === '/repos/o/r/git/trees/dev') return send(res, 200, {
                tree: [
                    { path: 'src', type: 'tree' },
                    { path: 'src/a.js', type: 'blob' },
                    { path: 'src/deep/b.js', type: 'blob' },
                    { path: 'README.md', type: 'blob' },
                ],
            });
            if (p === '/repos/o/r/contents/src/a.js')
                return send(res, 200, { encoding: 'base64', size: 11, content: Buffer.from('const a=1;').toString('base64') });
            if (p === '/repos/o/r/contents/src')
                return send(res, 200, [{ type: 'dir', path: 'src/deep' }, { type: 'file', path: 'src/a.js' }]);
            if (p === '/repos/o/r/issues') return send(res, 200, [
                { number: 1, title: 'a bug', user: { login: 'alice' }, created_at: '2026-01-01T00:00:00Z' },
                { number: 2, title: 'a pull', pull_request: {}, user: { login: 'bob' }, created_at: '2026-01-02T00:00:00Z' },
            ]);
            if (p === '/repos/o/r/pulls') return send(res, 200, [
                { number: 2, title: 'a pull', user: { login: 'bob' }, created_at: '2026-01-02T00:00:00Z' },
            ]);
            if (p === '/repos/o/r/commits') return send(res, 200, [
                { sha: 'abcdef1234567890', commit: { message: 'fix the thing\n\nlong body', author: { name: 'Cara', date: '2026-01-03T00:00:00Z' } } },
            ]);
            if (p === '/repos/o/r/branches') return send(res, 200, [
                { name: 'dev', protected: true }, { name: 'feat/x', protected: false },
            ]);
            if (p === '/repos/o/r/issues/3') return send(res, 200, {
                number: 3, title: 'big bug', state: 'open', user: { login: 'alice' },
                created_at: '2026-01-04T00:00:00Z', body: 'it broke',
            });
            if (p === '/repos/o/r/issues/3/comments') return send(res, 200, [
                { user: { login: 'bob' }, body: 'confirmed, on it' },
            ]);
            if (p === '/repos/o/r/pulls/7') return send(res, 200, {
                number: 7, title: 'the feature', state: 'open', merged_at: null,
                user: { login: 'cara' }, created_at: '2026-01-05T00:00:00Z',
                head: { ref: 'feat/y' }, base: { ref: 'dev' },
                additions: 10, deletions: 2, changed_files: 2, body: 'does the thing',
            });
            if (p === '/repos/o/r/pulls/7/files') return send(res, 200, [
                { status: 'modified', filename: 'src/a.js', additions: 8, deletions: 1, patch: '@@ -1,3 +1,4 @@\n-old line\n+new line' },
                { status: 'added', filename: 'src/c.js', additions: 2, deletions: 1 },
            ]);
            if (p === '/repos/o/r/pulls/7/reviews') return send(res, 200, [
                { user: { login: 'dave' }, state: 'APPROVED', body: 'lgtm' },
            ]);
            if (p === '/repos/o/r/commits/abc1234') return send(res, 200, {
                sha: 'abc1234deadbeef',
                commit: { message: 'fix all\n\ndetails', author: { name: 'Cara', date: '2026-01-06T00:00:00Z' } },
                stats: { additions: 5, deletions: 3 },
                files: [{ status: 'modified', filename: 'src/a.js', additions: 5, deletions: 3, patch: '@@ -10,2 +10,3 @@\n+commit hunk' }],
            });
            return send(res, 404, { message: 'Not Found' });
        });
        await new Promise(r => gh.listen(0, '127.0.0.1', r));
        process.env.BOLLOCKS_GITHUB_API = `http://127.0.0.1:${gh.address().port}`;
    });
    after(() => { delete process.env.BOLLOCKS_GITHUB_API; gh.close(); });
    const ghRun = args => runTool('github', JSON.stringify(args));

    test('info summarises the repo', async () => {
        const out = await ghRun({ repo: 'o/r' });
        assert.match(out, /o\/r — a test repo/);
        assert.match(out, /default branch: dev/);
        assert.match(out, /license: MIT/);
    });

    test('tree lists files, honours a path prefix, skips dirs', async () => {
        const all = await ghRun({ repo: 'o/r', action: 'tree' });
        assert.match(all, /src\/a\.js/);
        assert.doesNotMatch(all, /^src$/m); // the dir entry is not a file
        const sub = await ghRun({ repo: 'o/r', action: 'tree', path: 'src/deep' });
        assert.equal(sub, 'src/deep/b.js');
    });

    test('file returns decoded contents; a dir path lists it', async () => {
        assert.equal(await ghRun({ repo: 'o/r', action: 'file', path: 'src/a.js' }), 'const a=1;');
        const dir = await ghRun({ repo: 'o/r', action: 'file', path: 'src' });
        assert.match(dir, /d src\/deep\nf src\/a\.js/);
    });

    test('issues exclude PRs; pulls and commits format lines', async () => {
        const issues = await ghRun({ repo: 'o/r', action: 'issues' });
        assert.match(issues, /#1 a bug — alice/);
        assert.doesNotMatch(issues, /#2/); // issues API returns PRs too — filtered
        assert.match(await ghRun({ repo: 'o/r', action: 'pulls' }), /#2 a pull — bob/);
        const commits = await ghRun({ repo: 'o/r', action: 'commits' });
        assert.match(commits, /abcdef1 fix the thing — Cara, 2026-01-03/);
    });

    test('pr/issue/commit/branches drill into one item', async () => {
        const pr = await ghRun({ repo: 'o/r', action: 'pr', number: 7 });
        assert.match(pr, /#7 the feature — open, opened by cara/);
        assert.match(pr, /feat\/y → dev/);
        assert.match(pr, /modified src\/a\.js/);
        assert.match(pr, /dave approved: lgtm/);

        const issue = await ghRun({ repo: 'o/r', action: 'issue', number: 3 });
        assert.match(issue, /#3 big bug — open, opened by alice/);
        assert.match(issue, /it broke/);
        assert.match(issue, /bob: confirmed, on it/);

        const commit = await ghRun({ repo: 'o/r', action: 'commit', sha: 'abc1234' });
        assert.match(commit, /abc1234dea — Cara, 2026-01-06/);
        assert.match(commit, /fix all/);
        assert.match(commit, /modified src\/a\.js/);

        const branches = await ghRun({ repo: 'o/r', action: 'branches' });
        assert.match(branches, /dev \(protected\)/);
        assert.match(branches, /feat\/x/);
        // missing identifiers name what they need
        assert.match(await ghRun({ repo: 'o/r', action: 'pr' }), /needs a number/);
        assert.match(await ghRun({ repo: 'o/r', action: 'commit' }), /needs a sha/);
    });

    test('diff returns the patches for a PR number or a commit sha', async () => {
        const pr = await ghRun({ repo: 'o/r', action: 'diff', number: 7 });
        assert.match(pr, /#7 — 2 files changed/);
        assert.match(pr, /modified src\/a\.js \(\+8 −1\)\n@@ -1,3 \+1,4 @@\n-old line\n\+new line/);
        assert.match(pr, /added src\/c\.js.*\n\(no patch/); // binary/oversized → placeholder, not a hole
        const commit = await ghRun({ repo: 'o/r', action: 'diff', sha: 'abc1234' });
        assert.match(commit, /abc1234dea — 1 file changed/);
        assert.match(commit, /\+commit hunk/);
        assert.match(await ghRun({ repo: 'o/r', action: 'diff' }), /needs a PR number or a commit sha/);
    });

    test('errors name the problem — bad repo, missing path, 404, unknown action', async () => {
        assert.match(await ghRun({ repo: 'noslash' }), /owner\/name/);
        assert.match(await ghRun({ repo: 'o/r', action: 'file' }), /needs a path/);
        assert.match(await ghRun({ repo: 'o/r', action: 'bogus' }), /unknown action/);
        const nf = await ghRun({ repo: 'no/such' });
        assert.match(nf, /not found/);
        assert.match(nf, /public repos/);
    });
});

describe('web_fetch tool', () => {
    let srv;
    before(async () => {
        srv = http.createServer((req, res) => {
            if (req.url === '/page') {
                res.setHeader('Content-Type', 'text/html');
                return res.end('<html><body><style>x{}</style><h1>Hello</h1><p>world &amp; friends</p><script>bad()</script></body></html>');
            }
            if (req.url === '/data') {
                res.setHeader('Content-Type', 'application/json');
                return res.end('{"a":1}');
            }
            res.statusCode = 404; res.end('no');
        });
        await new Promise(r => srv.listen(0, '127.0.0.1', r));
    });
    after(() => srv.close());
    const base = () => `http://127.0.0.1:${srv.address().port}`;

    test('fetches a page and strips html to text', async () => {
        const out = await runTool('web_fetch', JSON.stringify({ url: `${base()}/page` }));
        assert.match(out, /Hello\s+world & friends/);
        assert.doesNotMatch(out, /script|<|bad\(\)/);
    });

    test('json comes back readable; errors name the problem', async () => {
        assert.match(await runTool('web_fetch', JSON.stringify({ url: `${base()}/data` })), /"a": ?1/);
        assert.match(await runTool('web_fetch', JSON.stringify({ url: 'ftp://x' })), /http\(s\) urls only/);
        assert.match(await runTool('web_fetch', JSON.stringify({ url: `${base()}/missing` })), /HTTP 404/);
        assert.match(await runTool('web_fetch', JSON.stringify({ url: 'not a url' })), /bad url/);
    });
});

describe('memory_search', () => {
    let uid, room, cardA, cardB, arcId;
    const mem = (content, { type = 'fact', trigs = [], card = null, arc = null, sup = null, room: r } = {}) => {
        const mid = db.prepare('INSERT INTO memories (content,type,origin,room_arcs_id_fk) VALUES (?,?,?,?)')
            .run(content, type, 'smart', arc).lastInsertRowid;
        db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)').run(r ?? room, mid);
        for (const w of trigs) db.prepare('INSERT INTO memory_triggers (memories_id_fk,word) VALUES (?,?)').run(mid, w);
        if (card) db.prepare('INSERT INTO memory_cards (memories_id_fk,cards_id_fk) VALUES (?,?)').run(mid, card);
        if (sup === 'self') db.prepare('UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk WHERE memories_id_pk=?').run(mid);
        else if (sup) db.prepare('UPDATE memories SET superseded_by_memories_id_fk=? WHERE memories_id_pk=?').run(sup, mid);
        return mid;
    };
    const call = (args, cardId = cardA, conn) =>
        runTool('memory_search', JSON.stringify(args), conn ?? boundConn(uid, 9, { memory_search: [9] }), room, cardId);

    before(() => {
        // The raw-import handle gets the schema block only — server.js is
        // what runs migrateSchema. memory_search selects a migrated column
        // (invalidated_at_msg), so this suite migrates its own throwaway
        // BOLLOCKS_DATA db like a booted server would.
        migrateSchema();
        uid = createUser('memsrch', 'pw');
        room = db.prepare("INSERT INTO rooms (name, owner_users_id_fk) VALUES ('Memsrch room', ?)").run(uid).lastInsertRowid;
        cardA = db.prepare("INSERT INTO cards (owner_users_id_fk,name) VALUES (?,'Rem')").run(uid).lastInsertRowid;
        cardB = db.prepare("INSERT INTO cards (owner_users_id_fk,name) VALUES (?,'Jex')").run(uid).lastInsertRowid;
        arcId = db.prepare("INSERT INTO room_arcs (rooms_id_fk,title,status) VALUES (?,'The Heist','resolved')").run(room).lastInsertRowid;
        const other = db.prepare("INSERT INTO rooms (name, owner_users_id_fk) VALUES ('Elsewhere', ?)").run(uid).lastInsertRowid;
        mem('The alarm clock was a gift from Karima', { trigs: ['alarm', 'karima'] });
        mem('Rem secretly winds the alarm every night', { card: cardA });
        mem('Jex dreads the alarm and all mornings', { card: cardB });
        mem('They cracked the vault at dawn', { arc: arcId });
        mem('The alarm battery died last winter', { sup: 'self' });
        const win = mem('A different alarm entirely', {});
        mem('This old alarm line was replaced', { sup: win });
        mem('An alarm in another room', { room: other });
    });

    test('finds shared + own card rows, marked and headed', async () => {
        const out = await call({ query: 'alarm' });
        assert.match(out, /^"alarm" — \d+ memories:/);
        assert.match(out, /gift from Karima.*\(triggers: alarm, ?karima\)/);
        assert.match(out, /Rem secretly winds.*\(for: Rem\)/);
        assert.match(out, /battery died.*\(retired\)/);
        assert.match(out, /line was replaced.*\(superseded\)/);
        assert.doesNotMatch(out, /Jex dreads|another room/);
    });

    test("card scope is per-caller — another card's notes never leak", async () => {
        const asB = await call({ query: 'alarm' }, cardB);
        assert.match(asB, /Jex dreads.*\(for: Jex\)/);
        assert.doesNotMatch(asB, /Rem secretly/);
        // No card (a human's bare /tool call): shared only.
        const anon = await call({ query: 'alarm' }, null);
        assert.doesNotMatch(anon, /Rem secretly|Jex dreads/);
    });

    test('arc titles search — folded beats reachable by thread name', async () => {
        const out = await call({ query: 'heist' });
        assert.match(out, /cracked the vault at dawn.*\(story: The Heist\)/);
    });

    test('count caps; empty and missing queries explain themselves', async () => {
        const one = await call({ query: 'alarm', count: 1 });
        assert.match(one, /^"alarm" — 1 of \d+ memories:/);
        assert.match(await call({ query: 'zzzznothing' }), /No memories matching "zzzznothing"/);
        assert.match(await call({}), /query or a date window/);
        assert.match(await runTool('memory_search', '{"query":"alarm"}',
            boundConn(uid, 9, { memory_search: [9] }), room), /Rem secretly|alarm/i); // null cardId → shared + unfolded only
    });

    test('hits carry a chat-id breadcrumb back to the transcript', async () => {
        const early = db.prepare("INSERT INTO messages (rooms_id_fk,cards_id_fk,text) VALUES (?,NULL,'the alarm talk')").run(room).lastInsertRowid;
        const late = db.prepare("INSERT INTO messages (rooms_id_fk,cards_id_fk,text) VALUES (?,NULL,'later talk')").run(room).lastInsertRowid;
        const anchor = mem('The alarm has a chat anchor', {});
        // Pin send_dates around the memory's created stamp — datetime
        // resolution is seconds, so real same-second inserts can't
        // order the assertion deterministically.
        db.prepare("UPDATE messages SET send_date='2026-12-20 10:00:00' WHERE messages_id_pk=?").run(early);
        db.prepare("UPDATE messages SET send_date='2026-12-20 11:00:00' WHERE messages_id_pk=?").run(late);
        db.prepare("UPDATE memories SET created='2026-12-20 10:05:00' WHERE memories_id_pk=?").run(anchor);
        const out = await call({ query: 'chat anchor' });
        assert.match(out, new RegExp(`chat #${early}\\b`));
        assert.doesNotMatch(out, new RegExp(`chat #${late}\\b`));
    });

    test('windows by days, since and until — date-only recall works', async () => {
        const old = mem('The old alarm story from weeks ago', {});
        db.prepare("UPDATE memories SET created='2026-12-01 10:00:00' WHERE memories_id_pk=?").run(old);
        // days=1 keeps today only — "last week" asks get a date mode
        // instead of widening the query into word soup.
        const day = await call({ query: 'alarm', days: 1 });
        assert.match(day, /gift from Karima/);
        assert.doesNotMatch(day, /weeks ago/);
        // A bare window needs no query — "what do I remember from last week".
        const win = await call({ since: '2026-12-01', until: '2026-12-10' });
        assert.match(win, /since 2026-12-01, until 2026-12-10 — 1 memory:/);
        assert.match(win, /weeks ago/);
        assert.doesNotMatch(win, /gift from Karima/);
        // Malformed dates refuse instead of silently widening.
        assert.match(await call({ query: 'alarm', since: 'december' }), /YYYY-MM-DD/);
    });

    test('bare-window count pages from the window bound (#513)', async () => {
        // days=1 is a start bound — count takes the window's OLDEST N,
        // the same read history makes. The two oldest visible rows were
        // seeded first and still carry today's created.
        const win = await call({ days: 1, count: 2 });
        assert.match(win, /last 1d — 2 of \d+ memories:/);
        assert.match(win, /gift from Karima/);
        assert.match(win, /Rem secretly winds/);
        // until-only is an end bound — newest N. A second backdated row
        // gives the window a head and a tail to pick between.
        const later = mem('The later old alarm story', {});
        db.prepare("UPDATE memories SET created='2026-12-05 10:00:00' WHERE memories_id_pk=?").run(later);
        const end = await call({ until: '2026-12-10', count: 1 });
        assert.match(end, /later old alarm story/);
        assert.doesNotMatch(end, /weeks ago/);
    });

    test('FTS recall: AND semantics drop one-word noise, OR rescues sloppy queries', async () => {
        // Both words must hit content — 'alarm'-only rows are noise now.
        const both = await call({ query: 'alarm gift' });
        assert.match(both, /gift from Karima/);
        assert.doesNotMatch(both, /battery died|different alarm|old alarm line/);
        // Stemming: 'winding' stems to 'wind', matching 'winds'.
        assert.match(await call({ query: 'winding' }), /Rem secretly winds/);
        // Irregulars: 'fell' expands to its group, reaching 'fallen'.
        mem('The vase fell off the sill', {});
        assert.match(await call({ query: 'fallen' }), /vase fell off the sill/);
        // OR fallback: no row holds both words, each alone still lands.
        const or = await call({ query: 'gift vault' });
        assert.match(or, /gift from Karima/);
        assert.match(or, /cracked the vault/);
    });

    test('uncapped results trim to 50 — the head reports the real total', async () => {
        for (let i = 0; i < 55; i++) mem(`Filler alarm variant ${i}`, {});
        const out = await call({ query: 'alarm' });
        const total = out.match(/^"alarm" — 50 of (\d+) memories:/);
        assert.ok(total, out.slice(0, 80));
        assert.ok(Number(total[1]) > 50);
        // count still pages past the cap.
        const wide = await call({ query: 'alarm', count: 60 });
        assert.match(wide, /^"alarm" — 60 of \d+ memories:/);
    });
});

describe('hop cap wrap-up + failure lines', () => {
    let s, llm, llmDown, dataDir;
    before(async () => {
        // Calls a tool on every pass while defs are attached; with defs
        // stripped (the cap wrap-up) it answers with what it gathered.
        let n = 0;
        llm = await mockLLM(body => JSON.parse(body).tools
            ? { content: '', finish_reason: 'tool_calls', tool_calls: [
                { id: `call_${++n}`, type: 'function', function: { name: 'use_tool', arguments: '{"name":"get_time","arguments":"{}"}' } },
            ] }
            : { content: 'Wrapped up with what I had.' });
        llmDown = await mockLLM({ status: 500 });
        dataDir = tmp('tools-cap');
        s = await boot(dataDir);
        await s.login('admin');
    });
    after(async () => { await s.stop(); await llm.close(); await llmDown.close(); });

    test('hop cap strips tools and forces a wrap-up reply', async () => {
        const profId = (await s.post('profiles', { name: 'Cap', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('tools/conns', { name: 'get_time', conns: [profId] });
        const card = (await s.post('cards', { name: 'Looper', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Cap room' })).json.id;
        await s.post('members', { room, cardId: card });

        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        // The wrap-up pass produced the reply rather than dropping silent.
        assert.equal(r.json.text, 'Wrapped up with what I had.');

        const reqs = llm.requests.filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
        // 5 call-executing hops + the capped fetch + 1 wrap-up = 7; the
        // last request carries no defs and stub tool replies.
        assert.equal(reqs.length, 7);
        assert.equal(reqs[6].tools, undefined);
        const stub = reqs[6].messages.filter(m => m.role === 'tool').at(-1);
        assert.match(stub.content, /budget spent/);
    });

    test('the tools/hops setting shrinks the loop budget', async () => {
        assert.equal((await s.post('tools/hops', { maxHops: 2 })).status, 200);
        try {
            const profId = (await s.post('profiles', { name: 'Cap2', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
            await s.post('tools/conns', { name: 'get_time', conns: [profId] });
            const card = (await s.post('cards', { name: 'Looper2', profileId: profId })).json.id;
            const room = (await s.post('rooms', { name: 'Cap2 room' })).json.id;
            await s.post('members', { room, cardId: card });

            const at = llm.requests.length;
            const r = await s.post('generate', { room, card });
            assert.equal(r.status, 200);
            assert.equal(r.json.text, 'Wrapped up with what I had.');
            // 2 call-executing hops + the capped fetch + 1 wrap-up = 4.
            const reqs = llm.requests.slice(at).filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
            assert.equal(reqs.length, 4);
            assert.equal(reqs[3].tools, undefined);
        } finally { await s.post('tools/hops', { maxHops: 5 }); }
    });

    test('a dead endpoint posts a couldnt-reply line instead of hanging', async () => {
        const profId = (await s.post('profiles', { name: 'Down', apiUrl: `${llmDown.url}/v1`, model: 'mock-7b' })).json.id;
        const card = (await s.post('cards', { name: 'Silent', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Down room' })).json.id;
        await s.post('members', { room, cardId: card });

        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 500);
        const msgs = (await s.get(`room?id=${room}`)).json.messages;
        const line = msgs.find(m => m.kind === 'sys' && /couldn't reply/.test(m.text));
        assert.match(line.text, /^Silent → couldn't reply — the endpoint answered 500/);
        assert.equal(line.stype, 'tool'); // same toggle bucket as the echoes
    });
    test('/continue nudges the last AI speaker and posts a marker', async () => {
        // Fresh profile with no tools bound — the mock answers in text.
        const profId = (await s.post('profiles', { name: 'Plain', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        const card = (await s.post('cards', { name: 'Again', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Cont room' })).json.id;
        await s.post('members', { room, cardId: card });

        const r = await s.post('say', { room, text: '/continue' });
        assert.equal(r.status, 200);
        assert.equal(r.json.kind, 'ai');
        assert.equal(r.json.text, 'Wrapped up with what I had.');
        const msgs = (await s.get(`room?id=${room}`)).json.messages;
        const mark = msgs.find(m => m.kind === 'sys' && /→ continue Again/.test(m.text));
        assert.equal(mark.stype, 'tool'); // the → glob groups it with the echoes

        // A couldn't-reply line retargets the default — a second member
        // speaks last, but the nudge still picks the card that died.
        const ghost = (await s.post('cards', { name: 'Ghost', profileId: profId })).json.id;
        await s.post('members', { room, cardId: ghost });
        await s.post('say', { room, text: 'After you, Ghost.' });
        await s.post('say', { room, text: '/sys Ghost → couldn\'t reply — it returned nothing' });
        await s.post('say', { room, text: '/continue' });
        const marks = (await s.get(`room?id=${room}`)).json.messages
            .filter(m => m.kind === 'sys' && /→ continue/.test(m.text));
        assert.match(marks.at(-1).text, /continue Ghost/);

        // Named targeting + refusal on unknown name.
        assert.equal((await s.post('say', { room, text: '/continue Nobody' })).status, 400);

        // Only the card's owner may nudge — another member is refused.
        await s.post('register', { handle: 'alice', password: 'pw123456' });
        const alice = (await s.get('users')).json.users.find(u => u.handle === 'alice');
        await s.post('members', { room, userId: alice.id });
        const denied = await asUser(s, 'alice')(() => s.post('say', { room, text: '/continue Again' }));
        assert.equal(denied.status, 403);
        assert.match(denied.json.error, /only Again's owner/);

        await s.post('rooms/delete', { id: room });
    });

});


describe('direct call style + mid-loop retry', () => {
    let s, llm, script;
    before(async () => {
        // A scriptable mock: each test queues the replies its hops need;
        // an empty queue answers plainly.
        script = [];
        llm = await mockLLM(() => script.length ? script.shift() : { content: 'Kira: done.' });
        s = await boot(tmp('tools-direct'));
        await s.login('admin');
    });
    after(async () => { await s.stop(); await llm.close(); });

    const mkRoom = async (name, cardName, { direct = false, tools = [] } = {}) => {
        const profId = (await s.post('profiles', { name, apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('tools/connTools', { conn: profId, tools });
        if (direct) assert.equal((await s.post('tools/style', { conn: profId, style: 'direct' })).status, 200);
        const card = (await s.post('cards', { name: cardName, profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: `${name} room` })).json.id;
        await s.post('members', { room, cardId: card });
        return { profId, card, room };
    };
    const reqs = at => llm.requests.slice(at).filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));

    test('connTools direct flag round-trips and ships real defs in the request', async () => {
        const { profId, card, room } = await mkRoom('Direct', 'Dira', { direct: true, tools: ['get_time'] });
        assert.ok((await s.get('tools')).json.direct.includes(profId));
        // Route guards: unknown profile 404, bad style 400.
        assert.equal((await s.post('tools/style', { conn: 999999, style: 'direct' })).status, 404);
        assert.equal((await s.post('tools/style', { conn: profId, style: 'sideways' })).status, 400);

        script = [
            { content: '', finish_reason: 'tool_calls', tool_calls: [
                { id: 'call_d1', type: 'function', function: { name: 'get_time', arguments: '{}' } }] },
            { content: 'Dira: it is noon somewhere.' },
        ];
        const at = llm.requests.length;
        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        assert.equal(r.json.text, 'it is noon somewhere.');
        const bodies = reqs(at);
        // Real defs ride the request with use_tool kept as the index —
        // and the model's direct get_time call ran in one hop.
        const names = bodies[0].tools.map(t => t.function.name);
        assert.ok(names.includes('get_time'));
        assert.ok(names.includes('use_tool'));
        assert.equal(bodies.length, 2);
        const msgs = (await s.get(`room?id=${room}`)).json.messages;
        assert.ok(msgs.some(m => /^Dira → get_time → /.test(m.text)));
        await s.post('rooms/delete', { id: room });
    });

    test('catalog connections still get only the use_tool envelope', async () => {
        const { card, room } = await mkRoom('Cata', 'Catta', { tools: ['get_time'] });
        script = [{ content: 'Catta: plain answer.' }];
        const at = llm.requests.length;
        assert.equal((await s.post('generate', { room, card })).status, 200);
        assert.deepEqual(reqs(at)[0].tools.map(t => t.function.name), ['use_tool']);
        await s.post('rooms/delete', { id: room });
    });

    test('an empty response retries once before giving up', async () => {
        const { card, room } = await mkRoom('Flaky', 'Flake');
        script = [{ content: '' }, { content: 'Flake: back after the blank.' }];
        const at = llm.requests.length;
        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        assert.equal(r.json.text, 'back after the blank.');
        assert.equal(reqs(at).length, 2);
        await s.post('rooms/delete', { id: room });
    });

    test('a mid tool-call death names itself and /continue steers the resume', async () => {
        const { card, room } = await mkRoom('MidTool', 'Midway', { direct: true, tools: ['get_time'] });
        script = [
            { content: '', finish_reason: 'tool_calls', tool_calls: [
                { id: 'call_m1', type: 'function', function: { name: 'get_time', arguments: '{}' } }] },
            { content: '' }, // the post-tool hop dies empty
            { content: '' }, // and so does the one retry
        ];
        assert.equal((await s.post('generate', { room, card })).status, 500);
        const msgs = (await s.get(`room?id=${room}`)).json.messages;
        const line = msgs.find(m => m.kind === 'sys' && /couldn't reply/.test(m.text));
        assert.match(line.text, /^Midway → couldn't reply — it returned nothing mid tool-call$/);
        assert.ok(msgs.some(m => /^Midway → get_time → /.test(m.text)));

        // /continue sees the in-flight echo and tells the model to pick
        // the call back up rather than apologize and move on.
        script = [{ content: 'Midway: it was half past when I checked.' }];
        const at = llm.requests.length;
        const c = await s.post('say', { room, text: '/continue' });
        assert.equal(c.status, 200);
        assert.match(JSON.stringify(reqs(at)[0].messages), /cut off mid function-call/);
        await s.post('rooms/delete', { id: room });
    });

    test('/continue after a plain failure stays generic', async () => {
        const { card, room } = await mkRoom('Plain', 'Placid');
        script = [{ content: '' }, { content: '' }];
        assert.equal((await s.post('generate', { room, card })).status, 500);
        const line = (await s.get(`room?id=${room}`)).json.messages
            .find(m => m.kind === 'sys' && /couldn't reply/.test(m.text));
        assert.match(line.text, /^Placid → couldn't reply — it returned nothing$/);

        script = [{ content: 'Placid: second try.' }];
        const at = llm.requests.length;
        assert.equal((await s.post('say', { room, text: '/continue' })).status, 200);
        const body = JSON.stringify(reqs(at)[0].messages);
        assert.doesNotMatch(body, /mid function-call/);
        assert.match(body, /carry on/);
        await s.post('rooms/delete', { id: room });
    });
});
