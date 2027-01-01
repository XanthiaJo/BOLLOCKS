// Character card routes: CRUD, ST import, avatar upload/serve.
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, LIVE_MEMS, TRIG_SQL, ACP_JOIN, ACP_COLS } from '../db.js';
import { send, readBody, bodyId, qparams, csvList } from '../lib/util.js';
import { extractCardJson, normalizeCard } from '../lib/pngcard.js';
import { CARDS_DIR } from '../lib/files.js';
import { deleteCardCascade } from '../lib/cascade.js';

export default {
    'POST /api/cards/avatar': async (req, res, u) => {
        const b = await readBody(req);
        const id = bodyId(b);
        const card = db.prepare('SELECT owner_users_id_fk,avatar FROM cards WHERE cards_id_pk=?').get(id);
        if (!card || card.owner_users_id_fk !== u.users_id_pk) return send(res, 403, { error: 'not your card' });
        if (b.del) {
            if (card.avatar) { try { fs.unlinkSync(path.join(CARDS_DIR, path.basename(card.avatar))); } catch { } }
            db.prepare('UPDATE cards SET avatar=? WHERE cards_id_pk=?').run('', id);
            return send(res, 200, { ok: true, avatar: '' });
        }
        const file = `cards/${id}.png`;
        fs.writeFileSync(path.join(CARDS_DIR, `${id}.png`), Buffer.from(b.png_b64, 'base64'));
        db.prepare('UPDATE cards SET avatar=? WHERE cards_id_pk=?').run(file, id);
        send(res, 200, { ok: true, avatar: file });
    },
    'GET /api/cards': async (req, res, u) => {
        // Own cards + cards in rooms shared with the caller — a non-owner
        // shouldn't even know other characters exist.
        const cards = db.prepare(`SELECT c.*, c.cards_id_pk AS id, u.handle owner, ${ACP_COLS} FROM cards c
            LEFT JOIN users u ON u.users_id_pk=c.owner_users_id_fk
            ${ACP_JOIN}
            WHERE c.owner_users_id_fk = ? OR c.cards_id_pk IN (
                SELECT r2.cards_id_fk FROM room_members r2
                JOIN room_members re ON re.rooms_id_fk = r2.rooms_id_fk
                JOIN cards cc ON cc.cards_id_pk=re.cards_id_fk AND cc.owner_users_id_fk = ?
            ) OR (c.is_persona=1 AND c.owner_users_id_fk IN (
                SELECT c3.owner_users_id_fk FROM room_members r3 JOIN cards c3 ON c3.cards_id_pk=r3.cards_id_fk
                JOIN room_members re2 ON re2.rooms_id_fk = r3.rooms_id_fk
                JOIN cards cc2 ON cc2.cards_id_pk=re2.cards_id_fk AND cc2.owner_users_id_fk = ?
                WHERE c3.owner_users_id_fk IS NOT NULL
            )) ORDER BY c.name`).all(u.users_id_pk, u.users_id_pk, u.users_id_pk);
        send(res, 200, { cards });
    },
    'POST /api/cards': async (req, res, u) => {
        const b = await readBody(req);
        if (!b.name) return send(res, 400, { error: 'name required' });
        const list = v => JSON.stringify(csvList(v));
        const id = db.prepare(`INSERT INTO cards (owner_users_id_fk,name,description,personality,scenario,first_message,
            mes_example,system_prompt,post_history_instructions,tags,nicknames,creator,api_profiles_id_fk)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .run(u.users_id_pk, b.name, b.description || '', b.personality || '', b.scenario || '', b.first_message || '',
                b.mes_example || '', b.system_prompt || '', b.post_history_instructions || '',
                list(b.tags), list(b.nicknames),
                b.creator || '', b.acp_command ? null : b.profileId || null).lastInsertRowid;
        if (b.acp_command)
            db.prepare('INSERT INTO card_acp (cards_id_fk,command,cwd,perms) VALUES (?,?,?,?)')
                .run(id, b.acp_command, b.acp_cwd || '', ['ask','auto'].includes(b.acp_perms) ? b.acp_perms : 'ask');
        send(res, 200, { id });
    },
    // Import a SillyTavern card: {png_b64} for PNG cards, {card} for JSON.
    'POST /api/cards/import': async (req, res, u) => {
        const b = await readBody(req);
        let raw = null;
        let avatarPath = '';
        if (b.png_b64) {
            const png = Buffer.from(b.png_b64, 'base64');
            raw = extractCardJson(png);
            if (!raw) return send(res, 400, { error: 'no character data in PNG' });
            const dir = CARDS_DIR;
            fs.mkdirSync(dir, { recursive: true });
            avatarPath = `cards/import-${Date.now()}.png`;
            fs.writeFileSync(path.join(dir, path.basename(avatarPath)), png);
        } else if (b.card) {
            raw = typeof b.card === 'string' ? JSON.parse(b.card) : b.card;
        }
        if (!raw) return send(res, 400, { error: 'no card data supplied' });
        const c = normalizeCard(raw);
        const id = db.prepare(`INSERT INTO cards (owner_users_id_fk,name,description,personality,scenario,first_message,mes_example,
            system_prompt,post_history_instructions,alternate_greetings,tags,creator,creatorcomment,character_version,avatar,card_json)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .run(u.users_id_pk, c.name, c.description, c.personality, c.scenario, c.first_mes, c.mes_example,
                c.system_prompt, c.post_history_instructions, JSON.stringify(c.alternate_greetings),
                JSON.stringify(c.tags), c.creator, c.creatorcomment, c.character_version, avatarPath,
                JSON.stringify(raw)).lastInsertRowid;
        send(res, 200, { id, name: c.name });
    },
    // Read-only "where does this character appear" — memories, lorebook
    // entries, arcs, and room seats that reference the card's name. Name
    // matching is normalized (case + non-alphanumerics stripped) so
    // 'SirRackington' finds 'Sir Rackington' content and 'Rackington' keys.
    'GET /api/cards/refs': async (req, res, u) => {
        const id = Number(qparams(req).get('id'));
        // Same visibility rule as GET /api/cards — own, shared-room, or a
        // shared-room member's persona.
        const card = db.prepare(`SELECT name FROM cards c WHERE c.cards_id_pk=? AND (
            c.owner_users_id_fk = ? OR c.cards_id_pk IN (
                SELECT r2.cards_id_fk FROM room_members r2
                JOIN room_members re ON re.rooms_id_fk = r2.rooms_id_fk
                JOIN cards cc ON cc.cards_id_pk=re.cards_id_fk AND cc.owner_users_id_fk = ?
            ) OR (c.is_persona=1 AND c.owner_users_id_fk IN (
                SELECT c3.owner_users_id_fk FROM room_members r3 JOIN cards c3 ON c3.cards_id_pk=r3.cards_id_fk
                JOIN room_members re2 ON re2.rooms_id_fk = r3.rooms_id_fk
                JOIN cards cc2 ON cc2.cards_id_pk=re2.cards_id_fk AND cc2.owner_users_id_fk = ?
                WHERE c3.owner_users_id_fk IS NOT NULL
            )))`).get(id, u.users_id_pk, u.users_id_pk, u.users_id_pk);
        if (!card) return send(res, 404, { error: 'no card' });
        const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const needle = norm(card.name);
        const hits = s => norm(s).includes(needle);
        const hitsKey = s => { const k = norm(s); return k && (k.includes(needle) || needle.includes(k)); };

        // Rooms the caller sits in — refs never leak rooms they can't see.
        const mrooms = db.prepare(`SELECT rm.rooms_id_fk r FROM room_members rm
            JOIN cards c ON c.cards_id_pk=rm.cards_id_fk WHERE c.owner_users_id_fk=?
            UNION SELECT rooms_id_pk r FROM rooms WHERE owner_users_id_fk=?`)
            .all(u.users_id_pk, u.users_id_pk).map(x => x.r);
        const inRooms = mrooms.length ? `(${mrooms.join(',')})` : '(NULL)';

        const rooms = db.prepare(`SELECT r.rooms_id_pk id, r.name FROM rooms r
            JOIN room_members m ON m.rooms_id_fk=r.rooms_id_pk
            WHERE m.cards_id_fk=? AND r.rooms_id_pk IN ${inRooms}`).all(id);

        const TRIGS = TRIG_SQL('m.');
        const memories = db.prepare(`SELECT m.memories_id_pk id, m.type, m.origin, m.state_key, m.content,
                r.rooms_id_pk room_id, r.name room, mc.cards_id_fk scoped, ${TRIGS} triggers
            FROM memories m
            JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
            JOIN rooms r ON r.rooms_id_pk=rm.rooms_id_fk
            LEFT JOIN memory_cards mc ON mc.memories_id_fk=m.memories_id_pk
            WHERE rm.rooms_id_fk IN ${inRooms} AND ${LIVE_MEMS('m.')}`)
            .all()
            .filter(m => m.scoped === id || hits(m.content) || hits(m.state_key) ||
                (m.triggers || '').split(',').some(hitsKey));

        const entries = db.prepare(`SELECT DISTINCT e.world_entries_id_pk id, e.comment, e.content, e.constant, e.enabled,
                wb.world_books_id_pk book_id, wb.name book
            FROM world_entries e
            JOIN book_entries be ON be.world_entries_id_fk=e.world_entries_id_pk
            JOIN world_books wb ON wb.world_books_id_pk=be.world_books_id_fk
            WHERE wb.owner_users_id_fk=? OR wb.world_books_id_pk IN
                (SELECT world_books_id_fk FROM room_books WHERE rooms_id_fk IN ${inRooms})`)
            .all(u.users_id_pk)
            .map(e => ({ ...e, keys: db.prepare('SELECT word FROM world_entry_keys WHERE world_entries_id_fk=?').all(e.id).map(k => k.word) }))
            .filter(e => hits(e.content) || hits(e.comment) || e.keys.some(hitsKey));

        const arcs = db.prepare(`SELECT a.room_arcs_id_pk id, a.title, a.status, r.name room
            FROM room_arcs a JOIN rooms r ON r.rooms_id_pk=a.rooms_id_fk
            WHERE a.rooms_id_fk IN ${inRooms}`).all().filter(a => hits(a.title));

        send(res, 200, { rooms, memories, entries, arcs });
    },
    // Card avatar image.
    'GET /api/avatar': (req, res) => {
        const id = Number(qparams(req).get('id'));
        const c = db.prepare('SELECT avatar,name FROM cards WHERE cards_id_pk=?').get(id);
        const file = c?.avatar && path.join(DATA_DIR, c.avatar);
        // private (cookie-authed content — browser cache only) + moderate
        // max-age: avatars were refetched per member on every room load, a
        // whole request class multiplied by tunnel latency. Uploads bust it
        // via the client's &t= param; stale worst case is an hour.
        const CC = 'private, max-age=3600';
        if (!c || !c.avatar || !fs.existsSync(file)) {
            const ch = (c?.name || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 1).toUpperCase() || '?';
            const hue = [...(c?.name || '')].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 360;
            res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': CC });
            return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" fill="hsl(${hue},40%,30%)"/><text x="36" y="47" font-family="system-ui" font-size="34" fill="#ddd" text-anchor="middle">${ch}</text></svg>`);
        }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': CC });
        fs.createReadStream(file).pipe(res);
    },
    'POST /api/cards/update': async (req, res, u) => {
        const b = await readBody(req);
        // profileId tri-state: undefined = keep current pin, null = unpin,
        // number = pin. (COALESCE can't express this — NULL is a real value.)
        const id = bodyId(b);
        const pin = b.profileId !== undefined ? b.profileId
            : db.prepare('SELECT api_profiles_id_fk AS p FROM cards WHERE cards_id_pk=?').get(id)?.p ?? null;
        // ACP tri-state: non-empty command upserts the subtype row (and the
        // card is an agent — a conn pin is dead, so it's cleared), '' removes
        // the row, undefined leaves it (cwd/perms still patch a live row).
        const isAcp = b.acp_command !== undefined ? !!b.acp_command
            : !!db.prepare('SELECT 1 FROM card_acp WHERE cards_id_fk=?').get(id);
        db.prepare(`UPDATE cards SET name=COALESCE(?,name), description=COALESCE(?,description),
            personality=COALESCE(?,personality), scenario=COALESCE(?,scenario),
            first_message=COALESCE(?,first_message), mes_example=COALESCE(?,mes_example),
            system_prompt=COALESCE(?,system_prompt), post_history_instructions=COALESCE(?,post_history_instructions),
            tags=COALESCE(?,tags), nicknames=COALESCE(?,nicknames), creator=COALESCE(?,creator), api_profiles_id_fk=?
            WHERE cards_id_pk=? AND owner_users_id_fk=?`)
            .run(b.name ?? null, b.description ?? null, b.personality ?? null, b.scenario ?? null, b.first_message ?? null, b.mes_example ?? null,
                b.system_prompt ?? null, b.post_history_instructions ?? null,
                b.tags !== undefined ? JSON.stringify(csvList(b.tags)) : null,
                b.nicknames !== undefined ? JSON.stringify(csvList(b.nicknames)) : null,
                b.creator ?? null, isAcp ? null : pin,
                id, u.users_id_pk);
        if (b.acp_command) {
            const perms = b.acp_perms && ['ask','auto'].includes(b.acp_perms) ? b.acp_perms : null;
            db.prepare(`INSERT INTO card_acp (cards_id_fk,command,cwd,perms) VALUES (?,?,?,?)
                ON CONFLICT(cards_id_fk) DO UPDATE SET command=excluded.command,
                cwd=COALESCE(?,cwd), perms=COALESCE(?,perms)`)
                .run(id, b.acp_command, b.acp_cwd || '', perms || 'ask', b.acp_cwd ?? null, perms);
        } else if (b.acp_command === '') {
            db.prepare('DELETE FROM card_acp WHERE cards_id_fk=?').run(id);
        } else if (b.acp_cwd !== undefined || b.acp_perms !== undefined) {
            db.prepare(`UPDATE card_acp SET cwd=COALESCE(?,cwd), perms=COALESCE(?,perms)
                WHERE cards_id_fk=?`)
                .run(b.acp_cwd ?? null,
                    b.acp_perms && ['ask','auto'].includes(b.acp_perms) ? b.acp_perms : null, id);
        }
        send(res, 200, { ok: true });
    },
    'POST /api/cards/delete': async (req, res, u) => {
        const b = await readBody(req);
        const id = bodyId(b);
        if (db.prepare('SELECT 1 FROM cards WHERE cards_id_pk=? AND owner_users_id_fk=?').get(id, u.users_id_pk))
            deleteCardCascade(id);
        send(res, 200, { ok: true });
    },
};
