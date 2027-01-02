// Fake ACP agent for tests — newline-delimited JSON-RPC over stdio.
// Speaks just enough of the protocol to prove the client works:
// initialize/session/new/session/prompt, a tool_call update pair on every
// turn, an fs/read_text_file call when the prompt says 'readfile', and a
// session/request_permission it holds open when it says 'needs approval'.
let buf = '';
const pending = new Map();
const send = o => process.stdout.write(JSON.stringify(o) + '\n');
const update = (sessionId, u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } });
const chunk = (sessionId, text) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const finish = (sessionId, id, text) => { chunk(sessionId, text); send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }); };
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 1);
        if (l.trim()) onMsg(JSON.parse(l));
    }
});
// 'zombie' in a prompt makes the fake go fully silent — the dead-transport
// case (#481 live: nc alive, remote dead). Nothing is answered after that,
// not even the spec-mandated -32601, so the client's probe times out.
let zombie = false;
function onMsg(m) {
    if (zombie) return;
    const sid = m.params?.sessionId;
    if (m.method === 'initialize') {
        // Record offered client capabilities (one JSON line per init) so
        // tests can assert local vs remote cards get different sets.
        if (process.env.FAKE_CAPS_LOG)
            import('node:fs').then(fs => fs.appendFileSync(process.env.FAKE_CAPS_LOG, JSON.stringify(m.params?.clientCapabilities || {}) + '\n'));
        return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentInfo: { name: 'fake-acp', version: '0' } } });
    }
    if (m.method === 'session/new')
        return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'fake-1' } });
    // session/cancel (a notification) settles a 'hang'-wedged prompt with a
    // cancelled stopReason — the graceful watchdog path. 'stall' prompts
    // are never stored, so they ignore the cancel and force the kill path.
    if (m.method === 'session/cancel') {
        for (const [k, p] of [...pending]) {
            if (!k.startsWith('hang:')) continue;
            pending.delete(k);
            send({ jsonrpc: '2.0', id: p.id, result: { stopReason: 'cancelled' } });
        }
        return;
    }
    if (m.method === 'session/prompt') {
        const text = (m.params.prompt || []).map(c => c.text || '').join('\n');
        // Trigger words are matched on the LAST transcript line only — a
        // respawned session replays the whole room history, and whole-text
        // matching re-triggers on an old 'hang'/'needs approval'/'readfile'
        // line nobody answers (the #481 watchdog test hits exactly this).
        const lastLine = text.trim().split('\n').pop();
        update(sid, { sessionUpdate: 'tool_call', toolCallId: 'tc1', title: 'ponder the request', kind: 'think', status: 'in_progress' });
        update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed' });
        if (/needs approval/i.test(lastLine)) {
            pending.set('perm-req', { sid, id: m.id });
            return send({ jsonrpc: '2.0', id: 'perm-req', method: 'session/request_permission',
                params: { sessionId: sid, toolCall: { toolCallId: 'tc2', title: 'delete everything' },
                    options: [{ optionId: 'o-allow', name: 'Allow once', kind: 'allow_once' }, { optionId: 'o-deny', name: 'Reject', kind: 'reject_once' }] } });
        }
        // 'hang' simulates a wedged agent turn — tool updates go out, the
        // session/prompt result never does (the #481 live failure shape).
        // A session/cancel can still unstick it. 'stall' is worse — it
        // ignores even the cancel, so only killing the process recovers.
        if (/stall/i.test(lastLine)) return;
        // 'zombie' replies normally, THEN goes silent — the idle-dead case
        // (#481 live: remote died between turns, nc lingered on).
        if (/zombie/i.test(lastLine)) { const r = finish(sid, m.id, 'Fake agent reply.'); zombie = true; return r; }
        if (/hang/i.test(lastLine)) { pending.set(`hang:${m.id}`, { sid, id: m.id }); return; }
        if (/readfile/i.test(lastLine)) {
            pending.set('fs-req', { sid, id: m.id });
            return send({ jsonrpc: '2.0', id: 'fs-req', method: 'fs/read_text_file', params: { sessionId: sid, path: 'hello.txt' } });
        }
        // 'echo' answers with the whole prompt text so tests can assert
        // exactly which room lines were (and weren't) delivered.
        if (/echo/i.test(lastLine)) return finish(sid, m.id, `Echo:${text}`);
        return finish(sid, m.id, 'Fake agent reply.');
    }
    // Client responses to the requests we made.
    const p = pending.get(m.id);
    if (p) {
        pending.delete(m.id);
        if (m.id === 'perm-req') {
            const ok = m.result?.outcome?.outcome === 'selected' && m.result.outcome.optionId === 'o-allow';
            return finish(p.sid, p.id, ok ? 'Permission granted, doing it.' : 'Permission refused.');
        }
        if (m.id === 'fs-req')
            return finish(p.sid, p.id, `Read: ${m.result?.content || m.error?.message || 'ERROR'}`);
    }
    // Spec: unknown request methods must get -32601. This is also what
    // answers the client's bollocks/probe liveness check.
    if (m.method && m.id !== undefined)
        send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } });
}
