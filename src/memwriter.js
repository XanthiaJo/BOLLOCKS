// The memory-writer: distills chat into smart memories, scene state, and
// story threads on the room's memory profile. Everything here is a
// background pass — it runs after messages land, never inside a reply,
// except refreshStaleState (gap recovery before a reply reads a stale
// scene).
import { db, MSG_SQL } from './db.js';
import { push } from './lib/sse.js';
import { dedupeNew, dedupeRoom } from './lib/memdedupe.js';
import { llmCall, tok, logPrompt } from './lib/llm.js';
import { arcNames, arcWords, arcTitleSplit, arcVariant, arcBeatShift, arcSentence } from './lib/arcmatch.js';
import {
    MEM_EXTRACT_PROMPT, MEM_ARCS_SUFFIX,
    MEM_SWEEP_PROMPT, MEM_SWEEP_ARCS_SUFFIX, MEM_STATE_PROMPT, MEM_STATE_LAPSE, MEM_STATE_AUDIT_PROMPT,
    MEM_ARC_MEMBERS_PROMPT, MEM_CLOSE_PROMPT, memProfileFor, memPrompt,
} from './lib/memprompts.js';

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

/**
 * Smart memories: ask the model to distill an excerpt into bullet facts,
 * stored as shared room memories. Runs after every N messages per room.
 */
// Skip diagnostics: a configured room that doesn't extract used to fail
// silently — the Debug tab's prompt log now gets one 'mem-skip' row per
// reason-change so "why no extraction" is answerable from the UI. The map
// dedupes (maybeSummarize runs after every AI reply) and clears once a
// pass actually reaches the LLM.
// mem_activity notices also land as sys=1 lines in the room — mechanical
// meta (excluded from extraction), classed 'mem' for the per-device
// sys-line toggles, same shape as tool echoes.
const memNote = (roomId, text, mem = null, detail = null) => {
    const line = detail && mem?.mem_activity_detail ? detail : text;
    const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
        .run(roomId, `memory → ${line}`);
    push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid) });
};

const lastSkip = new Map(); // roomId -> reason category
const skip = (roomId, reason, detail = reason, quiet = false) => {
    // Dedupe on the stable reason — changing diagnostics (message counts,
    // context %) must not spawn a new row per refresh. Routine skips
    // (quiet) forgo the warn badge: below-cadence is the normal state,
    // not something to flag.
    if (lastSkip.get(roomId) === reason) return;
    lastSkip.set(roomId, reason);
    logPrompt(roomId, null, 'mem-skip', { skipped: detail }, `extraction skipped — ${detail}`, null, quiet ? null : reason);
};

