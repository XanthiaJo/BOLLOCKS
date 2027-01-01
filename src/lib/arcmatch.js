// Arc title matching (#172): the extractor invents new phrasings for a
// thread that's already open ("Buddy's investment in the wreath" vs "The
// wreath project") and exact LOWER() matching can't catch it, so the same
// situation spawns duplicate arcs. Match on content words instead:
// stopwords and room member names never count (every second thread is
// about Buddy — a shared name means nothing).
import { db } from '../db.js';

const ARC_STOP = new Set(['the', 'a', 'an', 'in', 'of', 'on', 'at', 'to', 'for', 'and', 'or', 'vs', 's', 'his', 'her', 'its', 'my', 'your', 'with', 'is']);

// Room member names as lowercase word parts — shared vocabulary that's
// meaningless for arc identity (also reused by the state pass's occupant
// filter).
export const arcNames = roomId => new Set(
    db.prepare('SELECT c.name AS n FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk WHERE rm.rooms_id_fk=?')
        .all(roomId).flatMap(r => r.n.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)));

export const arcWords = (title, names) => new Set(title.toLowerCase().replace(/['’]s\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w && !ARC_STOP.has(w) && !names.has(w)));

// Arc-line "Title — summary" split, shared by extraction and the sweep.
// A runaway title (the model skipped the delimiter and wrote a prose
// line — happens) is cut at a word boundary and its overflow leads the
// summary: a paragraph-length title breaks fuzzy matching (it shares ≥2
// words with everything) and makes the closed-arc headline fire on every
// reappearing word.
export const ARC_TITLE_MAX = 80;
// Stored summaries/beat lines cap at a sentence boundary — a hard char cut
// leaves mid-word fragments ("before fleeing to") in the prompt and UI.
const ARC_SUM_MAX = 400;
export function arcSentence(t) {
    t = String(t || '').trim();
    if (t.length <= ARC_SUM_MAX) return t;
    const cut = t.slice(0, ARC_SUM_MAX);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    if (end > ARC_SUM_MAX / 2) return cut.slice(0, end + 1);
    const sp = cut.lastIndexOf(' ');
    return (sp > ARC_SUM_MAX / 2 ? cut.slice(0, sp) : cut).replace(/[.,:;\s]+$/, '') + '…';
}

export function arcTitleSplit(fact) {
    const m = fact.match(/^(.*?)(?:\s+[—–]\s+|:\s+)(.*)$/s);
    let title = (m ? m[1] : fact).trim().replace(/[.\s]+$/, '');
    let summary = (m ? m[2] : '').trim();
    if (title.length > ARC_TITLE_MAX) {
        const cut = title.slice(0, ARC_TITLE_MAX);
        const sp = cut.lastIndexOf(' ');
        const head = (sp > 20 ? cut.slice(0, sp) : cut).replace(/[.,:;\s]+$/, '');
        summary = (title.slice(head.length).trim() + (summary ? ' — ' + summary : '')).trim();
        title = head;
    }
    return { title, summary: arcSentence(summary) };
}

// Beats timeline (#145): when a write replaces an arc's summary, the
// outgoing line becomes a dated beat row — newest last, capped. Call
// before the UPDATE that overwrites summary; nothing moves when the
// incoming note is empty or re-asserts the current summary.
export const ARC_BEATS_MAX = 10;
export function arcBeatPush(arcId, incoming) {
    if (!incoming) return;
    const a = db.prepare('SELECT summary FROM room_arcs WHERE room_arcs_id_pk=?').get(arcId);
    if (!a?.summary || a.summary === incoming) return;
    db.prepare('INSERT INTO arc_beats (room_arcs_id_fk,day,text) VALUES (?,?,?)')
        .run(arcId, new Date().toISOString().slice(0, 10), a.summary);
    db.prepare(`DELETE FROM arc_beats WHERE room_arcs_id_fk=? AND arc_beats_id_pk NOT IN (
        SELECT arc_beats_id_pk FROM arc_beats WHERE room_arcs_id_fk=? ORDER BY arc_beats_id_pk DESC LIMIT ?)`)
        .run(arcId, arcId, ARC_BEATS_MAX);
}

/** Match a proposed arc title against the room's OPEN arcs: subset
 *  containment, ≥2 shared content words, or one shared word unique across
 *  the open titles. Exactly one hit → that arc; zero or ambiguous → null
 *  (a missed merge leaves a dup arc; a wrong merge corrupts a thread). */
export function arcVariant(roomId, title, status = 'open') {
    const names = arcNames(roomId);
    const cand = arcWords(title, names);
    if (!cand.size) return null;
    const open = db.prepare("SELECT room_arcs_id_pk AS id, title FROM room_arcs WHERE rooms_id_fk=? AND status=?")
        .all(roomId, status).map(a => ({ ...a, w: arcWords(a.title, names) }));
    let hit = null;
    for (const a of open) {
        const shared = [...cand].filter(w => a.w.has(w));
        const subset = a.w.size > 0 && (shared.length === cand.size || shared.length === a.w.size);
        const uniqueWord = shared.length === 1 && open.every(o => o.id === a.id || !o.w.has(shared[0]));
        if (subset || shared.length >= 2 || uniqueWord) {
            if (hit) return null;
            hit = { id: a.id };
        }
    }
    return hit;
}
