// The memory-writer: distills chat into smart memories, scene state, and
// story threads on the room's memory profile. Everything here is a
// background pass — it runs after messages land, never inside a reply,
// except refreshStaleState (gap recovery before a reply reads a stale
// scene).
import { createHash } from 'node:crypto';
import { db, MSG_SQL } from './db.js';
import { push } from './lib/sse.js';
import { dedupeNew, dedupeRoom, normContent } from './lib/memdedupe.js';
import { llmCall, tok, logPrompt } from './lib/llm.js';
import { arcNames, arcWords, arcTitleSplit, arcVariant, arcBeatShift, arcSentence, ARC_TITLE_MAX } from './lib/arcmatch.js';
import {
    MEM_EXTRACT_PROMPT, MEM_ARCS_SUFFIX,
    MEM_ARC_MEMBERS_PROMPT, MEM_CLOSE_PROMPT, memProfileFor, memGenBudget, memPrompt,
} from './lib/memprompts.js';
import { memNote, extractionConn, ownerConn } from './lib/mempass.js';
import { maybeUpdateState } from './lib/memstate.js';
import { maybeLlmSweep, maybeStateAudit } from './lib/memsweep.js';


/**
 * Smart memories: ask the model to distill an excerpt into bullet facts,
 * stored as shared room memories. Runs after every N messages per room.
 */
// Skip diagnostics: a configured room that doesn't extract used to fail
// silently — the Log tab's prompt log now gets one 'mem-skip' row per
// reason-change so "why no extraction" is answerable from the UI. The map
// dedupes (maybeSummarize runs after every AI reply) and clears once a
// pass actually reaches the LLM.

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
    await extractRange(room, mem, conn, room.mem_last_messages_id_fk, lastId, {
        advance: true,
        note: intervalMet ? 'interval' : 'context threshold',
    });
}

// Hash over the exact excerpt rows a pass read — recomputed on
// swipe/edit/delete to detect canon drift inside a run's window. The id
// is in the hash so a same-text delete+repost still mismatches.
const windowHash = rows => createHash('sha256')
    .update(rows.map(m => `${m.messages_id_pk}\t${m.image_desc || ''}\t${m.text}`).join('\n'))
    .digest('hex').slice(0, 16);

