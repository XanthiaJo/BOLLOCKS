// Memory-pass plumbing shared by every background pass: the room-facing
// activity note (a `memory →` sys line, detail-swapped when
// mem_activity_detail is on) and the extraction-connection resolver.

import { db, MSG_SQL } from '../db.js';
import { push } from './sse.js';

// mem_activity notices also land as sys=1 lines in the room — mechanical
// meta (excluded from extraction), classed 'mem' for the per-device
// sys-line toggles, same shape as tool echoes.
export const memNote = (roomId, text, mem = null, detail = null) => {
    const line = detail && mem?.mem_activity_detail ? detail : text;
    const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
        .run(roomId, `memory → ${line}`);
    push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid) });
};



// Extraction passes use only the profile the room owner configured — no
// fallback. Unset, missing, or owned by someone else: unusable.
export function extractionConn(room, mem) {
    const ext = mem.extraction_api_profiles_id_fk
        ? db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(mem.extraction_api_profiles_id_fk)
        : null;
    return (ext?.api_url && ext.users_id_fk === room.owner_users_id_fk) ? { ...ext, apiUrl: ext.api_url } : null;
}

