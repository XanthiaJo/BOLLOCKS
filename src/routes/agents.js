// Agent routes — the Agents page (#500): lists the caller's acp_command
// cards with their live session state, and wakes or stops sessions.
// Card CRUD itself stays on /api/cards — this surface is the
// process-management view, not another editor.
import { db, ACP_JOIN, ACP_COLS } from '../db.js';
import { send, readBody } from '../lib/util.js';
import { isAdmin } from '../lib/access.js';
import { acpSessions, wakeAgent, killSession } from '../lib/acp.js';

// Caller's agent cards: own always; admins see everyone's.
const agentCards = u => db.prepare(`SELECT c.*, c.cards_id_pk AS id, u.handle owner, ${ACP_COLS} FROM cards c
    ${ACP_JOIN}
    LEFT JOIN users u ON u.users_id_pk=c.owner_users_id_fk
    WHERE ca.cards_id_fk IS NOT NULL AND (c.owner_users_id_fk=? OR ?=1)
    ORDER BY c.name`).all(u.users_id_pk, isAdmin(u) ? 1 : 0);

export default {
    'GET /api/agents': async (req, res, u) => {
        const sessions = acpSessions();
        const agents = agentCards(u).map(c => ({
            id: c.id, name: c.name, avatar: c.avatar, owner: c.owner,
            description: c.description, personality: c.personality,
            system_prompt: c.system_prompt, post_history_instructions: c.post_history_instructions,
            acp_command: c.acp_command,
            acp_cwd: c.acp_cwd, acp_perms: c.acp_perms,
            rooms: db.prepare(`SELECT r.rooms_id_pk AS id, r.name FROM room_members rm
                JOIN rooms r ON r.rooms_id_pk=rm.rooms_id_fk WHERE rm.cards_id_fk=?`).all(c.id),
            sessions: sessions.filter(s => s.cardId === c.id),
        }));
        send(res, 200, { agents });
    },
    'POST /api/agents/session': async (req, res, u) => {
        const b = await readBody(req);
        const card = db.prepare(`SELECT c.*, ${ACP_COLS} FROM cards c ${ACP_JOIN} WHERE c.cards_id_pk=?`).get(b.cardId);
        if (!card || (card.owner_users_id_fk !== u.users_id_pk && !isAdmin(u)))
            return send(res, 403, { error: 'not your agent' });
        if (b.action === 'wake') {
            if (!b.room) return send(res, 400, { error: 'room required' });
            if (!db.prepare('SELECT 1 FROM room_members WHERE rooms_id_fk=? AND cards_id_fk=?').get(b.room, b.cardId))
                return send(res, 400, { error: 'agent is not in that room' });
            const s = await wakeAgent(b.room, card);
            return send(res, 200, { ok: true, sessionId: s.sessionId });
        }
        if (b.action === 'stop') {
            killSession(b.room, b.cardId);
            return send(res, 200, { ok: true });
        }
        send(res, 400, { error: 'action must be wake or stop' });
    },
};