// The extraction body: reads (loId, hiId] — watermark-derived for
// scheduled passes, a recorded run's bounds for canon rewrites.
// `advance` moves the room's extraction watermark + count (scheduled
// passes only — a re-read must not consume cadence). Returns true when
// the pass reached the model and completed.
async function extractRange(room, mem, conn, loId, hiId, { advance = false, note = 'extraction' } = {}) {
    const roomId = room.rooms_id_pk ?? room.id;
    const excerpt = db.prepare(
        MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.messages_id_pk>? AND m.messages_id_pk<=? AND m.sys!=1 ORDER BY m.messages_id_pk LIMIT 30')
        .all(roomId, loId, hiId);
    if (!excerpt.length) return false;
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
    // Scale the number of memories with the amount of chat being distilled,
    // while keeping short extraction windows deliberately conservative.
    const memoryLimit = Math.ceil(excerpt.length / 2);
    const extractionPrompt = memPrompt(mem, 'mem_extraction_prompt', MEM_EXTRACT_PROMPT + arcsSuffix + supersedeSuffix)
        + `\n\nOutput no more than ${memoryLimit} memory bullet${memoryLimit === 1 ? '' : 's'} for this extraction. Use fewer when the excerpt contains fewer distinct lasting memories; never pad the count. Keep each memory on its own line. When a memory belongs to a thread, put its matching [arc-open], [arc], or [arc-close] line immediately after that memory, before the next memory bullet.`;
    const reqBody = {
        model: conn.model || 'local',
        messages: [
            { role: 'system', content: extractionPrompt },
            { role: 'user', content: sheet + memList + 'Recent chat:\n' + excerpt.map(m => `${m.name}: ${m.text}${m.image_desc ? ' [image: ' + m.image_desc + ']' : ''}`).join('\n') },
        ],
        temperature: 0.3, max_tokens: memGenBudget(mem),
    };
    const r = await llmCall(conn, reqBody, { roomId, kind: 'extract' });
    const text = r.text;
    if (!text) return false;
    // Run provenance — recorded before inserts so every stored memory
    // carries it. The run's hi is the excerpt's own last id (the LIMIT 30
    // can stop short of hiId): it covers exactly what the model saw, and
    // the hash is over those rows, so a mid-pass swipe still mismatches.
    const runHi = excerpt.at(-1).messages_id_pk;
    const runHash = windowHash(excerpt);
    const runId = db.prepare('INSERT INTO mem_runs (rooms_id_fk,lo_messages_id_fk,hi_messages_id_fk,texts_hash) VALUES (?,?,?,?)')
        .run(roomId, loId, runHi, runHash).lastInsertRowid;
    let added = 0;
    const ins = db.prepare("INSERT INTO memories (content,type,origin,owner_users_id_fk,mem_runs_id_fk) VALUES (?,?, 'smart',?,?)");
    const roomOwner = db.prepare('SELECT owner_users_id_fk AS o FROM rooms WHERE rooms_id_pk=?').get(roomId)?.o ?? null;
    const insTrig = db.prepare('INSERT OR IGNORE INTO memory_triggers (memories_id_fk,word) VALUES (?,?)');
    const linkRoom = db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)');
    const findArc = db.prepare("SELECT room_arcs_id_pk AS id FROM room_arcs WHERE rooms_id_fk=? AND status='open' AND LOWER(title)=LOWER(?)");
    // Dropped arcs match too — a long-running thread (a project resurfacing
    // after quiet weeks) may have fallen off the open-arc cap unfinished;
    // advancing revives it via upArc rather than splitting its history
    // across a duplicate. 'resolved' stays out — a closed thread's next
    // occurrence is a new chapter.
    const findArcDropped = db.prepare("SELECT room_arcs_id_pk AS id FROM room_arcs WHERE rooms_id_fk=? AND status='dropped' AND LOWER(title)=LOWER(?)");
    const findArcFuzzy = t => findArc.get(roomId, t) || arcVariant(roomId, t)
        || findArcDropped.get(roomId, t) || arcVariant(roomId, t, 'dropped');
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
    // A memory's matching arc line immediately follows it in model output.
    // Also accept an arc line immediately before its memory for older/custom
    // prompts. Each memory is tracked independently so multi-memory passes
    // cannot accidentally file every bullet under the same thread. The two
    // slots are exclusive by construction — an arc line only waits when no
    // memory is waiting, and vice versa — so nothing is left over at the end.
    let pendingMemoryId = null, preArcId = null;
    // What the pass actually did — logged as a 'mem' prompt-log row at the
    // end, since an 'extract' row alone (raw model text) doesn't say what
    // was stored, linked, or refused.
    const ops = [];
    // Live room contents for the insert-time dupe check — trigger-overlap
    // dedupe only covers events, so an identical sentence under another
    // type tag (or a re-extraction of an overlapping span) piles up
    // otherwise. A bullet carrying [supersede] tags always stores — it is
    // the replacement, and skipping it would strand the retirements.
    const liveContents = new Set(db.prepare(`SELECT m.content FROM memories m
        JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.superseded_by_memories_id_fk IS NULL`).all(roomId)
        .map(r => normContent(r.content)));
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
            if (arc === 'arc-close') { if (ex) { closeArc.run(hiId, summary, arcBeatShift(ex.id, summary), ex.id); closedArcs.push(ex.id); arcId = ex.id; ops.push(`closed arc ${ex.id} "${title}"`); } }
            else if (ex) { if (summary) upArc.run(summary, arcBeatShift(ex.id, summary), hiId, ex.id); arcId = ex.id; ops.push(`advanced arc ${ex.id} "${title}"`); }
            else { arcId = insArc.run(roomId, title, summary, hiId).lastInsertRowid; ops.push(`opened arc ${arcId} "${title}"`); }
            if (arcId && pendingMemoryId) {
                db.prepare("UPDATE memories SET room_arcs_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?").run(arcId, pendingMemoryId);
                ops.push(`memory ${pendingMemoryId} filed under arc ${arcId}`);
                pendingMemoryId = null;
            } else if (arcId) preArcId = arcId;
            continue;
        }
        let triggers = '';
        // "(triggers: a, b)" anywhere in the line; else a bare trailing "(a, b)".
        const tr = fact.match(/\(\s*triggers?\s*:\s*([^)]*)\)/i) || fact.match(/\(([^)]*)\)\s*$/);
        if (tr) {
            triggers = tr[1].split(',').map(s => s.trim().replace(/^triggers?\s*:/i, '').toLowerCase()).filter(Boolean).join(',');
            fact = (fact.slice(0, tr.index) + fact.slice(tr.index + tr[0].length)).trim();
        }
        if (fact.length > 10 && added < memoryLimit) {
            if (!triggers) {
                // No trigger keys = canon (injected on every prompt) —
                // smart memories are never canon, so the line is refused.
                console.warn(`[mem] extraction dropped a keyless memory in room ${roomId}`);
                ops.push(`dropped a keyless memory "${fact.slice(0, 60)}"`);
                continue;
            }
            if (!supersedes && liveContents.has(normContent(fact))) {
                ops.push(`skipped a duplicate of a live memory "${fact.slice(0, 60)}${fact.length > 60 ? '…' : ''}"`);
                continue;
            }
            const mid = ins.run(fact, type, roomOwner, runId).lastInsertRowid;
            for (const w of triggers.split(',')) { const word = w.trim(); if (word) insTrig.run(mid, word); }
            linkRoom.run(roomId, mid); added++;
            liveContents.add(normContent(fact));
            if (preArcId) {
                db.prepare("UPDATE memories SET room_arcs_id_fk=?, updated=datetime('now') WHERE memories_id_pk=?").run(preArcId, mid);
                ops.push(`memory ${mid} filed under arc ${preArcId}`);
                preArcId = null;
            } else pendingMemoryId = mid;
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
            // Continue until the excerpt-derived memory limit is reached;
            // arc lines remain independent of that limit.
        }
    }
    // Only advance the watermark once extraction actually ran — a failed
    // call retries on the next message instead of silently skipping. A
    // canon re-read never advances: the watermark already owns that span.
    if (advance) db.prepare('UPDATE rooms SET mem_last_messages_id_fk=?, mem_extract_count=mem_extract_count+1 WHERE rooms_id_pk=?').run(hiId, roomId);
    // Scene-state snapshot rides the extraction connection and cadence —
    // every mem_state_every extraction runs it rewrites "what is true now".
    if (mem.mem_state) await maybeUpdateState(roomId, mem, conn);
    memNote(roomId, mem, 'extract', { summary: `extraction ran (${note})${added ? ` — ${added} new` : ''}` });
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
    // Detail level posts the ops text itself (post-pass, so caps/drops are
    // included) instead of the count line above.
    memNote(roomId, mem, 'extract', { detail: `extraction (${note}): ${ops.length ? ops.join('; ') : 'nothing stored or moved'}` });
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
    // Canon moved mid-pass (a swipe/edit landed between the excerpt read
    // and now): this run was distilled from stale text — hand it straight
    // to the rewrite path rather than trusting its fresh memories.
    const now = windowHash(db.prepare(
        MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.messages_id_pk>? AND m.messages_id_pk<=? AND m.sys!=1 ORDER BY m.messages_id_pk LIMIT 30')
        .all(roomId, loId, runHi));
    if (now !== runHash) reextractForMessage(roomId, runHi).catch(e => console.error('[mem-regen]', e.message));
    return true;
}

