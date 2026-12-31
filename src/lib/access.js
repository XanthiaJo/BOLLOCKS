// Permission helpers shared by route handlers.
import { db } from '../db.js';
import { send, bodyId } from './util.js';

export const roomOwner = id => db.prepare('SELECT owner_users_id_fk AS o FROM rooms WHERE rooms_id_pk=?').get(id)?.o;
export const roomOwnerOnly = (roomId, u) => roomOwner(roomId) === u.users_id_pk;
// The room id a route body carries (`room`/`id`/the generic alias, default
// 1) gated on u owning it — 403s and returns null when they don't, so
// callers do `const rid = ownRoom(res, b, u); if (rid === null) return;`.
export const ownRoom = (res, b, u) => {
    const rid = b.room || bodyId(b) || 1;
    return roomOwnerOnly(rid, u) ? rid : (send(res, 403, { error: 'room owner only' }), null);
};
// u sits in the room (any of their cards is seated) or owns it.
export const roomMember = (roomId, u) => !!u && (roomOwnerOnly(roomId, u) ||
    !!db.prepare(`SELECT 1 FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
        WHERE rm.rooms_id_fk=? AND c.owner_users_id_fk=?`)
        .get(roomId, u.users_id_pk));
// Read-side monitor access — members plus shell-scoped auth (the
// x-bollocks-shell key and /api/shell/login tokens carry u.shell), so
// the desktop shell can watch any room without being seated. A plain
// admin web login is NOT a monitor — it sees only its own rooms (#498).
export const roomViewer = (roomId, u) => roomMember(roomId, u) || !!u?.shell;
// Memory lives in at least one room u sits in.
export const memoryShared = (id, u) => db.prepare('SELECT rooms_id_fk AS r FROM room_memories WHERE memories_id_fk=?')
    .all(id).some(x => roomMember(x.r, u));
// Site admins carry users.admin=1 (the first registered user is backfilled
// as admin). Rows from before the column existed fall back to first-user.
export const isAdmin = u =>
    !!u && (u.admin !== undefined && u.admin !== null
        ? !!u.admin
        : u.users_id_pk === db.prepare('SELECT MIN(users_id_pk) m FROM users').get().m);
// Entry is in a book u owns, or attached to no book at all.
export const worldEntryOk = (id, u) => !!u && (!db.prepare('SELECT 1 FROM book_entries WHERE world_entries_id_fk=?').get(id) ||
    !!db.prepare(`SELECT 1 FROM book_entries be JOIN world_books wb ON wb.world_books_id_pk=be.world_books_id_fk
        WHERE be.world_entries_id_fk=? AND wb.owner_users_id_fk=?`).get(id, u.users_id_pk));
// The api_profiles row belongs to u — gate for bindings and tool writes.
export const ownsProfile = (uid, pid) =>
    !!db.prepare('SELECT 1 FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(pid, uid);
