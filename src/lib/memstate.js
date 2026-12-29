// The scene-state pass: "what is true right now" as a keyed set —
// locations, held objects, ongoing conditions. maybeUpdateState runs
// inside the extraction cadence; refreshStaleState is the pre-reply
// recovery pass for stale snapshots (generate.js calls it before a reply
// reads state older than STATE_STALE_MS).

import { db, MSG_SQL } from '../db.js';
import { llmCall } from './llm.js';
import { arcNames } from './arcmatch.js';
import { MEM_STATE_PROMPT, MEM_STATE_LAPSE, memProfileFor, memGenBudget, memPrompt } from './memprompts.js';
import { memNote, extractionConn } from './mempass.js';
import { maybeStateAudit } from './memsweep.js';

// Scene-state subjects that can never stay true — a snapshot of "now" is
// stale the moment it's written. The MEM_STATE_PROMPT ban is advisory;
// this is the mechanical backstop.
const STATE_CLOCK_KEYS = new Set(['time', 'the time', 'current time', 'local time', 'time of day', 'clock', 'date', 'the date', 'today', 'day', 'the day']);
// Container-keyed occupancy rows — "beanbag: has Karima on it", "duvet:
// covering Ellie, Buddy" — are the occupant's location keyed backwards;
// the fact belongs under the occupant's own key. The prompt bans them;
// this regex pair is the mechanical backstop (member named in the value +
// containment phrasing, while the key isn't a member). A container's own
// state ("fire: burned low", "beanbag: moved to the corner") passes — no
// member is named.
const STATE_OCCUPANT_RE = /\b(?:has|holds?|holding|seats?|seating|contains?|supports?|carries|carrying|cradles?|occupied|hosts?|hosting|bears?|bearing|covers?|covering|covered|drapes?|draped|draping|wraps?|wrapped|wrapping|swaddles?|encloses?|enclosing|shelters?|sheltering|over)\b|\b(?:on|in|inside|atop|upon|under|within|on top of)\s+(?:it|this|them)\b/i;
// Inversion prepositions for occupant rows: cover-verbs put the member
// UNDER the key, seat/carry-verbs ON it, hold/contain-verbs IN it.
const STATE_COVER_RE = /\b(?:covers?|covering|covered|drapes?|draped|draping|wraps?|wrapped|wrapping|swaddles?|encloses?|enclosing|shelters?|sheltering|over)\b/i;
const STATE_ON_RE = /\b(?:seats?|seating|supports?|carries|carrying|cradles?|bears?|bearing)\b/i;

// Scene-state snapshot — answers "what is true right now" (locations, held
// objects, ongoing conditions) as a keyed JSON set: one entry per subject.
// The script owns the diff — a subject's new value supersedes its old row in
// place, subjects absent from the set are retracted, unchanged entries keep
// their rows. Contradictory states can't stack: a subject has exactly one
// current value. Runs on the extraction connection every mem_state_every
// extraction runs; state rows are room-shared, carry no triggers (always
// relevant → always injected), and skip arc folding.
// Pre-generation scene refresh — the ONE pass allowed inside a reply.
// When a room goes quiet for hours and chat resumes, the scene snapshot
// predates the new epoch and the extraction cadence hasn't caught up
// yet; the first replies would read last night's scene. If the live
// snapshot is older than STATE_STALE_MS and newer messages exist, run
// the pass now (bypassing mem_state_every). Rate-limited to one attempt
// per window per room so a failing pass can't retry every generation.
const STATE_STALE_MS = 30 * 60e3;
// Silence shorter than this isn't a "time skip" — nobody needs to have moved.
const STATE_LAPSE_MS = 45 * 60e3;
const fmtDur = ms => {
    const h = Math.round(ms / 36e5);
    return h < 24 ? `${h} hour${h === 1 ? '' : 's'}` : `${Math.round(h / 24)} day${h < 36 ? '' : 's'}`;
};
const stateRefreshTried = new Map();
export async function refreshStaleState(roomId, viewed = false) {
    const room = db.prepare('SELECT * FROM rooms WHERE rooms_id_pk=?').get(roomId);
    const mem = room && memProfileFor(room);
    if (!mem?.mem_state) return;
    const lastMsg = db.prepare('SELECT send_date FROM messages WHERE rooms_id_fk=? ORDER BY messages_id_pk DESC LIMIT 1').get(roomId);
    const lastAt = db.prepare(`SELECT MAX(m.created) c FROM memories m
        JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.type='state' AND m.superseded_by_memories_id_fk IS NULL`).get(roomId)?.c;
    if (!lastMsg?.send_date) return;
    const stAt = lastAt ? Date.parse(lastAt.replace(' ', 'T') + 'Z') : 0;
    const msgAt = Date.parse(lastMsg.send_date.replace(' ', 'T') + 'Z');
    const resumed = msgAt > stAt;
    // A room view with no new chat only earns a drift pass once the
    // silence is itself old enough that nobody plausibly stayed frozen.
    if (!resumed && !(viewed && Date.now() - msgAt >= STATE_LAPSE_MS)) return;
    if (Date.now() - stAt < STATE_STALE_MS) return;
    if (Date.now() - (stateRefreshTried.get(roomId) || 0) < STATE_STALE_MS) return;
    stateRefreshTried.set(roomId, Date.now());
    // Silence length: the gap between the two newest messages when chat
    // resumed, else the quiet stretch up to this view (fall back to
    // snapshot age if older messages were pruned). Passed to the state
    // pass so the scene can drift plausibly over quiet hours.
    const prev = db.prepare('SELECT send_date FROM messages WHERE rooms_id_fk=? ORDER BY messages_id_pk DESC LIMIT 1 OFFSET 1').get(roomId);
    const prevAt = prev ? Date.parse(prev.send_date.replace(' ', 'T') + 'Z') : stAt;
    const conn = extractionConn(room, mem);
    if (conn) await maybeUpdateState(roomId, mem, conn, true, resumed ? msgAt - prevAt : Date.now() - msgAt);
}