export async function maybeSummarize(roomId) {
    const room = db.prepare('SELECT *, rooms_id_pk AS id FROM rooms WHERE rooms_id_pk=?').get(roomId);
    // Smart memories run when the room follows a memory profile — the picker
    // is the on/off switch (mem_profiles.auto_mem is deprecated; the
    // owner-owned extraction profile check below still gates). No profile
    // = feature off, not a fault — stays out of the log.
    if (!room?.mem_profiles_id_fk) return;
    const mem = memProfileFor(room);
    // Read-only profiles: injection still reads stored memories, but the
    // memory-writer never mutates them.
    if (mem.mem_readonly) { skip(roomId, 'memory profile is read-only', undefined, true); return; }
    // Memory extraction uses only the profile the room owner configured —
    // no fallback. Unset, missing, or owned by someone else: skip.
    const conn = extractionConn(room, mem);
    if (!conn) {
        skip(roomId, mem.extraction_api_profiles_id_fk
            ? 'extraction profile missing or not owned by the room owner'
            : 'no extraction profile picked on the memory profile');
        if (mem.mem_activity) console.log(`[mem] activity: extraction skipped for room ${roomId} (no owner-configured extraction profile)`);
        return;
    }
    const lastId = db.prepare('SELECT MAX(messages_id_pk) m FROM messages WHERE rooms_id_fk=?').get(roomId).m || 0;
    const interval = mem.mem_every || 10;
    const threshold = mem.mem_context_threshold || 80;
    const maxCtx = room.max_context || 6400;
    // Messages since last extraction — mechanical system lines (tool echoes,
    // notices; sys=1) are meta, not speech: they neither count toward the
    // interval nor enter the windows below. Rolls/rulings (sys=2) stay —
    // adjudication is scene content.
    const since = db.prepare('SELECT text, image_desc FROM messages WHERE rooms_id_fk=? AND messages_id_pk>? AND sys!=1').all(roomId, room.mem_last_messages_id_fk);
    const sinceTokens = since.reduce((a, m) => a + tok(m.text) + tok(m.image_desc), 0);
    const contextPct = maxCtx > 0 ? (sinceTokens / maxCtx) * 100 : 0;
    const intervalMet = since.length >= interval;
    const thresholdMet = contextPct >= threshold;
    if (!intervalMet && !thresholdMet) {
        skip(roomId, 'waiting for extraction', `waiting for extraction — ${since.length}/${interval} messages, context ${Math.round(contextPct)}%/${threshold}%`, true);
        return;
    }
    lastSkip.delete(roomId);
    const excerpt = db.prepare(
        MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.messages_id_pk>? AND m.sys!=1 ORDER BY m.messages_id_pk LIMIT 30')
        .all(roomId, room.mem_last_messages_id_fk);
    if (!excerpt.length) return;
    if (mem.mem_activity) push(roomId, { type: 'mem', phase: 'start' });
    // Grounding: the cards in the room are the authoritative current state,
    // so extraction can record NEW states instead of re-asserting stale chat.
    const roster = db.prepare(`SELECT c.name, c.description FROM room_members rm
        JOIN cards c ON c.cards_id_pk=rm.cards_id_fk WHERE rm.rooms_id_fk=? AND IFNULL(c.is_persona,0)=0`)
        .all(roomId);
    const sheet = roster.length
        ? 'Character sheets (authoritative current state):\n'
            + roster.map(c => `${c.name}: ${c.description || c.name}`).join('\n') + '\n\n'
        : '';
    // Open thread titles go into the prompt so the writer can advance or
    // close them by name instead of spawning near-duplicate threads.
    const openArcs = db.prepare("SELECT title FROM room_arcs WHERE rooms_id_fk=? AND status='open' ORDER BY updated").all(roomId).map(a => a.title);
    const arcsSuffix = (mem.mem_max_arcs ?? 10) > 0
        ? MEM_ARCS_SUFFIX + (openArcs.length ? ` Currently open threads: ${openArcs.join('; ')}.` : '')
        : '';
    // Supersede-eligible memories — smart, live, shared, non-state, unfolded —
    // listed with reference numbers so the writer can retire one by emitting
    // "- [supersede N] new fact". User memories are never offered: only the
    // system retracts what the system wrote.
    const supersedable = db.prepare(`SELECT m.memories_id_pk AS id, m.type, m.content FROM memories m
        JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.origin='smart' AND m.type!='state' AND m.room_arcs_id_fk IS NULL
          AND m.superseded_by_memories_id_fk IS NULL
        ORDER BY COALESCE(m.last_fired_messages_id_fk, m.memories_id_pk) DESC LIMIT 30`).all(roomId).reverse();
    const supersedeSuffix = supersedable.length
        ? ' If the memory you write restates, updates, or gives a newer version of ANY numbered memory — even in different words — you MUST write it as "- [supersede N] …" where N is its number: the old version is retired and keeping both is never allowed. Paraphrased retellings of an ongoing event supersede its last telling.'
        : '';
    const memList = supersedable.length
        ? 'Current memories (numbered — a [supersede N] tag retires one):\n'
            + supersedable.map((m, i) => `${i + 1}) [${m.type}] ${m.content}`).join('\n') + '\n\n'
        : '';
    const reqBody = {
        model: conn.model || 'local',
        messages: [
            { role: 'system', content: memPrompt(mem, 'mem_extraction_prompt', MEM_EXTRACT_PROMPT + arcsSuffix + supersedeSuffix) },
            { role: 'user', content: sheet + memList + 'Recent chat:\n' + excerpt.map(m => `${m.name}: ${m.text}${m.image_desc ? ' [image: ' + m.image_desc + ']' : ''}`).join('\n') },
        ],
        temperature: 0.3, max_tokens: mem.mem_unlimited ? -1 : (mem.mem_gen_budget || mem.mem_response_length || 2000),
    };
    const r = await llmCall(conn, reqBody, { roomId, kind: 'extract' });
    const text = r.text;
    if (!text) return;
    let added = 0;
    const ins = db.prepare("INSERT INTO memories (content,type,origin,owner_users_id_fk) VALUES (?,?, 'smart',?)");
    const roomOwner = db.prepare('SELECT owner_users_id_fk AS o FROM rooms WHERE rooms_id_pk=?').get(roomId)?.o ?? null;
    const insTrig = db.prepare('INSERT OR IGNORE INTO memory_triggers (memories_id_fk,word) VALUES (?,?)');
    const linkRoom = db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)');
    const findArc = db.prepare("SELECT room_arcs_id_pk AS id FROM room_arcs WHERE rooms_id_fk=? AND status='open' AND LOWER(title)=LOWER(?)");
    const findArcFuzzy = t => findArc.get(roomId, t) || arcVariant(roomId, t);
    const insArc = db.prepare("INSERT INTO room_arcs (rooms_id_fk,title,summary,opened_messages_id_fk,origin) VALUES (?,?,?,?,'smart')");
    // A closed thread revived by an [arc] beat re-anchors its span at the
    // current message — same rule as the reopen route, so a second close
    // consolidates only the continuation.
    const upArc = db.prepare(`UPDATE room_arcs SET summary=?, beats=COALESCE(?,beats), status='open', updated=datetime('now'),
        opened_messages_id_fk=CASE WHEN status<>'open' THEN ? ELSE opened_messages_id_fk END,
        closed_messages_id_fk=CASE WHEN status<>'open' THEN NULL ELSE closed_messages_id_fk END
        WHERE room_arcs_id_pk=?`);
    // [arc-close] keeps the "— how it settles" text the model wrote —
    // without it a failed/empty close pass leaves the last advance's
    // note as the chapter summary forever.
    const closeArc = db.prepare(`UPDATE room_arcs SET status='resolved', closed_messages_id_fk=?,
        summary=COALESCE(NULLIF(?,''),summary), beats=COALESCE(?,beats), updated=datetime('now') WHERE room_arcs_id_pk=?`);
    const closedArcs = [];
    // A memory bullet that narrates a thread beat files under that thread
    // immediately — the model just made the association with the full
    // excerpt in front of it, which beats re-guessing from a numbered
    // list at close. The bullet lands first in model output, so the FIRST
    // arc line after it claims it; later arc lines in the same output are
    // other threads and don't. If NO arc line follows, the bullet falls
    // back to the last arc line seen before it — covers models that read
    // the prompt literally and lead with the arc line.
    let addedId = null, memLinked = false, preArcId = null;
    // What the pass actually did — logged as a 'mem' prompt-log row at the
    // end, since an 'extract' row alone (raw model text) doesn't say what
    // was stored, linked, or refused.
    const ops = [];
    for (const line of text.split('\n')) {
        let fact = line.replace(/^\s*[-*•]\s*/, '').trim();
        // Leading [tag]s: memory-type tags set the stored type, [arc*] tags
        // drive room_arcs, anything else ([Name]/[shared] scope tags) is
        // stripped. The old single-strip order silently flattened every
        // [event]/[preference]/[relationship] line to 'fact'.
        let type = 'fact', arc = null, supersedes = null;
        for (let i = 0; i < 4; i++) {
            const t = fact.match(/^\[([^\]]+)\]\s*/);
            if (!t) break;
            const w = t[1].trim().toLowerCase();
            if (['fact', 'event', 'relationship', 'preference'].includes(w)) type = w;
            else if (['arc', 'arc-open', 'arc-close'].includes(w)) arc = w;
            else if (/^supersedes?\s*[:#]?\s*\d+$/.test(w)) supersedes = parseInt(w.match(/\d+/)[0], 10);
            fact = fact.slice(t[0].length).trimStart();
        }
        if (arc) {
            const { title, summary } = arcTitleSplit(fact);
            if (!title || (mem.mem_max_arcs ?? 10) <= 0) continue;
            const ex = findArcFuzzy(title);
            let arcId = null;
            if (arc === 'arc-close') { if (ex) { closeArc.run(lastId, summary, arcBeatShift(ex.id, summary), ex.id); closedArcs.push(ex.id); arcId = ex.id; ops.push(`closed arc ${ex.id} "${title}"`); } }
            else if (ex) { if (summary) upArc.run(summary, arcBeatShift(ex.id, summary), lastId, ex.id); arcId = ex.id; ops.push(`advanced arc ${ex.id} "${title}"`); }
            else { arcId = insArc.run(roomId, title, summary, lastId).lastInsertRowid; ops.push(`opened arc ${arcId} "${title}"`); }
            if (arcId && addedId && !memLinked) {
                db.prepare("UPDATE memories SET room_arcs_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?").run(arcId, addedId);
                memLinked = true;
                ops.push(`memory ${addedId} filed under arc ${arcId}`);
            }
            if (arcId && !memLinked) preArcId = arcId;
            continue;
        }
        let triggers = '';
        // "(triggers: a, b)" anywhere in the line; else a bare trailing "(a, b)".
        const tr = fact.match(/\(\s*triggers?\s*:\s*([^)]*)\)/i) || fact.match(/\(([^)]*)\)\s*$/);
        if (tr) {
            triggers = tr[1].split(',').map(s => s.trim().replace(/^triggers?\s*:/i, '').toLowerCase()).filter(Boolean).join(',');
            fact = (fact.slice(0, tr.index) + fact.slice(tr.index + tr[0].length)).trim();
        }
        if (fact.length > 10 && !added) {
            if (!triggers) {
                // No trigger keys = canon (injected on every prompt) —
                // smart memories are never canon, so the line is refused.
                console.warn(`[mem] extraction dropped a keyless memory in room ${roomId}`);
                ops.push(`dropped a keyless memory "${fact.slice(0, 60)}"`);
                continue;
            }
            const mid = ins.run(fact, type, roomOwner).lastInsertRowid;
            for (const w of triggers.split(',')) { const word = w.trim(); if (word) insTrig.run(mid, word); }
            linkRoom.run(roomId, mid); added++; addedId = mid;
            ops.push(`stored memory ${mid} "${fact.slice(0, 60)}${fact.length > 60 ? '…' : ''}" [${type}]`);
            // [supersede N]: the new memory retires list entry N — marked, not
            // deleted, so the audit trail survives (FK SET NULL revives the
            // original if the replacement is ever deleted).
            const target = supersedes && supersedable[supersedes - 1];
            if (target) {
                db.prepare("UPDATE memories SET superseded_by_memories_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?")
                    .run(mid, target.id);
                ops.push(`memory ${mid} supersedes ${target.id}`);
            }
            // Untagged retellings of a still-live event chain the same way —
            // the writer saw the duplicates and didn't tag, so the script
            // decides by trigger overlap instead.
            const dups = dedupeNew(roomId, mid);
            if (dups.length) ops.push(`memory ${mid} auto-supersedes ${dups.join(', ')}`);
            // One memory per extraction run — but keep scanning the rest of
            // the output for [arc*] lines.
        }
    }
    // Backward fallback: the bullet narrated a beat but no arc line
    // followed it — file it under the last arc line seen before it.
    if (addedId && !memLinked && preArcId) {
        db.prepare("UPDATE memories SET room_arcs_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?").run(preArcId, addedId);
        ops.push(`memory ${addedId} filed under arc ${preArcId}`);
    }
    // Only advance the watermark once extraction actually ran — a failed
    // call retries on the next message instead of silently skipping.
    db.prepare('UPDATE rooms SET mem_last_messages_id_fk=?, mem_extract_count=mem_extract_count+1 WHERE rooms_id_pk=?').run(lastId, roomId);
    // Scene-state snapshot rides the extraction connection and cadence —
    // every mem_state_every extraction runs it rewrites "what is true now".
    if (mem.mem_state) await maybeUpdateState(roomId, mem, conn);
    if (mem.mem_activity && !mem.mem_activity_detail) {
        console.log(`[mem] activity: extraction ran for room ${roomId} (${intervalMet ? 'interval' : 'context threshold'})`);
        memNote(roomId, `extraction ran (${intervalMet ? 'interval' : 'context threshold'})${added ? ` — ${added} new` : ''}`);
    }
    // Optional LLM sweep on its own cadence — merges paraphrased duplicates
    // before the cap machinery below has to judge what's still over.
    if (mem.mem_sweep) await maybeLlmSweep(roomId, mem, conn);
    // State audit rides the sweep cadence (#303) — re-verify live state
    // rows against the chat; the pass anchors on its own previous set and
    // can carry a wrong row forward indefinitely.
    if (mem.mem_sweep && mem.mem_state) await maybeStateAudit(roomId, mem, conn);
    // Consolidation before eviction: under cap pressure, sweep for
    // retellings first — a merged pair frees a live slot without retiring
    // anything, so pileups collapse instead of evicting real memories.
    const totalCap = mem.mem_max || 0;
    const counts = db.prepare(`SELECT m.type AS t, COUNT(*) AS c FROM memories m
        JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.origin='smart' AND m.superseded_by_memories_id_fk IS NULL
          AND m.room_arcs_id_fk IS NULL GROUP BY m.type`).all(roomId);
    if ((totalCap > 0 && counts.filter(x => x.t !== 'state').reduce((a, x) => a + x.c, 0) > totalCap)
        || counts.some(({ t, c }) => (mem['mem_max_' + t] || 0) > 0 && c > mem['mem_max_' + t])) {
        const merged = dedupeRoom(roomId);
        if (merged.length) ops.push(`dedupe chained ${merged.length} retelling${merged.length === 1 ? '' : 's'}`);
    }
    // Cap stored smart memories per type — oldest entries of each type
    // retire (tombstone — self-supersede, never deleted). Superseded and
    // folded-arc rows don't occupy cap slots, and retiring a chain head
    // keeps its drafts superseded rather than resurrecting them like a
    // hard delete did.
    for (const [type, col] of [['fact','mem_max_fact'],['event','mem_max_event'],['relationship','mem_max_relationship'],['preference','mem_max_preference']]) {
        const cap = mem[col] || 0;
        if (cap <= 0) continue;
        const retired = db.prepare(`UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk, updated=datetime('now') WHERE origin='smart' AND type=? AND superseded_by_memories_id_fk IS NULL AND memories_id_pk IN
            (SELECT m.memories_id_pk FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
             WHERE rm.rooms_id_fk=? AND m.origin='smart' AND m.type=? AND m.superseded_by_memories_id_fk IS NULL AND m.room_arcs_id_fk IS NULL
             AND m.memories_id_pk NOT IN
                (SELECT m2.memories_id_pk FROM memories m2 JOIN room_memories rm2 ON rm2.memories_id_fk=m2.memories_id_pk
                 WHERE rm2.rooms_id_fk=? AND m2.origin='smart' AND m2.type=? AND m2.superseded_by_memories_id_fk IS NULL AND m2.room_arcs_id_fk IS NULL ORDER BY m2.memories_id_pk DESC LIMIT ?))`)
            .run(type, roomId, type, roomId, type, cap).changes;
        if (retired) ops.push(`retired ${retired} ${type} over cap`);
    }
    // Global cap (mem_max) as a safety net across all types.
    if (totalCap > 0) {
        const retired = db.prepare(`UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk, updated=datetime('now') WHERE origin='smart' AND type!='state' AND superseded_by_memories_id_fk IS NULL AND memories_id_pk IN
            (SELECT m.memories_id_pk FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
             WHERE rm.rooms_id_fk=? AND m.origin='smart' AND m.type!='state' AND m.superseded_by_memories_id_fk IS NULL AND m.room_arcs_id_fk IS NULL
             AND m.memories_id_pk NOT IN
                (SELECT m2.memories_id_pk FROM memories m2 JOIN room_memories rm2 ON rm2.memories_id_fk=m2.memories_id_pk
                 WHERE rm2.rooms_id_fk=? AND m2.origin='smart' AND m2.type!='state' AND m2.superseded_by_memories_id_fk IS NULL AND m2.room_arcs_id_fk IS NULL ORDER BY m2.memories_id_pk DESC LIMIT ?))`)
            .run(roomId, roomId, totalCap).changes;
        if (retired) ops.push(`retired ${retired} over global cap`);
    }
    // Dormancy prune: triggered smart memories that haven't fired into a
    // prompt within the last mem_prune_messages room messages tombstone
    // themselves. Canon (no triggers) is exempt — always injected by
    // design — and a memory gets the full window from creation to prove
    // itself before it can be retired.
    const pruneMsgs = mem.mem_prune_messages || 0;
    if (pruneMsgs > 0) {
        const wm = db.prepare('SELECT messages_id_pk AS id, send_date FROM messages WHERE rooms_id_fk=? ORDER BY messages_id_pk DESC LIMIT 1 OFFSET ?')
            .get(roomId, pruneMsgs);
        if (wm) {
            const retired = db.prepare(`UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk, updated=datetime('now')
                WHERE origin='smart' AND superseded_by_memories_id_fk IS NULL AND room_arcs_id_fk IS NULL AND type!='state'
                  AND EXISTS (SELECT 1 FROM memory_triggers mt WHERE mt.memories_id_fk=memories.memories_id_pk)
                  AND memories_id_pk IN (SELECT memories_id_fk FROM room_memories WHERE rooms_id_fk=?)
                  AND created < ?
                  AND (last_fired_messages_id_fk IS NULL OR last_fired_messages_id_fk < ?)`)
                .run(roomId, wm.send_date, wm.id).changes;
            if (retired) ops.push(`dormancy retired ${retired}`);
        }
    }
    // Cap open arcs — oldest-touched threads are dropped first.
    const arcMax = mem.mem_max_arcs ?? 10;
    if (arcMax > 0) {
        const dropped = db.prepare(`SELECT room_arcs_id_pk AS id FROM room_arcs WHERE rooms_id_fk=? AND status='open'
            AND room_arcs_id_pk NOT IN (SELECT room_arcs_id_pk FROM room_arcs WHERE rooms_id_fk=? AND status='open' ORDER BY updated DESC LIMIT ?)`)
            .all(roomId, roomId, arcMax).map(r => r.id);
        closedArcs.push(...dropped);
        for (const id of dropped) ops.push(`dropped arc ${id} over the open-arc cap`);
        // Anchor the close at the arc's last activity (its pre-bump
        // `updated`): without it the fold window runs open→now and a stale
        // drop sweeps every memory extracted since into the wrong thread.
        db.prepare(`UPDATE room_arcs SET status='dropped', updated=datetime('now'),
            closed_messages_id_fk=(SELECT MAX(messages_id_pk) FROM messages
                WHERE rooms_id_fk=room_arcs.rooms_id_fk AND send_date<=room_arcs.updated)
            WHERE rooms_id_fk=? AND status='open'
            AND room_arcs_id_pk NOT IN (SELECT room_arcs_id_pk FROM room_arcs WHERE rooms_id_fk=? AND status='open' ORDER BY updated DESC LIMIT ?)`)
            .run(roomId, roomId, arcMax);
    }
    // The pass's outcome — what an 'extract' row alone can't tell you:
    // what got stored, filed, refused, or retired this run.
    logPrompt(roomId, null, 'mem',
        { excerpt: excerpt.length, added, arcs: closedArcs.length },
        ops.length ? ops.join('; ') : 'nothing stored or moved');
    // Signal completion only after the outcome row lands — clients refresh
    // the prompt log on 'done' and would otherwise race the final row.
    push(roomId, { type: 'mem', phase: 'done', count: added, notify: !!mem.mem_activity });
    // Detail mode posts the ops text itself (post-pass, so caps/drops are
    // included) instead of the count line above.
    if (mem.mem_activity && mem.mem_activity_detail)
        memNote(roomId, `extraction (${intervalMet ? 'interval' : 'context threshold'}): ${ops.length ? ops.join('; ') : 'nothing stored or moved'}`);
    // Consolidate every thread that closed this run — spans include this
    // batch's memories, so folding has to happen after all inserts.
    for (const id of closedArcs) consolidateArc(roomId, id).catch(e => console.error('[mem]', e.message));
    // Auto-tune: when enabled, raise the injection budget so stored smart
    // memories aren't dropped purely for exceeding the current budget.
    // (Budgets live on the memory profile now — rooms only carry the FK.)
    if (mem.mem_autotune && mem.mem_profiles_id_pk) {
        const used = db.prepare(`SELECT COALESCE(SUM(LENGTH(m.content)/4.0),0) AS s FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk WHERE rm.rooms_id_fk=? AND m.origin='smart' AND m.superseded_by_memories_id_fk IS NULL`).get(roomId)?.s || 0;
        const b = mem.mem_budget || 800;
        if (used > b && b < 8000) db.prepare('UPDATE mem_profiles SET mem_budget=? WHERE mem_profiles_id_pk=?').run(Math.ceil(used), mem.mem_profiles_id_pk);
    }
}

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
export async function refreshStaleState(roomId) {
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
    if (msgAt <= stAt || Date.now() - stAt < STATE_STALE_MS) return;
    if (Date.now() - (stateRefreshTried.get(roomId) || 0) < STATE_STALE_MS) return;
    stateRefreshTried.set(roomId, Date.now());
    // Silence length: gap between the newest message and the one before it
    // (fall back to snapshot age if older messages were pruned). Passed to
    // the state pass so the scene can drift plausibly over quiet hours.
    const prev = db.prepare('SELECT send_date FROM messages WHERE rooms_id_fk=? ORDER BY messages_id_pk DESC LIMIT 1 OFFSET 1').get(roomId);
    const prevAt = prev ? Date.parse(prev.send_date.replace(' ', 'T') + 'Z') : stAt;
    const conn = extractionConn(room, mem);
    if (conn) await maybeUpdateState(roomId, mem, conn, true, msgAt - prevAt);
}

