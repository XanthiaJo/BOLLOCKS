// Memory-pass plumbing shared by every background pass: the room-facing
// activity note (a `memory →` sys line, leveled per pass by the profile's
// mem_act_* columns) and the extraction-connection resolver.

import { db, MSG_SQL } from '../db.js';
import { push } from './sse.js';

// Per-pass verbosity ladders for the activity lines (#439). Each pass
// climbs off → … → detail; 'off' mutes that pass entirely (failures too).
// Level names are validated here and on save — a stored value the pass
// doesn't offer falls back to its default.
export const MEM_ACT_LEVELS = {
    extract: ['off', 'summary', 'detail'],
    state:   ['off', 'summary', 'diffs', 'detail'],
    sweep:   ['off', 'summary', 'detail'],
    audit:   ['off', 'summary', 'detail'],
    arc:     ['off', 'detail'],
};
export const MEM_ACT_DEFAULT = { extract: 'summary', state: 'summary', sweep: 'summary', audit: 'summary', arc: 'off' };
export const memActLevel = (mem, pass) =>
    MEM_ACT_LEVELS[pass]?.includes(mem?.[`mem_act_${pass}`]) ? mem[`mem_act_${pass}`] : MEM_ACT_DEFAULT[pass];

// mem_activity notices also land as sys=1 lines in the room — mechanical
// meta (excluded from extraction), same shape as tool echoes. The leading
// word of the posted line is the stype classifier for the per-device
// sys-line toggles — MSG_SQL maps extraction → mem_extract, scene
// state/state audit → mem_state, sweep → mem_sweep, arc → mem_arc; a line
// starting with anything else classes plain 'mem'.
//
// texts — a plain string posts at any non-off level (failure lines); an
// object maps level name → line text and only the configured level posts
// (a level with no entry stays silent).
export const memNote = (roomId, mem, pass, texts) => {
    if (!mem?.mem_activity) return;
    const lvl = memActLevel(mem, pass);
    if (lvl === 'off') return;
    const line = typeof texts === 'string' ? texts : texts[lvl];
    if (!line) return;
    console.log(`[mem] activity: ${line} (room ${roomId})`);
    const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
        .run(roomId, `memory → ${line}`);
    push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid) });
};


// A profile row becomes a callable conn only when the room's owner owns
// it — borrowed profiles are ignored, never used. Shared by every pass:
// extraction, sweep, state audit, arc consolidation all gate this way.
export function ownerConn(profileId, ownerId) {
    const p = profileId && db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(profileId);
    return (p?.api_url && p.users_id_fk === ownerId) ? { ...p, apiUrl: p.api_url } : null;
}

// Extraction passes use only the profile the room owner configured — no
// fallback. Unset, missing, or owned by someone else: unusable.
export function extractionConn(room, mem) {
    return ownerConn(mem.extraction_api_profiles_id_fk, room.owner_users_id_fk);
}
