// ---- SSE fan-out per room ----
import { db, MSG_SQL } from '../db.js';

export const streams = new Map(); // rooms_id_fk -> Set<res> (res.mpUserId = owner's users_id_pk)
// Re-read a stored message through the canonical MSG_SQL view — it derives
// kind/stype, so a raw messages row is never the object clients receive.
export const msgById = id => db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(id);
// Insert → MSG_SQL re-fetch → fan-out, the tail of every message post.
export const pushMsg = (roomId, id, type = 'message') => push(roomId, { type, message: msgById(id) });
export const push = (roomId, evt) => {
    // A message carrying for_users_id_fk is user-targeted (catch-up
    // recaps) — only that user's streams get it, everyone else's skip.
    const only = evt?.message?.for_users_id_fk;
    for (const res of streams.get(Number(roomId)) || [])
        if (!only || res.mpUserId === only)
            try { res.write(`data:${JSON.stringify(evt)}\n\n`); } catch { }
};
