// Connection ceilings: a connection's context_size / max_response cap
// every call through it — whatever the caller's own budget asks.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mockLLM } from './helpers.js';
import { llmFetch } from '../src/lib/llm.js';

let ext, conn;
const sent = async body => {
    const n = ext.requests.length;
    await llmFetch(conn, body);
    return JSON.parse(ext.requests.at(n).body);
};

before(async () => {
    ext = await mockLLM('ok');
    conn = { apiUrl: `${ext.url}/v1`, context_size: 400, max_response: 100 };
});
after(() => ext.close());

describe('connection token ceilings', () => {

    test('max_response clamps the caller\'s max_tokens', async () => {
        const r = await sent({ model: 'm', messages: [{ role: 'user', content: 'hi' }], max_tokens: 500 });
        assert.equal(r.max_tokens, 100);
    });

    test('max_response supplies max_tokens the caller never set', async () => {
        const r = await sent({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
        assert.equal(r.max_tokens, 100);
    });

    test('a smaller caller budget still wins', async () => {
        const r = await sent({ model: 'm', messages: [{ role: 'user', content: 'hi' }], max_tokens: 40 });
        assert.equal(r.max_tokens, 40);
    });

    test('a non-positive max_tokens never reaches the wire — the ceiling supplies the cap', async () => {
        const r = await sent({ model: 'm', messages: [{ role: 'user', content: 'hi' }], max_tokens: -1 });
        assert.equal(r.max_tokens, 100); // conn.max_response still caps "unlimited" callers
    });

    test('a non-positive max_tokens with a 0 ceiling omits the field entirely', async () => {
        const prev = conn; conn = { ...conn, max_response: 0 };
        const r = await sent({ model: 'm', messages: [{ role: 'user', content: 'hi' }], max_tokens: -1 });
        assert.equal(r.max_tokens, undefined); // provider decides — OpenAI-style APIs 400 on -1
        conn = prev;
    });

    test('0 ceilings leave the request alone', async () => {
        const prev = conn; conn = { ...conn, context_size: 0, max_response: 0 };
        const r = await sent({ model: 'm', messages: [{ role: 'user', content: 'hi' }], max_tokens: 500 });
        assert.equal(r.max_tokens, 500);
        conn = prev;
    });

    test('context_size shrinks oversized non-system text — system untouched', async () => {
        const sys = 'you are a test';
        const r = await sent({ model: 'm', messages: [
            { role: 'system', content: sys },
            { role: 'user', content: 'x'.repeat(4000) },   // ~1000 tok — way past 400
        ] });
        assert.equal(r.messages[0].content, sys);                       // system never cut
        assert.ok(r.messages[1].content.startsWith('…'));               // oldest text dropped
        const total = r.messages.reduce((a, m) => a + Math.ceil(m.content.length / 4), 0);
        assert.ok(total <= 400, `total ${total} over cap`);
        assert.ok(r.messages[1].content.length >= 200, 'keeps the freshest tail');
    });

    test('multi-part content trims only the text part', async () => {
        const r = await sent({ model: 'm', messages: [
            { role: 'user', content: [
                { type: 'text', text: 'y'.repeat(4000) },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } },
            ] },
        ] });
        const txt = r.messages[0].content.find(p => p.type === 'text');
        assert.ok(txt.text.startsWith('…'));
        assert.equal(r.messages[0].content.find(p => p.type === 'image_url').image_url.url, 'data:image/png;base64,AA');
    });
});
