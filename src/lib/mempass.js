// Memory-pass plumbing shared by every background pass: the room-facing
// activity note (a `memory →` sys line, leveled per pass by the profile's
// mem_act_* columns) and the extraction-connection resolver.

import { db, profileConn } from '../db.js';
import { sysSay } from './sse.js';
import { memGenBudget } from './memprompts.js';

// Per-pass verbosity ladders for the activity lines (#439). Each pass
// climbs off → … → detail; 'off' mutes that pass entirely (failures too).
// (There is no emit-side master — per-pass 'off' is the mute, and the
// per-device sys toggles cover "don't show me".)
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

// Memory-activity notices also land as sys=1 lines in the room — mechanical
// meta (excluded from extraction), same shape as tool echoes. The posted
// line's leading word is its mem_* stype (the per-device sys toggles) —
// the same prefixes the old MSG_SQL CASE matched: extraction →
// mem_extract, scene state → mem_state, state audit → mem_audit, sweep →
// mem_sweep, arc → mem_arc; anything else stays plain 'mem'.
//
// texts — a plain string posts at any non-off level (failure lines); an
// object maps level name → line text and only the configured level posts
// (a level with no entry stays silent).
const MEM_STYPE = [['extraction', 'mem_extract'], ['scene state', 'mem_state'],
    ['state audit', 'mem_audit'], ['sweep', 'mem_sweep'], ['arc', 'mem_arc']];
export const memStype = line => MEM_STYPE.find(([p]) => line.startsWith(p))?.[1] || 'mem';

export const memNote = (roomId, mem, pass, texts) => {
    const lvl = memActLevel(mem, pass);
    if (lvl === 'off') return;
    const line = typeof texts === 'string' ? texts : texts[lvl];
    if (!line) return;
    console.log(`[mem] activity: ${line} (room ${roomId})`);
    sysSay(roomId, `memory → ${line}`, null, memStype(line));
};


// A profile row becomes a callable conn only when the room's owner owns
// it — borrowed profiles are ignored, never used. Shared by every pass:
// extraction, sweep, state audit, arc consolidation all gate this way.
export const ownerConn = profileConn;

// Extraction passes use only the profile the room owner configured — no
// fallback. Unset, missing, or owned by someone else: unusable.
export function extractionConn(room, mem) {
    return ownerConn(mem.extraction_api_profiles_id_fk, room.owner_users_id_fk);
}

// The sweep-cadence gate: the dedupe sweep and state audit run every
// mem_sweep_every-th extraction. `force` (a correcting state pass) skips it.
export const sweepGate = (mem, room, force = false) => {
    const every = Math.max(1, mem.mem_sweep_every || 5);
    return force || (room.mem_extract_count || 0) % every === 0;
};
// Sweep passes ride the profile's sweep API profile when set (owner-owned),
// else the caller's extraction conn.
export const sweepConn = (mem, room, fallbackConn) =>
    (mem.sweep_api_profiles_id_fk && ownerConn(mem.sweep_api_profiles_id_fk, room.owner_users_id_fk)) || fallbackConn;

// Every pass's chat call shares this envelope — the model falls back to
// 'local' and the token budget is the profile's generation dial.
export const chatReq = (conn, mem, messages, temperature) =>
    ({ model: conn.model || 'local', messages, temperature, max_tokens: memGenBudget(mem) });

// "Name: text [image: …]" — how every pass renders the chat window it read.
export const excerptText = rows =>
    rows.map(m => `${m.name}: ${m.text}${m.image_desc ? ' [image: ' + m.image_desc + ']' : ''}`).join('\n');

// Pull "(triggers: a, b)" — or a bare trailing "(a, b)" — off a memory
// line; returns the cleaned fact text plus the comma-list for the triggers
// table. Extraction and the sweep parse model output identically.
export const stripTriggers = fact => {
    const tr = fact.match(/\(\s*triggers?\s*:\s*([^)]*)\)/i) || fact.match(/\(([^)]*)\)\s*$/);
    if (!tr) return { fact, triggers: '' };
    const triggers = tr[1].split(',').map(s => s.trim().replace(/^triggers?\s*:/i, '').toLowerCase()).filter(Boolean).join(',');
    return { fact: (fact.slice(0, tr.index) + fact.slice(tr.index + tr[0].length)).trim(), triggers };
};

// The prepared-statement trio every pass writes memories through: ins is
// per-pass (typed bullets / state rows / run-tracked extraction), trigger
// words and the room link are always the same statements.
export const memStore = insSql => {
    const insTrig = db.prepare('INSERT OR IGNORE INTO memory_triggers (memories_id_fk,word) VALUES (?,?)');
    return {
        ins: db.prepare(insSql),
        insTrig,
        linkRoom: db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)'),
        trigs: (mid, triggers) => { for (const w of triggers.split(',')) { const word = w.trim(); if (word) insTrig.run(mid, word); } },
    };
};