export async function maybeUpdateState(roomId, mem, conn, force = false, lapseMs = 0) {
    const room = db.prepare('SELECT mem_extract_count FROM rooms WHERE rooms_id_pk=?').get(roomId);
    const every = Math.max(1, mem.mem_state_every || 1);
    if (!force && (room.mem_extract_count || 0) % every !== 0) return;
    // State describes NOW — take the tail of the conversation, not the
    // extraction watermark window.
    const excerpt = db.prepare(MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.sys!=1 ORDER BY m.messages_id_pk DESC LIMIT 30')
        .all(roomId).reverse();
    if (!excerpt.length) return;
    // The live set, keyed by subject — shown to the model so unchanged
    // subjects keep their exact keys (a renamed key diffs as retract+insert).
    const rows = db.prepare(`SELECT m.memories_id_pk AS id, m.state_key, m.content FROM memories m
        JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.type='state' AND m.origin='smart'
        AND m.superseded_by_memories_id_fk IS NULL ORDER BY m.memories_id_pk`).all(roomId);
    const prev = rows.length ? 'Current set:\n' + rows.map(r => '- ' + r.content).join('\n') + '\n\n' : '';
    // Long silence → the snapshot froze mid-scene; let the pass drift
    // positions to where they'd plausibly settle over the gap.
    const lapse = lapseMs >= STATE_LAPSE_MS ? MEM_STATE_LAPSE(fmtDur(lapseMs)) : '';
    const reqBody = {
        model: conn.model || 'local',
        messages: [
            { role: 'system', content: memPrompt(mem, 'mem_state_prompt', MEM_STATE_PROMPT) },
            { role: 'user', content: prev + lapse + 'Recent chat:\n' + excerpt.map(m => `${m.name}: ${m.text}${m.image_desc ? ' [image: ' + m.image_desc + ']' : ''}`).join('\n') },
        ],
        temperature: 0.2, max_tokens: memGenBudget(mem),
    };
    try {
        const r = await llmCall(conn, reqBody, {
            roomId, kind: 'state',
            // Unparseable JSON is a failed pass — warn + retry like truncation.
            check: t => { const m = t.match(/\{[\s\S]*\}/); if (!m) return 'parse'; try { JSON.parse(m[0]); } catch { return 'parse'; } return null; },
        });
        const text = r.text;
        if (!text) return;
        // The set string: one JSON object, subject → current state. Grab the
        // first {...} span — models wrap output in prose/fences. Non-string
        // values are coerced except objects (a nested state is a misfire).
        let set = null;
        const j = text.match(/\{[\s\S]*\}/);
        if (j) {
            try {
                const o = JSON.parse(j[0]);
                if (o && typeof o === 'object' && !Array.isArray(o)) {
                    set = new Map();
                    // Room-member name parts — the occupant handling below
                    // needs them to spot "somebody is on/in this key" rows.
                    const memberBits = [...arcNames(roomId)].filter(w => w.length > 3);
                    const memberRe = memberBits.length
                        ? new RegExp('\\b(?:' + memberBits.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b', 'i')
                        : null;
                    // Canonical member names for inverted occupant rows —
                    // "duvet — covering Ellie, Buddy" becomes per-member
                    // "Ellie — under the duvet" rows, so a member leaving
                    // diffs on THEIR key and no container can carry a stale
                    // occupant list. The model's own row for a member wins.
                    const roster = memberRe ? db.prepare('SELECT c.name AS n FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk WHERE rm.rooms_id_fk=?')
                        .all(roomId).map(r => ({ n: r.n, bits: r.n.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 3).map(w => new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i')) })) : [];
                    const ownKeys = new Set(Object.keys(o).map(k => k.trim().toLowerCase()));
                    // Clock-time subjects are dropped outright — the prompt
                    // already bans them but models add them anyway, and a
                    // frozen snapshot of "now" is a lie by the next tick.
                    for (const [k, v] of Object.entries(o)) {
                        const key = k.trim(), val = String(v ?? '').trim();
                        if (!key || !val || (typeof v === 'object' && v !== null)
                            || STATE_CLOCK_KEYS.has(key.toLowerCase())) continue;
                        const occupantKeyed = memberRe && !memberRe.test(key)
                            && memberRe.test(val) && STATE_OCCUPANT_RE.test(val);
                        if (!occupantKeyed) { set.set(key, val); continue; }
                        const where = STATE_COVER_RE.test(val) ? 'under the ' : STATE_ON_RE.test(val) ? 'on the ' : 'in the ';
                        const obj = key.replace(/^the\s+/i, '');
                        for (const m of roster)
                            if (m.bits.some(re => re.test(val)) && !ownKeys.has(m.n.toLowerCase()))
                                set.set(m.n, where + obj);
                    }
                }
            } catch { /* unparseable — keep the last good snapshot */ }
        }
        if (!set?.size) return;
        const cap = Math.max(0, mem.mem_max_state ?? 30);
        const entries = cap > 0 ? [...set.entries()].slice(0, cap) : [];
        const diff = { add: [], chg: [], drop: [] };
        db.exec('BEGIN');
        try {
            // History is kept: a changed value gets a fresh row and the old
            // one points at it via superseded_by; a dropped key is tombstoned
            // (superseded_by = self — retracted, no successor). "Current" is
            // always exactly the live row per subject — no latest-version
            // ambiguity for injection or UI.
            const byKey = new Map(rows.map(r => [r.state_key?.toLowerCase(), r]));
            const seen = new Set();
            // Fuzzy key fallback — small models sometimes rename a subject
            // between passes ("Buddy's ear" → "Buddy"), which otherwise diffs
            // as retract+insert and churns the audit chain. Map an unmatched
            // new key onto an old row when one name contains the other
            // word-wise AND exactly one unclaimed row qualifies — ambiguity
            // means a genuinely new subject, so it gets its own row.
            const norm = k => (k || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
            const fuzzy = nk => {
                const pad = ` ${nk} `;
                const cands = rows.filter(r => r.state_key && !seen.has(r.id)).filter(r => {
                    const rk = ` ${norm(r.state_key)} `;
                    return rk !== pad && (rk.includes(pad) || pad.includes(rk));
                });
                return cands.length === 1 ? cands[0] : undefined;
            };
            const ins = db.prepare("INSERT INTO memories (content,type,origin,state_key,owner_users_id_fk) VALUES (?, 'state', 'smart', ?, ?)");
            const roomOwner = db.prepare('SELECT owner_users_id_fk AS o FROM rooms WHERE rooms_id_pk=?').get(roomId)?.o ?? null;
            const linkRoom = db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)');
            const sup = db.prepare("UPDATE memories SET superseded_by_memories_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?");
            // diff feeds the 'diffs' activity level: +added ~changed -dropped.
            for (const [subject, val] of entries) {
                const content = `${subject} — ${val}`;
                const ex = byKey.get(subject.toLowerCase()) ?? fuzzy(norm(subject));
                if (!ex) { diff.add.push(`${subject}: ${val}`); linkRoom.run(roomId, ins.run(content, subject, roomOwner).lastInsertRowid); continue; }
                seen.add(ex.id);
                if (ex.content === content) continue;
                diff.chg.push(`${subject}: ${val}`);
                const nid = ins.run(content, subject, roomOwner).lastInsertRowid;
                linkRoom.run(roomId, nid);
                sup.run(nid, ex.id);
            }
            const tomb = db.prepare("UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk, updated=datetime('now') WHERE memories_id_pk=?");
            for (const r of rows) if (!seen.has(r.id)) { tomb.run(r.id); diff.drop.push(r.state_key); }
            db.exec('COMMIT');
            const dtxt = [...diff.add.map(d => `+${d}`), ...diff.chg.map(d => `~${d}`), ...diff.drop.map(d => `-${d}`)].join('; ');
            memNote(roomId, mem, 'state', {
                summary: `scene state refreshed (${entries.length} entries)`,
                diffs: `scene state: ${dtxt || 'no changes'}`,
                detail: `scene state: ${entries.map(([k, v]) => `${k}: ${v}`).join('; ')}`,
            });
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        // A pass that rewrote or retracted rows just contradicted its own
        // history — re-verify the whole set against the wider chat window
        // now rather than at the next sweep tick: an invented row dies in
        // the pass that wrote it. Adds alone don't trigger — a new subject
        // extends the set without contradicting it.
        if ((diff.chg.length || diff.drop.length) && mem.mem_sweep)
            await maybeStateAudit(roomId, mem, conn, true);
    } catch (e) {
        memNote(roomId, mem, 'state', `scene state failed (${e.message})`);
    }
}
