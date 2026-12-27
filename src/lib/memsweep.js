// The sweep-cadence passes: every mem_sweep_every extraction runs, the
// LLM dedupe sweep merges retold facts and proposes arc advances, and the
// state audit re-verifies live scene-state rows against recent chat.
// Both take the caller's extraction conn as fallback when the profile's
// sweep API profile is unset.

import { db, MSG_SQL } from '../db.js';
import { llmCall } from './llm.js';
import { arcTitleSplit, arcVariant, arcBeatShift } from './arcmatch.js';
import { MEM_SWEEP_PROMPT, MEM_SWEEP_ARCS_SUFFIX, MEM_STATE_AUDIT_PROMPT, memPrompt } from './memprompts.js';
import { memNote } from './mempass.js';

// LLM dedupe sweep: every mem_sweep_every extraction runs, the model
// reviews the room's live memories and merges true duplicates — the
// paraphrased retellings the scripted trigger-overlap sweep can't see.
// Uses the profile's sweep API profile, falling back to the extraction
// connection the caller already resolved.
export async function maybeLlmSweep(roomId, mem, fallbackConn) {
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
export async function maybeStateAudit(roomId, mem, fallbackConn) {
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
