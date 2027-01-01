// Per-connection chat-completion sampling knobs — the api_profiles.sampling
// column ({requestField: value}); generate.js lifts them into reply
// requests only.
import { db } from '../db.js';

export const SAMPLING_FIELDS = new Set([
    'temperature', 'frequency_penalty', 'presence_penalty', 'repetition_penalty',
    'top_p', 'top_k', 'min_p', 'seed', 'logit_bias',
]);
const NUMERIC = new Set(['temperature', 'frequency_penalty', 'presence_penalty', 'repetition_penalty', 'top_p', 'min_p']);
const INTEGER = new Set(['top_k', 'seed']);

const num = (key, value) => {
    if (typeof value === 'boolean' || value === '' || value === null || typeof value === 'object')
        throw new Error(`${key} must be a number`);
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`${key} must be a number`);
    return n;
};
const int = (key, value) => {
    const n = num(key, value);
    if (!Number.isInteger(n)) throw new Error(`${key} must be an integer`);
    return n;
};
const logitBias = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('logit_bias must be an object');
    const out = {};
    for (const [token, bias] of Object.entries(value)) {
        if (!/^\d+$/.test(token)) throw new Error('logit_bias keys must be token ids');
        out[token] = num('logit_bias', bias);
    }
    return out;
};

/** Validate a user-provided sampling map; unknown keys and bad types fail. */
export function validateSampling(raw = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new Error('sampling must be an object');
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!SAMPLING_FIELDS.has(key)) throw new Error(`unknown sampling field: ${key}`);
        if (value === undefined || value === null || value === '') continue;
        if (key === 'logit_bias') out[key] = logitBias(value);
        else if (INTEGER.has(key)) out[key] = int(key, value);
        else if (NUMERIC.has(key)) out[key] = num(key, value);
    }
    if (out.top_k !== undefined && out.top_k < 0) throw new Error('top_k must be >= 0');
    if (out.min_p !== undefined && (out.min_p < 0 || out.min_p > 1)) throw new Error('min_p must be between 0 and 1');
    if (out.top_p !== undefined && (out.top_p < 0 || out.top_p > 1)) throw new Error('top_p must be between 0 and 1');
    if (out.temperature !== undefined && out.temperature < 0) throw new Error('temperature must be >= 0');
    if (out.repetition_penalty !== undefined && out.repetition_penalty <= 0) throw new Error('repetition_penalty must be > 0');
    if (out.seed !== undefined && out.seed < -1) throw new Error('seed must be -1 or greater');
    return out;
}

/** Stored value for one profile — tolerant of stale/corrupt JSON. */
export function storedSampling(uid, profileId) {
    try {
        const raw = db.prepare('SELECT sampling FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(profileId, uid)?.sampling;
        return validateSampling(JSON.parse(raw || '{}'));
    } catch { return {}; }
}

export function saveProfileSampling(uid, profileId, raw) {
    const sampling = validateSampling(raw);
    db.prepare('UPDATE api_profiles SET sampling=? WHERE api_profiles_id_pk=? AND users_id_fk=?')
        .run(JSON.stringify(sampling), profileId, uid);
    return sampling;
}

/** Request-ready fields for generate.js; seed -1 is the ST "random" sentinel. */
export function requestSampling(conn) {
    const sampling = storedSampling(conn?.users_id_fk, conn?.id);
    if ((sampling.seed ?? 0) < 0) delete sampling.seed;
    return sampling;
}
