// Room routes: CRUD, membership, talkativeness, trigger/settings,
// memory profile, background image, and the room view itself.
import fs from 'node:fs';
import path from 'node:path';
import { db, VISIBLE_MSGS, personaCard, MSG_SQL, ACP_JOIN, userSettings, setUserSetting } from '../db.js';

// Messages come back one page at a time — enough to fill a tall chat
// window without shipping a room's whole history on every load.
const MSG_PAGE = 100;
import { send, readBody, qparams, qnum } from '../lib/util.js';
import { roomOwnerOnly, roomMember, roomViewer, ownRoom } from '../lib/access.js';
import { deleteRoomCascade } from '../lib/cascade.js';
import { BG_DIR } from '../lib/files.js';
import { purgeMsgImgs } from '../lib/vision.js';
import { maybeTldr } from '../tldr.js';
import { refreshStaleState } from '../lib/memstate.js';
import { MEM_ACT_LEVELS, MEM_ACT_DEFAULT } from '../lib/mempass.js';

// Memory follows membership: a room whose non-persona members are all
// acp_command agents gains nothing from the LLM-side memory pipeline —
// agents never read its output (#500). When the room becomes all-ACP the
// auto-bound DEFAULT profile drops to NULL (a deliberately chosen profile
// is untouched — memories about an agent room stay an opt-in); when it
// stops being all-ACP a NULL profile re-binds to the default, matching
// the creation convention.
const firstProfile = () => db.prepare('SELECT mem_profiles_id_pk AS id FROM mem_profiles ORDER BY mem_profiles_id_pk LIMIT 1').get()?.id;
const rebindMemForRoom = rid => {
    const r = db.prepare('SELECT mem_profiles_id_fk AS pid FROM rooms WHERE rooms_id_pk=?').get(rid);
    if (!r) return;
    const m = db.prepare(`SELECT COUNT(*) AS n, SUM(ca.cards_id_fk IS NULL) AS nonAcp
        FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
        ${ACP_JOIN}
        WHERE rm.rooms_id_fk=? AND IFNULL(c.is_persona,0)=0`).get(rid);
    const def = firstProfile();
    if (m.n > 0 && m.nonAcp === 0) {
        if (r.pid && r.pid === def) db.prepare('UPDATE rooms SET mem_profiles_id_fk=NULL WHERE rooms_id_pk=?').run(rid);
    } else if (!r.pid && def) {
        db.prepare('UPDATE rooms SET mem_profiles_id_fk=? WHERE rooms_id_pk=?').run(def, rid);
    }
};

