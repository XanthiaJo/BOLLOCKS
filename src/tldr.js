// Catch-up recaps: when a subscribed user opens a room, summarize what
// they missed since they last spoke — posted as a system line so the
// whole room sees it. The per-room row in user_tldr carries the
// connection, the length preset, and the watermark that keeps repeat
// visits incremental instead of re-summarizing the same span.
import { db, MSG_SQL } from './db.js';
import { llmCall } from './lib/llm.js';
import { push } from './lib/sse.js';

// len picks the prose shape only — the token budget is the user's own
// per-room setting (user_tldr.max_tokens, 0 = no cap sent).
export const TLDR_PROMPT = (handle, ask) =>
    `You write catch-up recaps for a group roleplay chat. From the lines ${handle} missed, write ${ask} telling them what happened — who did and said what, in order. Preserve time qualifiers — when a line says something happened yesterday or last week, keep that. Address them by name once, plain and compact, no preamble.`;

export const TLDR_LEN = {
    brief: 'one sentence',
    short: 'two or three sentences',
    detailed: 'a compact paragraph',
    bullets: 'at most five bullet points, merging related happenings rather than one per line —',
};

export async function maybeTldr(userId, roomId) {
    const row = db.prepare('SELECT * FROM user_tldr WHERE users_id_fk=? AND rooms_id_fk=?').get(userId, roomId);
    if (!row) return;
    // Owner-owned connections only, like every other pass — unset or
    // foreign means the feature is off, not a fault.
    const prof = row.api_profiles_id_fk
        ? db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(row.api_profiles_id_fk)
        : null;
    if (!prof?.api_url || prof.users_id_fk !== userId) return;
    const u = db.prepare('SELECT handle FROM users WHERE users_id_pk=?').get(userId);
    // "Since they last spoke" = the persona card's last line; the
    // watermark floors at the last recap so a second visit without new
    // messages does nothing.
    const persona = db.prepare('SELECT cards_id_pk FROM cards WHERE owner_users_id_fk=? AND is_persona=1').get(userId);
    const lastSpoke = persona
        ? db.prepare('SELECT MAX(messages_id_pk) m FROM messages WHERE rooms_id_fk=? AND cards_id_fk=?').get(roomId, persona.cards_id_pk).m || 0
        : 0;
    const since = Math.max(lastSpoke, row.last_tldr_messages_id_fk || 0);
    // Prior recaps are excluded — a recap must never recap itself; sys=1
    // mechanical lines (tool echoes, notices) are noise for a summary,
    // but `image →` caption lines carry real content an absentee missed.
    // No row cap — a catch-up must cover the whole missed span, and the
    // watermark only advances past what the model actually saw.
    const span = db.prepare(MSG_SQL + ` WHERE m.rooms_id_fk=? AND m.messages_id_pk>?
        AND (m.sys!=1 OR m.text LIKE 'image →%')
        AND NOT (m.cards_id_fk IS NULL AND m.text LIKE 'Catch-up for%')
        ORDER BY m.messages_id_pk`).all(roomId, since);
    // Below the room's min-lines threshold a missed tail isn't worth a
    // system line — you can just read those.
    if (span.length < (row.min_msgs ?? 6)) return;
    const ask = TLDR_LEN[row.len] || TLDR_LEN.short;
    const reqBody = {
        model: prof.model || 'local',
        messages: [
            { role: 'system', content: TLDR_PROMPT(u.handle, ask) },
            { role: 'user', content: span.map(m => `${m.name}: ${m.text}${m.image_desc ? ' [image: ' + m.image_desc + ']' : ''}`).join('\n') },
        ],
        temperature: 0.3,
        ...(row.max_tokens > 0 ? { max_tokens: row.max_tokens } : {}),
    };
    const r = await llmCall({ ...prof, apiUrl: prof.api_url }, reqBody, { roomId, kind: 'tldr' });
    if (!r.text) return;
    // User-targeted: the recap is only visible to the subscriber —
    // for_users_id_fk hides it from other members' views, streams and
    // unread counts, and from generation history.
    const mid = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys,for_users_id_fk) VALUES (?,NULL,?,1,?)')
        .run(roomId, `Catch-up for ${u.handle} — ${r.text}`, userId).lastInsertRowid;
    db.prepare('UPDATE user_tldr SET last_tldr_messages_id_fk=? WHERE users_id_fk=? AND rooms_id_fk=?').run(span.at(-1).messages_id_pk, userId, roomId);
    push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(mid) });
}