// Retract/reactivate a run's smart memories. Retraction rides the existing
// tombstone convention (self-supersede) so every live-memory filter drops
// them without a new predicate; the `retracted` flag is bookkeeping — it
// marks which rows THIS mechanism killed so a flip-back restores exactly
// them and lifecycle tombstones (cap/dormancy, flag clear) never revive.
const retractRun = (runId) => db.prepare(`UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk, retracted=1, updated=datetime('now')
    WHERE mem_runs_id_fk=? AND superseded_by_memories_id_fk IS NULL`).run(runId).changes;
const reactivateRun = (runId) => db.prepare(`UPDATE memories SET superseded_by_memories_id_fk=NULL, retracted=0, updated=datetime('now')
    WHERE mem_runs_id_fk=? AND retracted=1`).run(runId).changes;

/**
 * Canon rewrite: a message's displayed text changed (swipe, flip, edit) —
 * any extraction run whose window contains it was distilled from text
 * that is no longer the room's canon. Hash the window's current texts
 * against every containing run (they share bounds — later runs are
 * re-reads of the same span): a match reactivates that run's memories,
 * so flipping back to a previously-extracted variant restores exactly
 * what it produced with no LLM call; no match retracts every containing
 * run and re-reads the window against current texts. When the room can
 * no longer extract (profile gone, read-only, no usable connection) the
 * stale run stays live — stale coverage beats none.
 */