// Extraction passes use only the profile the room owner configured — no
// fallback. Unset, missing, or owned by someone else: unusable.
function extractionConn(room, mem) {
    const ext = mem.extraction_api_profiles_id_fk
        ? db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(mem.extraction_api_profiles_id_fk)
        : null;
    return (ext?.api_url && ext.users_id_fk === room.owner_users_id_fk) ? { ...ext, apiUrl: ext.api_url } : null;
}

async function maybeUpdateState(roomId, mem, conn, force = false, lapseMs = 0) {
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
        temperature: 0.2, max_tokens: mem.mem_unlimited ? -1 : (mem.mem_gen_budget || mem.mem_response_length || 2000),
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
            for (const [subject, val] of entries) {
                const content = `${subject} — ${val}`;
                const ex = byKey.get(subject.toLowerCase()) ?? fuzzy(norm(subject));
                if (!ex) { linkRoom.run(roomId, ins.run(content, subject, roomOwner).lastInsertRowid); continue; }
                seen.add(ex.id);
                if (ex.content === content) continue;
                const nid = ins.run(content, subject, roomOwner).lastInsertRowid;
                linkRoom.run(roomId, nid);
                sup.run(nid, ex.id);
            }
            const tomb = db.prepare("UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk, updated=datetime('now') WHERE memories_id_pk=?");
            for (const r of rows) if (!seen.has(r.id)) tomb.run(r.id);
            db.exec('COMMIT');
            if (mem.mem_activity) { console.log(`[mem] activity: state snapshot refreshed for room ${roomId} (${entries.length} entries)`); memNote(roomId, `scene state refreshed (${entries.length} entries)`, mem, `scene state: ${entries.map(([k, v]) => `${k}: ${v}`).join('; ')}`); }
        } catch (e) { db.exec('ROLLBACK'); throw e; }
    } catch (e) {
        if (mem.mem_activity) { console.log(`[mem] activity: state snapshot failed for room ${roomId} (${e.message})`); memNote(roomId, `scene state failed (${e.message})`); }
    }
}

