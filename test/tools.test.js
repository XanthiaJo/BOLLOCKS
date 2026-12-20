// Tool-calling: profile opts in via tools=[web_search]; generateReply runs
// the model's tool_calls through the registry and re-asks. The search
// backend is stubbed with a tiny SearXNG-shaped mock (BOLLOCKS_SEARX_URL).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, tmp, mockLLM } from './helpers.js';
import { toolsFor, runTool, parseDdgLite } from '../src/lib/tools.js';

describe('tool registry', () => {
    test('toolsFor returns defs only for known, opted-in names', () => {
        assert.equal(toolsFor({ tools: '' }).length, 0);
        assert.equal(toolsFor({ tools: 'nope' }).length, 0);
        assert.equal(toolsFor({ tools: '["nope"]' }).length, 0);
        const defs = toolsFor({ tools: '["web_search","nope"]' });
        assert.equal(defs.length, 1);
        assert.equal(defs[0].function.name, 'web_search');
    });

    test('runTool reports unknown tools and bad args instead of throwing', async () => {
        assert.match(await runTool('nope', '{}'), /Unknown tool/);
        assert.match(await runTool('web_search', '{bad'), /malformed/);
    });

    test('parseDdgLite extracts title, snippet and real url from lite markup', () => {
        const html = `
          <td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=abc" class='result-link'>Result <b>One</b></a></td>
          <td class='result-snippet'>The first <b>snippet</b> &amp; more.</td>
          <td><a rel="nofollow" href="https://direct.example/b" class="result-link">Result Two</a></td>
          <td class='result-snippet'>Second snippet.</td>`;
        const rows = parseDdgLite(html);
        assert.equal(rows.length, 2);
        assert.equal(rows[0], 'Result One — The first snippet & more. (https://example.com/a)');
        assert.equal(rows[1], 'Result Two — Second snippet. (https://direct.example/b)');
        assert.equal(parseDdgLite('<html>nothing</html>').length, 0);
    });
});

describe('reply tool loop (mock LLM + mock searx)', () => {
    let s, llm, searx;
    before(async () => {
        searx = http.createServer((req, res) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ results: [
                { title: 'Earl Grey', content: 'A black tea flavoured with bergamot.', url: 'https://tea.example/earl' },
            ] }));
        });
        await new Promise(r => searx.listen(0, '127.0.0.1', r));
        const searxUrl = `http://127.0.0.1:${searx.address().port}`;

        // First hop: the model asks for web_search. Second hop (request now
        // contains a role:tool message): it answers with the result.
        llm = await mockLLM(body => JSON.parse(body).messages.some(m => m.role === 'tool')
            ? { content: 'Kira: It is Earl Grey, obviously.' }
            : { content: '', finish_reason: 'tool_calls', tool_calls: [
                { id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{"query":"earl grey tea"}' } },
            ] });
        s = await boot(tmp('tools'), { BOLLOCKS_SEARX_URL: searxUrl });
        await s.login('admin');
    });
    after(async () => { await s.stop(); await llm.close(); searx.close(); });

    test('generate executes web_search and feeds the result back', async () => {
        const profId = (await s.post('profiles', { name: 'Tools', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('profiles/update', { id: profId, name: 'Tools', apiUrl: `${llm.url}/v1`, model: 'mock-7b', tools: ['web_search'] });
        const card = (await s.post('cards', { name: 'Kira', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Tools room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'What tea is this?' });

        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        assert.equal(r.json.text, 'It is Earl Grey, obviously.');

        // Hop 1 carried the tool defs; hop 2 carried the tool result.
        const reqs = llm.requests.filter(r => r.url.endsWith('/chat/completions')).map(r => JSON.parse(r.body));
        assert.equal(reqs.length, 2);
        assert.equal(reqs[0].tools[0].function.name, 'web_search');
        const toolMsg = reqs[1].messages.find(m => m.role === 'tool');
        assert.equal(toolMsg.tool_call_id, 'call_1');
        assert.match(toolMsg.content, /Earl Grey — A black tea flavoured with bergamot\./);

        const logs = (await s.get(`promptlog?room=${room}`)).json.logs;
        assert.ok(logs.some(l => l.kind === 'reply-tool'));
    });
});

describe('search-kind api_profiles', () => {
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
                { id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{"query":"anything"}' } },
            ] });
        // NO BOLLOCKS_SEARX_URL — the only backend is the in-app profile.
        s = await boot(tmp('searchconn'));
        await s.login('admin');
    });
    after(async () => { await s.stop(); await llm.close(); searx.close(); });

    test('kind=search round-trips and is kept out of the active-model slot', async () => {
        const id = (await s.post('profiles', { name: 'House searx', apiUrl: `http://127.0.0.1:${searx.address().port}`, kind: 'search' })).json.id;
        const prof = (await s.get('profiles')).json.profiles.find(p => p.id === id);
        assert.equal(prof.kind, 'search');
        // First profile normally auto-activates — a search conn must not.
        assert.equal(prof.active, 0);
        const act = await s.post('profiles/activate', { id });
        assert.equal(act.status, 400);
    });

    test('web_search uses the stored search connection, no env needed', async () => {
        const searxId = (await s.post('profiles', { name: 'House searx', apiUrl: `http://127.0.0.1:${searx.address().port}`, kind: 'search' })).json.id;
        const profId = (await s.post('profiles', { name: 'Tools', apiUrl: `${llm.url}/v1`, model: 'mock-7b' })).json.id;
        await s.post('profiles/update', { id: profId, name: 'Tools', apiUrl: `${llm.url}/v1`, model: 'mock-7b', tools: ['web_search'] });
        const card = (await s.post('cards', { name: 'Kira', profileId: profId })).json.id;
        const room = (await s.post('rooms', { name: 'Search conn room' })).json.id;
        await s.post('members', { room, cardId: card });
        await s.post('say', { room, text: 'Look something up' });

        const r = await s.post('generate', { room, card });
        assert.equal(r.status, 200);
        assert.equal(r.json.text, 'Answered via the stored connection.');
        const toolMsg = llm.requests.map(r => JSON.parse(r.body)).flatMap(b => b.messages).find(m => m.role === 'tool');
        assert.match(toolMsg.content, /From the in-app connection/);
        assert.ok(searxId > 0);
    });

    test('GET /api/tools lists the registry and the user’s backends', async () => {
        const r = await s.get('tools');
        assert.equal(r.status, 200);
        assert.deepEqual(r.json.tools.map(t => t.name), ['web_search']);
        assert.ok(r.json.tools[0].description.length > 10);
        // The two 'House searx' connections created above show as backends.
        assert.equal(r.json.backends.searchConns.length, 2);
        assert.ok(r.json.backends.searchConns.every(c => c.api_url));
        assert.equal(r.json.backends.ddg, true); // zero-config fallback always listed
        assert.equal(r.json.backends.envTavily, false);
        assert.equal(r.json.backends.envSearx, '');
    });
});