export default {
    'POST /api/members': async (req, res, u) => {
        const b = await readBody(req);
        const rid = b.room || b.id || 1;
        if (b.userId) {
            if (!roomOwnerOnly(rid, u)) return send(res, 403, { error: 'room owner only' });
            const pc = personaCard(b.userId)?.cards_id_pk;
            if (!pc) return send(res, 400, { error: 'user has no persona card' });
            db.prepare('INSERT OR IGNORE INTO room_members (rooms_id_fk,cards_id_fk) VALUES (?,?)').run(rid, pc);
            rebindMemForRoom(rid);
            return send(res, 200, { ok: true });
        }
        // Members may seat a card they own; the room owner may seat any card.
        const card = db.prepare(`SELECT c.owner_users_id_fk,c.is_persona,c.name,ca.command acp_command FROM cards c ${ACP_JOIN} WHERE c.cards_id_pk=?`).get(b.cardId);
        if (!card) return send(res, 404, { error: 'card not found' });
        if (!roomOwnerOnly(rid, u)) {
            if (!roomMember(rid, u)) return send(res, 403, { error: 'not a room member' });
            if (card.owner_users_id_fk !== u.users_id_pk) return send(res, 403, { error: 'not your character' });
        }
        // Agent rooms are 1:1 (#500): an acp card and any other non-persona
        // member are mutually exclusive — agents build no prompt, so a
        // character would see a guest it can't address and vice versa.
        if (card.is_persona !== 1) {
            const others = db.prepare(`SELECT IFNULL(ca.command,'') AS acp FROM room_members rm
                JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
                ${ACP_JOIN}
                WHERE rm.rooms_id_fk=? AND IFNULL(c.is_persona,0)=0 AND c.cards_id_pk!=?`).all(rid, b.cardId);
            const roomHasAgent = others.some(o => o.acp.trim());
            if ((card.acp_command || '').trim() ? others.length : roomHasAgent)
                return send(res, 400, { error: 'an agent room holds one AI — remove the existing member first' });
        }
        db.prepare('INSERT OR IGNORE INTO room_members (rooms_id_fk,cards_id_fk) VALUES (?,?)').run(rid, b.cardId);
        rebindMemForRoom(rid);
        send(res, 200, { ok: true });
    },
    'POST /api/members/remove': async (req, res, u) => {
        const b = await readBody(req);
        const rid = b.room || 1;
        if (!roomOwnerOnly(rid, u)) {
            // Non-owners may only remove themselves (their own persona/card).
            const ownCard = b.cardId && db.prepare('SELECT 1 FROM cards WHERE cards_id_pk=? AND owner_users_id_fk=?').get(b.cardId, u.users_id_pk);
            const ownPersona = !b.cardId && b.userId === u.users_id_pk;
            if (!ownCard && !ownPersona) return send(res, 403, { error: 'room owner only' });
        }
        if (b.cardId) db.prepare('DELETE FROM room_members WHERE rooms_id_fk=? AND cards_id_fk=?').run(b.room || 1, b.cardId);
        else if (b.userId) {
            const pc = personaCard(b.userId)?.cards_id_pk;
            if (pc) db.prepare('DELETE FROM room_members WHERE rooms_id_fk=? AND cards_id_fk=?').run(b.room || 1, pc);
        }
        rebindMemForRoom(b.room || 1);
        send(res, 200, { ok: true });
    },
    'GET /api/rooms': async (req, res, u) => {
        const cols = `SELECT DISTINCT r.rooms_id_pk AS id, r.name, r.ai_trigger, r.max_context, r.img_keep,
            r.mem_profiles_id_fk, r.chat_profiles_id_fk, r.owner_users_id_fk AS owner,
            (SELECT name FROM mem_profiles WHERE mem_profiles_id_pk=r.mem_profiles_id_fk) AS mem_profile_name,
            (SELECT name FROM chat_profiles WHERE chat_profiles_id_pk=r.chat_profiles_id_fk) AS chat_profile_name,
            (r.owner_users_id_fk=?) AS is_owner,
            (SELECT COUNT(*) FROM room_members rm2 WHERE rm2.rooms_id_fk=r.rooms_id_pk) AS members, r.bg FROM rooms r`;
        // Shell-scoped auth monitors every room; everyone else only the
        // ones their cards sit in (an admin web login is not a monitor).
        const rooms = u.shell
            ? db.prepare(`${cols} ORDER BY r.name COLLATE NOCASE`).all(u.users_id_pk)
            : db.prepare(`${cols} JOIN room_members rm ON rm.rooms_id_fk=r.rooms_id_pk JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
                WHERE c.owner_users_id_fk=? ORDER BY r.name COLLATE NOCASE`).all(u.users_id_pk, u.users_id_pk);
        send(res, 200, { rooms });
    },
    // Per-room unread counts behind the home-screen app badge and the sidebar
    // dots. Read state is per-user, shared across devices: the posted `seen`
    // map (last-seen message id per room) merges into users.settings.seen —
    // per-room max wins so a stale device can't roll another's progress
    // back — and the merged map rides the response so every poller
    // converges. Messages authored by the caller's own cards never count
    // as unread.
    'POST /api/rooms/unread': async (req, res, u) => {
        const b = await readBody(req);
        const posted = b.seen && typeof b.seen === 'object' && !Array.isArray(b.seen) ? b.seen : {};
        const myRooms = db.prepare(`SELECT DISTINCT rm.rooms_id_fk AS id FROM room_members rm
            JOIN cards c ON c.cards_id_pk=rm.cards_id_fk WHERE c.owner_users_id_fk=?`).all(u.users_id_pk).map(r => r.id);
        const myCards = db.prepare('SELECT cards_id_pk AS id FROM cards WHERE owner_users_id_fk=?').all(u.users_id_pk).map(c => c.id);
        const notMine = myCards.length ? ` AND (m.cards_id_fk IS NULL OR m.cards_id_fk NOT IN (${myCards.map(() => '?').join(',')}))` : '';
        const count = db.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE m.rooms_id_fk=? AND m.messages_id_pk > ? AND ${VISIBLE_MSGS('m.')}${notMine}`);
        const stored = userSettings(u.users_id_pk).seen || {};
        const seen = {};
        let dirty = Object.keys(stored).some(k => !myRooms.includes(Number(k)));
        for (const id of myRooms) {
            const m = Math.max(Number(stored[id]) || 0, Number(posted[id]) || 0);
            if (m) seen[id] = m;
            if (m !== (Number(stored[id]) || 0)) dirty = true;
        }
        if (dirty) setUserSetting(u.users_id_pk, 'seen', seen);
        const rooms = {};
        let total = 0;
        for (const id of myRooms) {
            const n = count.get(id, seen[id] || 0, u.users_id_pk, ...myCards).n;
            if (n) rooms[id] = n;
            total += n;
        }
        send(res, 200, { rooms, total, seen });
    },
    'POST /api/rooms': async (req, res, u) => {
        const b = await readBody(req);
        if (!b.name) return send(res, 400, { error: 'name required' });
        const id = db.prepare(`INSERT INTO rooms (name,mem_profiles_id_fk,owner_users_id_fk) VALUES (?,(SELECT mem_profiles_id_pk FROM mem_profiles ORDER BY mem_profiles_id_pk LIMIT 1),?)`).run(b.name, u.users_id_pk).lastInsertRowid;
        const pc0 = personaCard(u.users_id_pk)?.cards_id_pk;
        if (pc0) db.prepare('INSERT OR IGNORE INTO room_members (rooms_id_fk,cards_id_fk) VALUES (?,?)').run(id, pc0);
        send(res, 200, { id, name: b.name });
    },
    'POST /api/rooms/update': async (req, res, u) => {
        const b = await readBody(req);
        const id = ownRoom(res, b, u);
        if (id === null) return;
        if (b.name) db.prepare('UPDATE rooms SET name=? WHERE rooms_id_pk=?').run(b.name, id);
        send(res, 200, { ok: true });
    },
    'POST /api/rooms/delete': async (req, res, u) => {
        const b = await readBody(req);
        const id = ownRoom(res, b, u);
        if (id === null) return;
        deleteRoomCascade(id);
        send(res, 200, { ok: true });
    },
    'GET /api/room': async (req, res, u) => {
        const roomId = qnum(req,'id',1);
        if (!roomViewer(roomId, u)) return send(res, 403, { error: 'not a room member' });
        // Return the newest PAGE messages, not the whole log — loading a
        // room is constant-cost; scroll-up fetches older pages via
        // GET /api/messages?before=<id>.
        // A subscribed member opening the room gets a catch-up recap of
        // what they missed — fire-and-forget, SSE delivers it when ready.
        maybeTldr(u.users_id_pk, roomId).catch(e => console.error('[tldr]', e.message));
        // Opening a room left quiet for hours heals its frozen scene —
        // the snapshot drifts plausibly over the silence instead of
        // staying mid-action until somebody next speaks.
        refreshStaleState(roomId, true).catch(e => console.error('[mem]', e.message));
        // for_users_id_fk targets a sys line at one user (catch-ups) —
        // everyone else never sees it, here or in SSE.
        const msgs = db.prepare(MSG_SQL + ` WHERE m.rooms_id_fk=? AND ${VISIBLE_MSGS('m.')} ORDER BY m.messages_id_pk DESC LIMIT ?`).all(roomId, u.users_id_pk, MSG_PAGE).reverse();
        const hasMore = msgs.length
            ? !!db.prepare(`SELECT 1 FROM messages WHERE rooms_id_fk=? AND messages_id_pk<? AND ${VISIBLE_MSGS('')}`).get(roomId, msgs[0].messages_id_pk, u.users_id_pk)
            : false;
        const members = db.prepare(`SELECT rm.*, c.name card_name, c.avatar card_avatar, u.handle, pc.name persona_name, pc.avatar persona_avatar, pc.cards_id_pk persona_id,
            CASE WHEN IFNULL(c.is_persona,0)=1 THEN 'human' ELSE 'ai' END kind,
            (ca.cards_id_fk IS NOT NULL) AS acp,
            CASE WHEN IFNULL(c.is_persona,0)=1 THEN c.owner_users_id_fk END users_id_fk,
            (c.owner_users_id_fk=?) AS mine
            FROM room_members rm
            LEFT JOIN cards c ON c.cards_id_pk=rm.cards_id_fk LEFT JOIN users u ON u.users_id_pk=c.owner_users_id_fk
            ${ACP_JOIN}
            LEFT JOIN cards pc ON pc.owner_users_id_fk=u.users_id_pk AND pc.is_persona=1 WHERE rm.rooms_id_fk=?`).all(u.users_id_pk, roomId);
        const lastMem = db.prepare("SELECT m.content text FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk WHERE rm.rooms_id_fk=? AND m.origin='smart' ORDER BY m.memories_id_pk DESC LIMIT 1").get(roomId);
        send(res, 200, { messages: msgs, members, lastMem, hasMore });
    },

    // Older history pages — the chat window shows MSG_PAGE at a time;
    // scrolling to the top fetches the previous page via ?before=<oldest id>.
    'GET /api/messages': (req, res, u) => {
        const q = qparams(req);
        const roomId = Number(q.get('room'));
        if (!roomViewer(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const n = Math.min(Math.max(Number(q.get('n') || MSG_PAGE), 1), 200);
        // around=<id> — chat-search jump: a window ending at that message
        // (plus ~30% forward context) with hasNewer so the client knows
        // the live tail isn't loaded. Load-earlier pages back as usual.
        const around = Number(q.get('around'));
        if (around) {
            const back = Math.max(1, Math.ceil(n * 0.7)), fwd = n - back;
            const older = db.prepare(MSG_SQL + ` WHERE m.rooms_id_fk=? AND m.messages_id_pk<=? AND ${VISIBLE_MSGS('m.')} ORDER BY m.messages_id_pk DESC LIMIT ?`).all(roomId, around, u.users_id_pk, back).reverse();
            const newer = db.prepare(MSG_SQL + ` WHERE m.rooms_id_fk=? AND m.messages_id_pk>? AND ${VISIBLE_MSGS('m.')} ORDER BY m.messages_id_pk LIMIT ?`).all(roomId, around, u.users_id_pk, fwd);
            const messages = [...older, ...newer];
            const hasMore = older.length
                ? !!db.prepare(`SELECT 1 FROM messages WHERE rooms_id_fk=? AND messages_id_pk<? AND ${VISIBLE_MSGS('')}`).get(roomId, older[0].messages_id_pk, u.users_id_pk)
                : false;
            const hasNewer = messages.length
                ? !!db.prepare(`SELECT 1 FROM messages WHERE rooms_id_fk=? AND messages_id_pk>? AND ${VISIBLE_MSGS('')}`).get(roomId, messages[messages.length - 1].messages_id_pk, u.users_id_pk)
                : false;
            return send(res, 200, { messages, hasMore, hasNewer });
        }
        const before = Number(q.get('before')) || Number.MAX_SAFE_INTEGER;
        const rows = db.prepare(MSG_SQL + ` WHERE m.rooms_id_fk=? AND m.messages_id_pk<? AND ${VISIBLE_MSGS('m.')} ORDER BY m.messages_id_pk DESC LIMIT ?`).all(roomId, before, u.users_id_pk, n).reverse();
        const hasMore = rows.length
            ? !!db.prepare(`SELECT 1 FROM messages WHERE rooms_id_fk=? AND messages_id_pk<? AND ${VISIBLE_MSGS('')}`).get(roomId, rows[0].messages_id_pk, u.users_id_pk)
            : false;
        send(res, 200, { messages: rows, hasMore });
    },
    // Chat search — the "Search chat…" box beside ☑ Select. Newest-first
    // text hits in the visible view (same for_users_id_fk filter); matches
    // sys lines too but not swipe variants (swipes JSON isn't searched).
    'GET /api/messages/search': (req, res, u) => {
        const q = qparams(req);
        const roomId = Number(q.get('room'));
        if (!roomViewer(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const text = (q.get('q') || '').trim().toLowerCase();
        if (text.length < 2) return send(res, 200, { hits: [] });
        const n = Math.min(Math.max(Number(q.get('n') || 30), 1), 50);
        const hits = db.prepare(MSG_SQL + ` WHERE m.rooms_id_fk=? AND instr(lower(m.text),?)>0 AND ${VISIBLE_MSGS('m.')} ORDER BY m.messages_id_pk DESC LIMIT ?`).all(roomId, text, u.users_id_pk, n);
        send(res, 200, { hits });
    },
    'POST /api/room/trigger': async (req, res, u) => {
        const b = await readBody(req);
        const rid = ownRoom(res, b, u);
        if (rid === null) return;
        db.prepare('UPDATE rooms SET ai_trigger=? WHERE rooms_id_pk=?').run(b.mode || 'manual', b.room || 1);
        send(res, 200, { ok: true });
    },
    'GET /api/roombg': (req, res) => {
        const id = Number(qparams(req).get('id'));
        const r = db.prepare('SELECT bg FROM rooms WHERE rooms_id_pk=?').get(id);
        const file = r?.bg && path.join(BG_DIR, r.bg);
        if (!file || !fs.existsSync(file)) return send(res, 404, { error: 'no background' });
        res.writeHead(200, { 'Content-Type': 'image/png' });
        fs.createReadStream(file).pipe(res);
    },
    'POST /api/room/background': async (req, res, u) => {
        const b = await readBody(req);
        const rid = ownRoom(res, b, u);
        if (rid === null) return;
        if (!b.png_b64) return send(res, 400, { error: 'png_b64 required' });
        const file = `${b.room || 1}.png`;
        fs.writeFileSync(path.join(BG_DIR, file), Buffer.from(b.png_b64, 'base64'));
        db.prepare('UPDATE rooms SET bg=? WHERE rooms_id_pk=?').run(file, b.room || 1);
        send(res, 200, { ok: true });
    },
    'POST /api/room/background/remove': async (req, res, u) => {
        const b = await readBody(req);
        const rid = ownRoom(res, b, u);
        if (rid === null) return;
        const r = db.prepare('SELECT bg FROM rooms WHERE rooms_id_pk=?').get(b.room || 1);
        if (r?.bg && fs.existsSync(path.join(BG_DIR, r.bg))) fs.unlinkSync(path.join(BG_DIR, r.bg));
        db.prepare("UPDATE rooms SET bg='' WHERE rooms_id_pk=?").run(b.room || 1);
        send(res, 200, { ok: true });
    },
    'POST /api/room/settings': async (req, res, u) => {
        const b = await readBody(req);
        const rid = ownRoom(res, b, u);
        if (rid === null) return;
        db.prepare('UPDATE rooms SET max_context=COALESCE(?,max_context), img_keep=COALESCE(?,img_keep) WHERE rooms_id_pk=?')
            .run(b.maxContext === undefined ? null : b.maxContext,
                b.imgKeep === undefined ? null : Math.max(0, Number(b.imgKeep) || 0), rid);
        // A lowered image cap bites now, not on the next upload.
        if (b.imgKeep !== undefined) purgeMsgImgs(rid);
        send(res, 200, { ok: true });
    },
    'POST /api/room/memsettings': async (req, res, u) => {
        // Per-chat memory *settings* are gone — rooms follow a memory profile.
        // The only per-room aspect left is which profile the room follows.
        const b = await readBody(req);
        const rid = ownRoom(res, b, u);
        if (rid === null) return;
        if (b.memProfile !== undefined) {
            const pid = Number(b.memProfile) || null;
            // Rooms may only follow profiles owned by the room owner.
            if (pid && !db.prepare('SELECT 1 FROM mem_profiles WHERE mem_profiles_id_pk=? AND users_id_fk=?').get(pid, u.users_id_pk))
                return send(res, 403, { error: 'room can only follow your own profiles' });
            db.prepare('UPDATE rooms SET mem_profiles_id_fk=? WHERE rooms_id_pk=?').run(pid, rid);
        }
        // The activity controls sit in the chat sidebar but write onto the
        // followed profile — one place defines the pass's verbosity for
        // every room sharing the preset.
        const lvlCols = { actExtract: 'extract', actState: 'state', actSweep: 'sweep', actAudit: 'audit', actArc: 'arc' };
        const set = [], args = [];
        if (b.activity !== undefined) { set.push('mem_activity=?'); args.push(b.activity ? 1 : 0); }
        for (const [k, pass] of Object.entries(lvlCols))
            if (b[k] !== undefined) { set.push(`mem_act_${pass}=?`); args.push(MEM_ACT_LEVELS[pass].includes(b[k]) ? b[k] : MEM_ACT_DEFAULT[pass]); }
        if (set.length)
            db.prepare(`UPDATE mem_profiles SET ${set.join(',')} WHERE mem_profiles_id_pk=(SELECT mem_profiles_id_fk FROM rooms WHERE rooms_id_pk=?) AND users_id_fk=?`)
                .run(...args, rid, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    'POST /api/room/chatsettings': async (req, res, u) => {
        // Which chat profile the room follows — the link is the on/off
        // switch for spontaneous speech (and future chat behavior).
        const b = await readBody(req);
        const rid = ownRoom(res, b, u);
        if (rid === null) return;
        if (b.chatProfile !== undefined) {
            const pid = Number(b.chatProfile) || null;
            // Rooms may only follow profiles owned by the room owner.
            if (pid && !db.prepare('SELECT 1 FROM chat_profiles WHERE chat_profiles_id_pk=? AND users_id_fk=?').get(pid, u.users_id_pk))
                return send(res, 403, { error: 'room can only follow your own profiles' });
            db.prepare('UPDATE rooms SET chat_profiles_id_fk=? WHERE rooms_id_pk=?').run(pid, rid);
        }
        send(res, 200, { ok: true });
    },
    'POST /api/members/talkativeness': async (req, res, u) => {
        const b = await readBody(req);
        const rid = b.room || b.id || 1;
        // Room owner sets anyone's; a member sets their own characters.
        const ownCard = b.cardId && db.prepare('SELECT 1 FROM cards WHERE cards_id_pk=? AND owner_users_id_fk=?').get(b.cardId, u.users_id_pk);
        if (!roomOwnerOnly(rid, u) && !ownCard) return send(res, 403, { error: 'room owner only' });
        db.prepare(`UPDATE room_members SET talkativeness=? WHERE cards_id_fk=? AND rooms_id_fk=?`)
            .run(Math.max(0, Math.min(100, Number(b.value) || 0)), b.cardId, rid);
        send(res, 200, { ok: true });
    },
};
