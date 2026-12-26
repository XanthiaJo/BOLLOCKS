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
    body: JSON.stringify({ ...extraBody(conn), ...reqBody }),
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
    const r = await attempt(reqBody);
    logPrompt(roomId, cardId, kind, reqBody, r.text, r.usage, warnOf(r));
    if (r.ok && warnOf(r)) {
        // A length-truncated call re-tries at double the budget — same-cap
        // retries are doomed when the ceiling, not rambling, was the cause.
        const body2 = { ...reqBody, messages: [...reqBody.messages, { role: 'user', content: retryNote }],
            ...(r.finish === 'length' && reqBody.max_tokens ? { max_tokens: reqBody.max_tokens * 2 } : {}) };
        const r2 = await attempt(body2);
        const w2 = warnOf(r2);
        logPrompt(roomId, cardId, kind, body2, r2.text, r2.usage, w2);
        if (r2.ok && r2.text && (!r.text || !w2)) return r2;
    }
    return r;
}
