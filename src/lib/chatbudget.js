// Per-connection chat-reply budgets. Stored in users.settings.conn_chat
// as {profileId: {context, response, thinking}} — what a chat reply
// through that connection may ask for. The connection's Token ceilings
// (context_size/max_response) still cap everything in llmFetch; an unset
// budget simply rides the ceiling.
import { userSettings, setUserSetting } from '../db.js';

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

export function connChatBudgets(uid) {
    const map = userSettings(uid).conn_chat;
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
}

/** Stored value for one profile — tolerant of stale/corrupt settings. */
export function chatBudget(uid, profileId) {
    try { return validateChatBudget(connChatBudgets(uid)[String(profileId)] || {}); }
    catch { return {}; }
}

export function saveChatBudget(uid, profileId, raw) {
    const budget = validateChatBudget(raw);
    const map = { ...connChatBudgets(uid) };
    if (Object.keys(budget).length) map[String(profileId)] = budget;
    else delete map[String(profileId)];
    setUserSetting(uid, 'conn_chat', map);
    return budget;
}

export function deleteChatBudget(uid, profileId) {
    const map = { ...connChatBudgets(uid) };
    delete map[String(profileId)];
    setUserSetting(uid, 'conn_chat', map);
}
