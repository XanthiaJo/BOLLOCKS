import { db } from '../db.js';

// Persist each LLM call for later inspection — genStats only keeps the last
// request in memory, and prod has no DB access. Newest 50 rows per room.
// warn marks a suspect call ('empty'/'truncated'/'http …'/'parse') so a
// no-op pass is distinguishable from a quiet one.
export function logPrompt(roomId, cardId, kind, reqBody, text, usage, warn = null) {
    // Reasoning sits inside completion_tokens on OpenAI-shaped reports —
    // stored apart so the UI can split thinking spend from visible output.
    const reasoning = usage?.completion_tokens_details?.reasoning_tokens ?? usage?.reasoning_tokens ?? null;
    db.prepare('INSERT INTO prompt_logs (rooms_id_fk,cards_id_fk,kind,request,response,prompt_tokens,completion_tokens,reasoning_tokens,warn) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(roomId, cardId, kind, JSON.stringify(reqBody), text || '', usage?.prompt_tokens ?? null, usage?.completion_tokens ?? null, reasoning, warn);
    db.prepare('DELETE FROM prompt_logs WHERE rooms_id_fk=? AND prompt_logs_id_pk NOT IN (SELECT prompt_logs_id_pk FROM prompt_logs WHERE rooms_id_fk=? ORDER BY prompt_logs_id_pk DESC LIMIT 500)')
        .run(roomId, roomId);
}
export const tok = s => Math.ceil((s || '').length / 4); // rough chars/4 estimate

const extraBody = conn => { try { return JSON.parse(conn.extra_body || '{}'); } catch { return {}; } };

// Connection ceilings — the max this connection will use no matter what a
// page's own budget asks: max_response caps (and supplies) max_tokens,
// context_size caps the total prompt (the oldest text in the biggest
// non-system message shrinks first; system prompts are never cut).
const msgTok = m => typeof m.content === 'string' ? tok(m.content)
    : (m.content || []).filter(p => p.type === 'text').reduce((a, p) => a + tok(p.text), 0);

function applyCeilings(conn, body) {
    const out = { ...body };
    // A non-positive max_tokens is the caller's "no cap" opt-in (mem_unlimited
    // sends -1). Only Ollama speaks that dialect — OpenAI-style endpoints 400
    // on a negative — so it never leaves this function: the field is omitted
    // (provider decides the cap) unless the connection ceiling supplies it.
    if (out.max_tokens !== undefined && out.max_tokens <= 0) delete out.max_tokens;
    if (conn.max_response > 0) out.max_tokens = Math.min(out.max_tokens ?? Infinity, conn.max_response);
    const cap = conn.context_size || 0;
    if (!cap) return out;
    while ((out.messages || []).reduce((a, m) => a + msgTok(m), 0) > cap) {
        let idx = -1;
        for (let i = 0; i < out.messages.length; i++)
            if (out.messages[i].role !== 'system' && msgTok(out.messages[i]) > (idx < 0 ? 0 : msgTok(out.messages[idx]))) idx = i;
        if (idx < 0) break;
        const over = out.messages.reduce((a, m) => a + msgTok(m), 0) - cap;
        const shrink = Math.min(over, msgTok(out.messages[idx]) - 50);
        if (shrink <= 0) break;
        const m = out.messages[idx];
        out.messages = out.messages.slice();
        out.messages[idx] = typeof m.content === 'string'
            ? { ...m, content: '…' + m.content.slice(shrink * 4) }
            : { ...m, content: m.content.map((p, j) => p.type === 'text' && j === m.content.findIndex(q => q.type === 'text')
                ? { ...p, text: '…' + p.text.slice(shrink * 4) } : p) };
    }
    return out;
}

// POST /chat/completions — one place for the connection boilerplate
// (url normalize, bearer key, custom headers, profile extra_body params
// like OpenRouter's reasoning/exclude_reasoning — caller fields win).
export const llmFetch = (conn, reqBody, opts = {}) => fetch(`${conn.apiUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json',
        ...(conn.key ? { Authorization: `Bearer ${conn.key}` } : {}),
        ...(() => { try { return JSON.parse(conn.headers || '{}'); } catch { return {}; } })(),
    },
    body: JSON.stringify(applyCeilings(conn, { ...extraBody(conn), ...reqBody })),
    ...opts,
});

/* One logged LLM call with a rescue retry — replaces the
   fetch→json→text→logPrompt boilerplate each pipeline caller had. Returns
   {ok, http, text, finish, usage}; a warn row is logged for every attempt
   including transport/HTTP failures (silent no-ops were issue #181).
   An empty response or finish_reason='length' usually means the model
   burned the budget on hidden reasoning or got cut off mid-output — the
   call gets one retry with a "be brief" nudge appended; a length truncation
   retries at double the max_tokens, since the ceiling was the cause.
   opts.check(text) returns a warn tag (e.g. 'parse') for callers whose
   downstream parse is strict; a check failure also triggers the retry. */
export async function llmCall(conn, reqBody, { roomId, cardId = null, kind, check = null, retryNote = 'Try again, briefly — output only the answer itself.' } = {}) {
    const attempt = async body => {
        const resp = await llmFetch(conn, body).catch(() => null);
        if (!resp) return { ok: false, http: 0, text: '', finish: '', usage: null };
        const data = resp.ok ? await resp.json().catch(() => null) : null;
        const c = data?.choices?.[0];
        return { ok: resp.ok, http: resp.status, text: c?.message?.content?.trim() || '', finish: c?.finish_reason || '', usage: data?.usage || null };
    };
    const warnOf = r => !r.ok ? `http ${r.http || 'net'}` : !r.text ? 'empty' : r.finish === 'length' ? 'truncated' : (check?.(r.text) ?? null);
    const wire = applyCeilings(conn, reqBody); // logged rows show what actually went out
    const r = await attempt(reqBody);
    logPrompt(roomId, cardId, kind, wire, r.text, r.usage, warnOf(r));
    if (r.ok && warnOf(r)) {
        // A length-truncated call re-tries at double the budget — that raise
        // still can't pass the connection ceiling, but the be-brief note can
        // rescue a call whose own smaller budget was the binding one.
        const body2 = { ...reqBody, messages: [...reqBody.messages, { role: 'user', content: retryNote }],
            ...(r.finish === 'length' && reqBody.max_tokens > 0 ? { max_tokens: reqBody.max_tokens * 2 } : {}) };
        const r2 = await attempt(body2);
        const w2 = warnOf(r2);
        logPrompt(roomId, cardId, kind, applyCeilings(conn, body2), r2.text, r2.usage, w2);
        if (r2.ok && r2.text && (!r.text || !w2)) return r2;
    }
    return r;
}