// LLM dedupe sweep: every mem_sweep_every extraction runs, the model
// reviews the room's live memories and merges true duplicates — the
// paraphrased retellings the scripted trigger-overlap sweep can't see.
// Uses the profile's sweep API profile, falling back to the extraction
// connection the caller already resolved.
async function maybeLlmSweep(roomId, mem, fallbackConn) {
    const room = db.prepare('SELECT mem_extract_count, owner_users_id_fk FROM rooms WHERE rooms_id_pk=?').get(roomId);
    const every = Math.max(1, mem.mem_sweep_every || 5);
    if ((room.mem_extract_count || 0) % every !== 0) return;
    let conn = fallbackConn;
    if (mem.sweep_api_profiles_id_fk) {
        const sw = db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(mem.sweep_api_profiles_id_fk);
        // Same ownership gate as extraction — a profile owned by someone
        // else is ignored, not used.
        if (sw?.api_url && sw.users_id_fk === room.owner_users_id_fk) conn = { ...sw, apiUrl: sw.api_url };
    }
    // The candidate list mirrors what extraction offers for [supersede N]:
    // live, smart, non-state, unfolded — plus user_sorted rows stay out so
    // hand-arranged chains are never rewritten by a sweep.
    const rows = db.prepare(`SELECT m.memories_id_pk AS id, m.type, m.content, m.created FROM memories m
        JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.origin='smart' AND m.type!='state' AND m.room_arcs_id_fk IS NULL
          AND m.superseded_by_memories_id_fk IS NULL AND m.user_sorted IS NOT 1
        ORDER BY m.memories_id_pk LIMIT 100`).all(roomId);
    if (rows.length < 2) return;
    const arcsOn = (mem.mem_max_arcs ?? 10) > 0;
    const reqBody = {
        model: conn.model || 'local',
        messages: [
            { role: 'system', content: memPrompt(mem, 'mem_sweep_prompt', MEM_SWEEP_PROMPT + (arcsOn ? MEM_SWEEP_ARCS_SUFFIX : '')) },
            { role: 'user', content: 'Live memories (numbered):\n' + rows.map((m, i) => `${i + 1}) [${m.type}] ${m.content}`).join('\n') },
        ],
        temperature: 0.2, max_tokens: mem.mem_unlimited ? -1 : (mem.mem_gen_budget || mem.mem_response_length || 2000),
    };
    try {
        const r = await llmCall(conn, reqBody, { roomId, kind: 'sweep' });
        const text = r.text;
        if (!text) return;
        const ins = db.prepare("INSERT INTO memories (content,type,origin,owner_users_id_fk) VALUES (?,?, 'smart',?)");
    const roomOwner = db.prepare('SELECT owner_users_id_fk AS o FROM rooms WHERE rooms_id_pk=?').get(roomId)?.o ?? null;
        const insTrig = db.prepare('INSERT OR IGNORE INTO memory_triggers (memories_id_fk,word) VALUES (?,?)');
        const linkRoom = db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)');
        const sup = db.prepare("UPDATE memories SET superseded_by_memories_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?");
        // Thread proposals: [arc-open N,M] names a still-pending situation;
        // [arc-done N,M] names a completed one — it lands as a resolved
        // chapter with the cited members folded under it.
        const findArc = db.prepare('SELECT room_arcs_id_pk AS id, status FROM room_arcs WHERE rooms_id_fk=? AND LOWER(title)=LOWER(?)');
        const upArc = db.prepare(`UPDATE room_arcs SET summary=?, beats=COALESCE(?,beats), status='open', updated=datetime('now'),
            opened_messages_id_fk=CASE WHEN status<>'open' THEN ? ELSE opened_messages_id_fk END,
            closed_messages_id_fk=CASE WHEN status<>'open' THEN NULL ELSE closed_messages_id_fk END
            WHERE room_arcs_id_pk=?`);
        const insArc = db.prepare("INSERT INTO room_arcs (rooms_id_fk,title,summary,opened_messages_id_fk,origin) VALUES (?,?,?,?,'smart')");
        const insDoneArc = db.prepare("INSERT INTO room_arcs (rooms_id_fk,title,summary,opened_messages_id_fk,closed_messages_id_fk,status,origin) VALUES (?,?,?,?,?,'resolved','smart')");
        // [arc-done] naming an open thread resolves it in place: close anchor
        // = first message at/after the last cited beat, members fold under it.
        const doneArc = db.prepare(`UPDATE room_arcs SET status='resolved',
            summary=COALESCE(NULLIF(?,''),summary), beats=COALESCE(?,beats), closed_messages_id_fk=?,
            updated=datetime('now') WHERE room_arcs_id_pk=?`);
        const foldMem = db.prepare("UPDATE memories SET room_arcs_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?");
        const retired = new Set();
        const mergedFacts = [];
        for (const line of text.split('\n')) {
            let fact = line.replace(/^\s*[-*•]\s*/, '').trim();
            let type = 'fact'; const supersedes = [];
            let arcKind = null, arcMembers = [];
            for (let i = 0; i < 6; i++) {
                const t = fact.match(/^\[([^\]]+)\]\s*/);
                if (!t) break;
                const w = t[1].trim().toLowerCase();
                if (['fact', 'event', 'relationship', 'preference'].includes(w)) type = w;
                else if (/^supersedes?\s*[:#]?\s*\d+$/.test(w)) supersedes.push(parseInt(w.match(/\d+/)[0], 10));
                else if (arcsOn) {
                    const a = w.match(/^arc-(open|done)\s*([\d,\s]*)$/);
                    if (a) { arcKind = a[1]; arcMembers = (a[2].match(/\d+/g) || []).map(Number); }
                }
                fact = fact.slice(t[0].length).trimStart();
            }
            const tr = fact.match(/\(\s*triggers?\s*:\s*([^)]*)\)/i) || fact.match(/\(([^)]*)\)\s*$/);
            let triggers = '';
            if (tr) {
                triggers = tr[1].split(',').map(s => s.trim().replace(/^triggers?\s*:/i, '').toLowerCase()).filter(Boolean).join(',');
                fact = (fact.slice(0, tr.index) + fact.slice(tr.index + tr[0].length)).trim();
            }
            if (arcKind) {
                const { title, summary } = arcTitleSplit(fact);
                const members = arcMembers.map(n => rows[n - 1]).filter(r => r && !retired.has(r.id));
                if (title && members.length) {
                    // Span anchors from the cited members' timestamps — a
                    // retrospective thread should cover the beats it names,
                    // not the sweep run that spotted them.
                    const dates = members.map(r => r.created).filter(Boolean).sort();
                    const anchorBefore = dates.length
                        ? (db.prepare('SELECT messages_id_pk AS id FROM messages WHERE rooms_id_fk=? AND send_date<=? ORDER BY messages_id_pk DESC LIMIT 1').get(roomId, dates[0])?.id ?? null)
                        : null;
                    // A variant title only re-opens/advances — a done
                    // proposal must name the arc exactly to resolve it.
                    const ex = findArc.get(roomId, title) || (arcKind === 'open' ? arcVariant(roomId, title) : null);
                    const anchorAfter = db.prepare('SELECT messages_id_pk AS id FROM messages WHERE rooms_id_fk=? AND send_date>=? ORDER BY messages_id_pk LIMIT 1').get(roomId, dates.at(-1))?.id
                        ?? db.prepare('SELECT MAX(messages_id_pk) AS id FROM messages WHERE rooms_id_fk=?').get(roomId).id;
                    if (arcKind === 'open') {
                        if (ex) { if (summary) upArc.run(summary, arcBeatShift(ex.id, summary), anchorBefore, ex.id); }
                        else insArc.run(roomId, title, summary, anchorBefore);
                    } else if (ex) {
                        // Done names an existing thread: open → resolve it
                        // in place + fold the cited beats; already closed →
                        // a stale proposal, leave the chapter alone.
                        if (ex.status === 'open') {
                            doneArc.run(summary, arcBeatShift(ex.id, summary), anchorAfter, ex.id);
                            for (const r of members) { foldMem.run(ex.id, r.id); retired.add(r.id); }
                        }
                    } else {
                        // Resolved chapter: anchor the span to the cited
                        // beats and fold exactly those members under it.
                        const aid = insDoneArc.run(roomId, title, summary, anchorBefore, anchorAfter).lastInsertRowid;
                        for (const r of members) { foldMem.run(aid, r.id); retired.add(r.id); }
                    }
                }
                continue;
            }
            // Only merge lines act — a sweep never creates free memories.
            const targets = supersedes.map(n => rows[n - 1]).filter(t => t && !retired.has(t.id));
            if (!targets.length || fact.length <= 10) continue;
            if (!triggers) {
                // A keyless merge would land as canon — refused.
                console.warn(`[mem] sweep dropped a keyless merge line in room ${roomId}`);
                continue;
            }
            const mid = ins.run(fact, type, roomOwner).lastInsertRowid;
            for (const w of triggers.split(',')) { const word = w.trim(); if (word) insTrig.run(mid, word); }
            linkRoom.run(roomId, mid);
            for (const t of targets) { sup.run(mid, t.id); retired.add(t.id); }
            mergedFacts.push(fact);
        }
        if (mem.mem_activity && mergedFacts.length) { console.log(`[mem] activity: llm sweep merged ${mergedFacts.length} group(s) in room ${roomId}`); memNote(roomId, `sweep merged ${mergedFacts.length} group(s)`, mem, `sweep merged: ${mergedFacts.map(f => `"${f.slice(0, 50)}${f.length > 50 ? '…' : ''}"`).join('; ')}`); }
    } catch (e) {
        if (mem.mem_activity) { console.log(`[mem] activity: llm sweep failed for room ${roomId} (${e.message})`); memNote(roomId, `sweep failed (${e.message})`); }
    }
}

