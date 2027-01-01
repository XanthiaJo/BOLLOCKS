// ---- SSE fan-out per room ----
import { db, MSG_SQL } from '../db.js';

export const streams = new Map(); // rooms_id_fk -> Set<res> (res.mpUserId = owner's users_id_pk)
// Re-read a stored message through the canonical MSG_SQL view — it derives
// kind/stype, so a raw messages row is never the object clients receive.
export const msgById = id => db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(id);
// Insert → MSG_SQL re-fetch → fan-out, the tail of every message post.
export const pushMsg = (roomId, id, type = 'message') => push(roomId, { type, message: msgById(id) });
// Typing indicator for an AI card — on/off. (The ai flag is what stops a
// lingering indicator when the tab reloads mid-generation.)
export const aiTyping = (roomId, name, off) => push(roomId, { type: 'typing', name, ai: 1, ...(off ? { off: 1 } : {}) });
// A system line: card-less, sys-flagged — tool echoes, thinking lines,
// couldn't-reply notices. `gen.sysIds` marks a pass's own sys rows so
// swipe variants can replay them. `stype` is the stored sys subtype the
// display toggles read — producers declare it, no text re-parse (#491).
export const sysSay = (roomId, text, gen, stype = 'sys') => {
    const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys,stype) VALUES (?,NULL,?,1,?)')
        .run(roomId, text, stype);
    gen?.sysIds?.push(r.lastInsertRowid);
    pushMsg(roomId, r.lastInsertRowid);
    return r.lastInsertRowid;
};
// A card speaks: insert its reply, fan out, hand back the canonical msg.
// The reply's context pin ({m:[memIds], a:[arcIds]}) rides as its
// variant-0 row in message_swipes — the retired mem_ctx column's home.
export const sayAs = (roomId, cardId, text, memCtx) => {
    const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text) VALUES (?,?,?)')
        .run(roomId, cardId, text);
    if (memCtx) {
        const ctx = JSON.parse(memCtx);
        db.prepare(`INSERT INTO message_swipes (messages_id_fk,swipe_idx,text,sys_fold,mem_ids,arc_ids)
            VALUES (?,0,?,'[]',?,?)`).run(r.lastInsertRowid, text,
                JSON.stringify(ctx.m || []), JSON.stringify(ctx.a || []));
    }
    const msg = msgById(r.lastInsertRowid);
    push(roomId, { type: 'message', message: msg });
    return msg;
};
export const push = (roomId, evt) => {
    // A message carrying for_users_id_fk is user-targeted (catch-up
    // recaps) — only that user's streams get it, everyone else's skip.
    const only = evt?.message?.for_users_id_fk;
    for (const res of streams.get(Number(roomId)) || [])
        if (!only || res.mpUserId === only)
            try { res.write(`data:${JSON.stringify(evt)}\n\n`); } catch { }
};
