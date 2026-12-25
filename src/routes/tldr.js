// Catch-up recap subscriptions — per-user, per-room. The row carries the
// connection, length preset and watermark; src/tldr.js does the work.
import { db } from '../db.js';
import { send, readBody } from '../lib/util.js';
import { roomMember } from '../lib/access.js';
import { TLDR_LEN } from '../tldr.js';

export default {
    'GET /api/tldr': (req, res, u) => {
        // Rooms the user sits in (owner or has a card there) + their subs.
        const rooms = db.prepare(`SELECT DISTINCT r.rooms_id_pk AS id, r.name FROM rooms r
            LEFT JOIN room_members rm ON rm.rooms_id_fk=r.rooms_id_pk
            LEFT JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
            WHERE r.owner_users_id_fk=? OR c.owner_users_id_fk=? ORDER BY r.name`)
            .all(u.users_id_pk, u.users_id_pk);
        const subs = db.prepare('SELECT rooms_id_fk AS room, api_profiles_id_fk AS profileId, len, max_tokens AS maxTokens, min_msgs AS minMsgs FROM user_tldr WHERE users_id_fk=?')
            .all(u.users_id_pk);
        send(res, 200, { rooms, subs, lengths: Object.keys(TLDR_LEN) });
    },
    'POST /api/tldr': async (req, res, u) => {
        const b = await readBody(req);
        const roomId = Number(b.room);
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const profileId = Number(b.profileId) || null;
        if (profileId) {
            const p = db.prepare('SELECT users_id_fk FROM api_profiles WHERE api_profiles_id_pk=?').get(profileId);
            if (!p || p.users_id_fk !== u.users_id_pk) return send(res, 403, { error: 'not your profile' });
        }
        const len = TLDR_LEN[b.len] ? b.len : 'short';
        const maxTokens = Math.max(0, Math.floor(Number(b.maxTokens) || 0)); // 0 = no cap
        const minMsgs = Math.max(1, Math.floor(Number(b.minMsgs) || 6));
        // New subs start caught-up: the watermark lands at the latest
        // message so only FUTURE traffic recaps, never history. An update
        // keeps the existing watermark.
        db.prepare(`INSERT INTO user_tldr (users_id_fk,rooms_id_fk,api_profiles_id_fk,len,max_tokens,min_msgs,last_tldr_messages_id_fk)
            VALUES (?,?,?,?,?,?,(SELECT COALESCE(MAX(messages_id_pk),0) FROM messages WHERE rooms_id_fk=?))
            ON CONFLICT (users_id_fk,rooms_id_fk)
            DO UPDATE SET api_profiles_id_fk=excluded.api_profiles_id_fk, len=excluded.len, max_tokens=excluded.max_tokens, min_msgs=excluded.min_msgs`)
            .run(u.users_id_pk, roomId, profileId, len, maxTokens, minMsgs, roomId);
        send(res, 200, { ok: true });
    },
    'POST /api/tldr/delete': async (req, res, u) => {
        const b = await readBody(req);
        db.prepare('DELETE FROM user_tldr WHERE users_id_fk=? AND rooms_id_fk=?').run(u.users_id_pk, Number(b.room));
        send(res, 200, { ok: true });
    },
};