// Scene-state audit (#303): on the LLM sweep cadence, re-verify the live
// state set against recent chat — a wider window than the pass's own
// excerpt, since drift is what it's hunting. The chat wins: [fix] lines
// supersede the row with the corrected value, [retract] tombstones it —
// same machinery the state pass uses. Unknown subjects are ignored: the
// audit repairs, it never creates. Same connection resolution as the
// sweep (sweep profile, falling back to the caller's extraction conn).
async function maybeStateAudit(roomId, mem, fallbackConn) {
    const room = db.prepare('SELECT mem_extract_count, owner_users_id_fk FROM rooms WHERE rooms_id_pk=?').get(roomId);
    const every = Math.max(1, mem.mem_sweep_every || 5);
    if ((room.mem_extract_count || 0) % every !== 0) return;
    let conn = fallbackConn;
    if (mem.sweep_api_profiles_id_fk) {
        const sw = db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(mem.sweep_api_profiles_id_fk);
        if (sw?.api_url && sw.users_id_fk === room.owner_users_id_fk) conn = { ...sw, apiUrl: sw.api_url };
    }
    if (!conn) return;
    const rows = db.prepare(`SELECT m.memories_id_pk AS id, m.state_key, m.content FROM memories m
        JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.type='state' AND m.origin='smart'
        AND m.superseded_by_memories_id_fk IS NULL ORDER BY m.memories_id_pk`).all(roomId);
    if (!rows.length) return;
    const excerpt = db.prepare(MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.sys!=1 ORDER BY m.messages_id_pk DESC LIMIT 60')
        .all(roomId).reverse();
    if (!excerpt.length) return;
    const reqBody = {
        model: conn.model || 'local',
        messages: [
            { role: 'system', content: MEM_STATE_AUDIT_PROMPT },
            { role: 'user', content: 'Current set:\n' + rows.map(r => '- ' + r.content).join('\n')
                + '\n\nRecent chat:\n' + excerpt.map(m => `${m.name}: ${m.text}${m.image_desc ? ' [image: ' + m.image_desc + ']' : ''}`).join('\n') },
        ],
        temperature: 0.1, max_tokens: 800,
    };
    try {
        const r = await llmCall(conn, reqBody, { roomId, kind: 'state-audit' });
        const text = r.text;
        if (!text) return;
        const byKey = new Map(rows.map(r => [(r.state_key || '').toLowerCase(), r]));
        const retired = new Set(), fixes = [], drops = [];
        for (const line of text.split('\n')) {
            const m = line.replace(/^\s*[-*•]\s*/, '').match(/^\[(fix|retract)\]\s*(.+)$/i);
            if (!m) continue;
            const mm = m[2].match(/^(.*?)\s+[—–:]\s+(.*)$/s);
            const subject = (mm ? mm[1] : m[2]).trim().toLowerCase();
            const row = byKey.get(subject);
            if (!row || retired.has(row.id)) continue;
            if (m[1].toLowerCase() === 'retract') { retired.add(row.id); drops.push(row); continue; }
            const corrected = (mm ? mm[2] : '').trim();
            if (!corrected || `${row.state_key} — ${corrected}` === row.content) continue;
            retired.add(row.id);
            fixes.push({ row, corrected });
        }
        if (!fixes.length && !drops.length) return;
        const ins = db.prepare("INSERT INTO memories (content,type,origin,state_key,owner_users_id_fk) VALUES (?, 'state', 'smart', ?, ?)");
        const linkRoom = db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)');
        const sup = db.prepare("UPDATE memories SET superseded_by_memories_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?");
        const tomb = db.prepare("UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk, updated=datetime('now') WHERE memories_id_pk=?");
        db.exec('BEGIN');
        try {
            for (const f of fixes) {
                const nid = ins.run(`${f.row.state_key} — ${f.corrected}`, f.row.state_key, room.owner_users_id_fk).lastInsertRowid;
                linkRoom.run(roomId, nid);
                sup.run(nid, f.row.id);
            }
            for (const d of drops) tomb.run(d.id);
            db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        if (mem.mem_activity) { console.log(`[mem] activity: state audit corrected ${fixes.length}, retracted ${drops.length} in room ${roomId}`); memNote(roomId, `state audit: ${fixes.length} corrected, ${drops.length} retracted`, mem, `state audit:${fixes.length ? ` corrected ${fixes.map(f => `${f.row.state_key} → "${f.corrected.slice(0, 50)}"`).join('; ')}` : ''}${drops.length ? ` retracted ${drops.map(d => d.state_key).join(', ')}` : ''}`); }
    } catch (e) {
        if (mem.mem_activity) { console.log(`[mem] activity: state audit failed for room ${roomId} (${e.message})`); memNote(roomId, `state audit failed (${e.message})`); }
    }
}

// Arc consolidation: when a thread closes, distill its message span into
// the arc's summary — the chapter headline — and fold the smart memories
// extracted during the span under it. Folded memories stop injecting on
// their own; their triggers now pull the arc line into context instead,
// and any that match are appended as detail under the headline (submemory
// retrieval). Untriggered (canon) memories are never folded — durable
// facts stay top-level. Uses the profile's arc API profile, falling back
// to the extraction profile; neither configured = consolidation off.
export async function consolidateArc(roomId, arcId) {
    const arc = db.prepare('SELECT * FROM room_arcs WHERE room_arcs_id_pk=?').get(arcId);
    if (!arc || arc.status === 'open') return;
    const room = db.prepare('SELECT * FROM rooms WHERE rooms_id_pk=?').get(roomId);
    const mem = memProfileFor(room);
    if (!mem || mem.mem_readonly) return;
    const pid = mem.arc_api_profiles_id_fk || mem.extraction_api_profiles_id_fk;
    const ext = pid ? db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(pid) : null;
    if (!ext?.api_url || ext.users_id_fk !== room.owner_users_id_fk) return;
    const conn = { ...ext, apiUrl: ext.api_url };

    // Span: between the open/close message anchors when present, else the
    // arc's creation time / the latest room message.
    const dateOf = id => id ? db.prepare('SELECT send_date AS d FROM messages WHERE messages_id_pk=?').get(id)?.d : null;
    const spanStart = dateOf(arc.opened_messages_id_fk) || arc.created;
    // A missing close anchor must not open the window to '9999' — fall back
    // to the arc's last touch (read above, pre-consolidate) so the pool
    // stays inside the thread's lifetime.
    const closeDate = dateOf(arc.closed_messages_id_fk) || arc.updated;
    const lastMsgId = db.prepare('SELECT MAX(messages_id_pk) AS m FROM messages WHERE rooms_id_fk=?').get(roomId).m || 0;
    // Missing anchors must not widen the span to the room's whole history
    // (an unanchored arc's excerpt would be head-of-time + tail — a mash
    // the chronicler summarizes as a nonsense chapter). Derive bounds from
    // the dates instead: open = first message at/after spanStart, close =
    // last message at/before closeDate.
    const openId = arc.opened_messages_id_fk
        ?? db.prepare('SELECT messages_id_pk AS id FROM messages WHERE rooms_id_fk=? AND send_date>=? ORDER BY messages_id_pk LIMIT 1').get(roomId, spanStart)?.id
        ?? 0;
    const closeId = arc.closed_messages_id_fk
        ?? db.prepare('SELECT messages_id_pk AS id FROM messages WHERE rooms_id_fk=? AND send_date<=? ORDER BY messages_id_pk DESC LIMIT 1').get(roomId, closeDate)?.id
        ?? lastMsgId;
    const span = db.prepare(MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.messages_id_pk BETWEEN ? AND ? AND m.sys!=1 ORDER BY m.messages_id_pk')
        .all(roomId, openId, closeId);
    if (span.length) {
        // Long spans: head (setup) + tail (resolution) matter most.
        let text = span.map(m => `${m.name}: ${m.text}${m.image_desc ? ' [image: ' + m.image_desc + ']' : ''}`).join('\n');
        if (text.length > 8000) text = text.slice(0, 3000) + '\n[…]\n' + text.slice(-5000);
        const reqBody = {
            model: conn.model || 'local',
            messages: [
                { role: 'system', content: memPrompt(mem, 'mem_close_prompt', MEM_CLOSE_PROMPT) },
                { role: 'user', content: `Thread: ${arc.title}${arc.summary ? '\nNotes: ' + arc.summary : ''}\n\nExcerpt:\n${text}` },
            ],
            temperature: 0.3, max_tokens: 300,
        };
        const r = await llmCall(conn, reqBody, { roomId, kind: 'arc-summary' });
        if (r.text) db.prepare("UPDATE room_arcs SET summary=?, beats=COALESCE(?,beats), updated=datetime('now') WHERE room_arcs_id_pk=?").run(arcSentence(r.text), arcBeatShift(arcId, r.text), arcId);
    }
    // Fold the memories the model identifies as beats of THIS thread.
    // The candidate pool is every smart, triggered memory created since
    // the arc opened — but a bare time window clumps unrelated scenes
    // under the first arc to close, so the model picks the members.
    // Unparseable replies fold nothing: a missed fold leaves a memory
    // top-level, while a wrong one misfiles it under this headline.
    const cands = db.prepare(`SELECT m.memories_id_pk AS id, m.content FROM memories m
        WHERE m.origin='smart' AND m.room_arcs_id_fk IS NULL
          AND m.superseded_by_memories_id_fk IS NULL AND m.created >= ?
          AND m.created <= COALESCE(datetime(?, '+1 day'), '9999')
          AND m.memories_id_pk IN (SELECT memories_id_fk FROM room_memories WHERE rooms_id_fk=?)
          AND EXISTS (SELECT 1 FROM memory_triggers mt WHERE mt.memories_id_fk=m.memories_id_pk)
        ORDER BY m.memories_id_pk DESC LIMIT 100`).all(spanStart, closeDate, roomId);
    // Fold outcomes land in the prompt log (kind 'mem') so the Debug tab
    // can answer "did anything fold" without server-console access. The
    // re-push refreshes the log — consolidateArc runs detached, so the
    // pass's own 'done' event already fired before this row exists.
    const foldNote = (text, warn = null) => {
        console.log(`[mem] arc ${arcId} close: ${text}`);
        logPrompt(roomId, null, 'mem', { arc: arcId, title: arc.title, candidates: cands.length }, text, null, warn);
        push(roomId, { type: 'mem', phase: 'done' });
        if (mem.mem_activity && mem.mem_activity_detail) memNote(roomId, `arc ${arcId} "${arc.title}": ${text}`);
    };
    if (!cands.length) foldNote('no fold candidates in pool');
    if (cands.length) {
        const notes = db.prepare('SELECT summary FROM room_arcs WHERE room_arcs_id_pk=?').get(arcId)?.summary || arc.summary;
        const reqBody = {
            model: conn.model || 'local',
            messages: [
                { role: 'system', content: memPrompt(mem, 'mem_arc_members_prompt', MEM_ARC_MEMBERS_PROMPT) },
                { role: 'user', content: `Thread: ${arc.title}${notes ? '\nNotes: ' + notes : ''}\n\nCandidate memories:\n` + cands.map((m, i) => `${i + 1}) ${m.content}`).join('\n') },
            ],
            temperature: 0.2, max_tokens: 100,
        };
        const r = await llmCall(conn, reqBody, { roomId, kind: 'arc-members' });
        // "Members: none" is the prompted zero-pick — a clean fold-0, not
        // an unparseable reply (which the digit regex would mislabel it as).
        const none = /\bmembers?\s*:\s*none\b/i.test(r.text || '');
        const pick = none ? 'none'
            : r.text?.match(/\bmembers?\s*:\s*([\d,\s]+)/i)
            || (/^[\d,\s]+$/.test(r.text?.trim() || '') ? r.text : null);
        if (!pick) {
            foldNote(`member selection returned nothing parseable (${cands.length} candidates) — nothing folded`, 'unparseable member selection');
        } else {
            const fold = db.prepare("UPDATE memories SET room_arcs_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?");
            // The model over-picks on vague threads (a stale or meta
            // thread's summary reads plausibly against half the pool). A
            // real beat shares at least one content word with the thread —
            // a pick sharing none stays top-level, since a missed fold is
            // cheap and a wrong one hides a memory under the wrong headline.
            const names = arcNames(roomId);
            const threadWords = arcWords(`${arc.title} ${notes}`, names);
            const picked = [], gated = [];
            for (const n of (typeof pick === 'string' ? pick : pick[1]).match(/\d+/g) || []) {
                const m = cands[+n - 1];
                if (!m) continue;
                if (!threadWords.size || [...arcWords(m.content, names)].some(w => threadWords.has(w))) {
                    fold.run(arcId, m.id); picked.push(m.id);
                } else gated.push(m.id);
            }
            foldNote(`folded ${picked.length} of ${cands.length} candidates${picked.length ? ` — ${picked.join(', ')}` : ''}${gated.length ? `; ${gated.length} pick${gated.length > 1 ? 's' : ''} shared no thread words, left top-level (${gated.join(', ')})` : ''}`);
        }
    }
}
