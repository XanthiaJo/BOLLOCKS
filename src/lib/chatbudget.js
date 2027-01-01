// Per-connection chat-reply budgets — the api_profiles.chat column
// ({context, response, thinking}) — what a chat reply through that
// connection may ask for. The connection's Token ceilings
// (context_size/max_response) still cap everything in llmFetch; an unset
// budget simply rides the ceiling.
import { db } from '../db.js';

export const CHAT_BUDGET_FIELDS = new Set(['context', 'response', 'thinking']);

const int = (key, value) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${key} must be a non-negative integer`);
    return n;
};

/** Validate a user-provided chat-budget map; unknown keys and bad types fail. */
export function validateChatBudget(raw = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new Error('chat budget must be an object');
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!CHAT_BUDGET_FIELDS.has(key)) throw new Error(`unknown chat budget field: ${key}`);
        if (value === undefined || value === null || value === '') continue;
        out[key] = int(key, value);
    }
    return out;
}

/** Stored value for one profile — tolerant of stale/corrupt JSON. */
export function chatBudget(uid, profileId) {
    try {
        const raw = db.prepare('SELECT chat FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(profileId, uid)?.chat;
        return validateChatBudget(JSON.parse(raw || '{}'));
    } catch { return {}; }
}

export function saveChatBudget(uid, profileId, raw) {
    const budget = validateChatBudget(raw);
    db.prepare('UPDATE api_profiles SET chat=? WHERE api_profiles_id_pk=? AND users_id_fk=?')
        .run(JSON.stringify(budget), profileId, uid);
    return budget;
}
