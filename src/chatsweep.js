// Spontaneous speech (#231): a periodic sweep gives quiet rooms a chance
// for an AI member to speak unprompted. Rooms opt in by linking a
// chat_profiles preset — the link is the on/off switch. The preset's
// knobs: chat_after (seconds of silence required), chat_jitter (random
// extra seconds per roll so it doesn't fire like a metronome) and
// chat_max_chain (consecutive AI lines before a human must speak).
//
// The message path is identical to a triggered reply — typing event,
// generateReply (with a spontaneity nudge), INSERT, SSE push,
// maybeSummarize — so swipes, unread counts and memory cadence all see
// a normal message.
import { db, MSG_SQL } from './db.js';
import { generateReply } from './generate.js';
import { push } from './lib/sse.js';
import { maybeSummarize } from './memwriter.js';
import { genBusy } from './routes/chat.js';

const NUDGE = '(You decide to speak up — nobody prompted you. Reply in character.)';

// Per-room scheduling state: which message the silence timer started
// from, and when the room next becomes eligible. Any new message (human
// or AI) rebases the timer, so the room stays quiet while it's lively.
const lastSeen = new Map(); // roomId → messages_id_pk the timer started at
const nextAt = new Map();   // roomId → ms timestamp of next eligibility
const at = sendDate => Date.parse((sendDate || '').replace(' ', 'T') + 'Z');
const wait = rm => rm.chat_after * 1000 + Math.random() * rm.chat_jitter * 1000;

async function fire(roomId, card) {
    push(roomId, { type: 'typing', name: card.name, ai: 1 });
    try {
        const text = await generateReply(roomId, card, undefined, NUDGE);
        if (!text?.trim()) return;
        const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text) VALUES (?,?,?)')
            .run(roomId, card.id, text);
        push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid) });
    } catch (e) { console.error('[chatsweep]', e.message); }
    finally { push(roomId, { type: 'typing', name: card.name, off: 1, ai: 1 }); }
}

export function chatSweepTick(now = Date.now()) {
    const rooms = db.prepare(`SELECT r.rooms_id_pk AS id, cp.chat_after, cp.chat_jitter, cp.chat_max_chain
        FROM rooms r JOIN chat_profiles cp ON cp.chat_profiles_id_pk=r.chat_profiles_id_fk
        WHERE r.chat_profiles_id_fk IS NOT NULL`).all();
    for (const rm of rooms) {
        // User-targeted sys lines (catch-ups) aren't room activity — they
        // don't restart the silence timer or break the AI-chain cap.
        const last = db.prepare(MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.for_users_id_fk IS NULL ORDER BY m.messages_id_pk DESC LIMIT 1').get(rm.id);
        if (!last) continue; // empty rooms stay silent — a human opens the chat
        if (lastSeen.get(rm.id) !== last.id) {
            // A message landed since we last looked — silence restarts here.
            lastSeen.set(rm.id, last.id);
            nextAt.set(rm.id, at(last.send_date) + wait(rm));
            continue;
        }
        if (now < (nextAt.get(rm.id) || 0)) continue;
        // Eligible — reschedule now so a capped or failed roll retries later.
        nextAt.set(rm.id, now + wait(rm));
        if (genBusy.has(rm.id)) continue;
        // Chain cap: chat_max_chain trailing AI lines with no human word
        // means the room is a monologue — pause until someone human speaks.
        const tail = db.prepare(MSG_SQL + ' WHERE m.rooms_id_fk=? AND m.for_users_id_fk IS NULL ORDER BY m.messages_id_pk DESC LIMIT ?')
            .all(rm.id, Math.max(1, rm.chat_max_chain));
        if (tail.length >= rm.chat_max_chain && tail.every(m => m.kind === 'ai')) continue;
        // One winner: each AI member rolls against their talkativeness;
        // the sweep picks randomly among those who volunteered.
        const ais = db.prepare(`SELECT c.*, c.cards_id_pk AS id, rm.talkativeness FROM room_members rm
            JOIN cards c ON c.cards_id_pk=rm.cards_id_fk WHERE rm.rooms_id_fk=? AND IFNULL(c.is_persona,0)=0`).all(rm.id);
        const cand = ais.filter(c => Math.random() * 100 < (c.talkativeness ?? 50));
        const card = cand[Math.floor(Math.random() * cand.length)];
        if (!card) continue;
        genBusy.add(rm.id);
        fire(rm.id, card).finally(() => {
            genBusy.delete(rm.id);
            maybeSummarize(rm.id).catch(e => console.error('[mem]', e.message));
        });
    }
}

// Started once from server.js — BOLLOCKS_CHATSWEEP_MS overrides the
// interval (tests drop it low); unref'd so the timer never keeps a
// process alive by itself.
export function startChatSweep(ms = Number(process.env.BOLLOCKS_CHATSWEEP_MS) || 60000) {
    setInterval(() => { try { chatSweepTick(); } catch (e) { console.error('[chatsweep]', e.message); } }, ms).unref();
}