export async function reextractForMessage(roomId, msgId) {
    const runs = db.prepare(`SELECT * FROM mem_runs WHERE rooms_id_fk=? AND lo_messages_id_fk<? AND hi_messages_id_fk>=?
        ORDER BY mem_runs_id_pk`).all(roomId, msgId, msgId);
    if (!runs.length) return;
    const { lo_messages_id_fk: lo, hi_messages_id_fk: hi } = runs[0];
    const cur = windowHash(db.prepare(
        MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.messages_id_pk>? AND m.messages_id_pk<=? AND m.sys!=1 ORDER BY m.messages_id_pk LIMIT 30')
        .all(roomId, lo, hi));
    const match = runs.find(r => r.texts_hash === cur);
    const room = db.prepare('SELECT *, rooms_id_pk AS id FROM rooms WHERE rooms_id_pk=?').get(roomId);
    const mem = room?.mem_profiles_id_fk ? memProfileFor(room) : null;
    const conn = mem && !mem.mem_readonly ? extractionConn(room, mem) : null;
    if (match) {
        const back = reactivateRun(match.mem_runs_id_pk);
        for (const r of runs.filter(x => x !== match)) retractRun(r.mem_runs_id_pk);
        if (back) memNote(roomId, mem, 'extract', { summary: `regen restored ${back} memor${back === 1 ? 'y' : 'ies'}` });
        if (mem?.mem_state && conn) await maybeUpdateState(roomId, mem, conn, true);
        return;
    }
    if (!conn) return; // can't re-read — leave the stale run live
    let retracted = 0;
    for (const r of runs) retracted += retractRun(r.mem_runs_id_pk);
    const ok = await extractRange(room, mem, conn, lo, hi, { note: 'regen re-read' });
    // The LLM failing mid-rewrite must not leave a coverage hole — bring
    // the last run's set back rather than drop what it captured.
    if (!ok && retracted) reactivateRun(runs.at(-1).mem_runs_id_pk);
    else if (mem.mem_state) await maybeUpdateState(roomId, mem, conn, true);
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
    const conn = ownerConn(mem.arc_api_profiles_id_fk || mem.extraction_api_profiles_id_fk, room.owner_users_id_fk);
    if (!conn) return;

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
        if (r.text) {
            // A title drifts as beats accrue — the chronicler closes with
            // a "Title: …" line naming what the thread actually became.
            const tm = r.text.match(/(?:^|\n)\s*Title:\s*["'“”]?(.+?)["'“”]?\s*(?=\n|$)/m);
            const summary = arcSentence(r.text.replace(/(?:^|\n)\s*Title:.*$/m, '').trim());
            const title = tm ? tm[1].trim().slice(0, ARC_TITLE_MAX) : null;
            db.prepare("UPDATE room_arcs SET summary=?, title=COALESCE(?,title), beats=COALESCE(?,beats), updated=datetime('now') WHERE room_arcs_id_pk=?")
                .run(summary, title && title.toLowerCase() !== arc.title.toLowerCase() ? title : null, arcBeatShift(arcId, summary), arcId);
        }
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
    // Fold outcomes land in the prompt log (kind 'mem') so the Log tab
    // can answer "did anything fold" without server-console access. The
    // re-push refreshes the log — consolidateArc runs detached, so the
    // pass's own 'done' event already fired before this row exists.
    const foldNote = (text, warn = null) => {
        console.log(`[mem] arc ${arcId} close: ${text}`);
        logPrompt(roomId, null, 'mem', { arc: arcId, title: arc.title, candidates: cands.length }, text, null, warn);
        push(roomId, { type: 'mem', phase: 'done' });
        memNote(roomId, mem, 'arc', { detail: `arc ${arcId} "${arc.title}": ${text}` });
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
