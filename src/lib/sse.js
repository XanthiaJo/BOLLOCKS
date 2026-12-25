// ---- SSE fan-out per room ----
export const streams = new Map(); // rooms_id_fk -> Set<res> (res.mpUserId = owner's users_id_pk)
export const push = (roomId, evt) => {
    // A message carrying for_users_id_fk is user-targeted (catch-up
    // recaps) — only that user's streams get it, everyone else's skip.
    const only = evt?.message?.for_users_id_fk;
    for (const res of streams.get(Number(roomId)) || [])
        if (!only || res.mpUserId === only)
            try { res.write(`data:${JSON.stringify(evt)}\n\n`); } catch { }
};
