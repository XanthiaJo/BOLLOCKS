// Tool settings plumbing — the per-user knobs the Tools page edits and
// the reply path reads. Scalar prefs live in users.settings; the
// entity-shaped bags are tables: search_backends, tool_cfg, tool_params,
// tool_conns (and per-connection knobs on api_profiles itself).
import { db, userSettings, setUserSetting } from '../db.js';

// Search backends — the search_backends table (ordered {name,url,key,spec?}
// rows managed on the Tools page). A spec picks the generic JSON runner;
// without one the entry is a SearXNG base url.
export function searchBackends(uid) {
    if (!uid) return [];
    return db.prepare('SELECT name,url,key,spec FROM search_backends WHERE users_id_fk=? ORDER BY ord').all(uid)
        .map(r => ({ name: r.name, url: r.url, key: r.key, ...(r.spec ? { spec: JSON.parse(r.spec) } : {}) }));
}
export function setSearchBackends(uid, list) {
    db.prepare('DELETE FROM search_backends WHERE users_id_fk=?').run(uid);
    const ins = db.prepare('INSERT INTO search_backends (users_id_fk,ord,name,url,key,spec) VALUES (?,?,?,?,?,?)');
    (Array.isArray(list) ? list : []).forEach((b, i) =>
        ins.run(uid, i, String(b?.name || ''), String(b?.url || ''), String(b?.key || ''), b?.spec ? JSON.stringify(b.spec) : ''));
}

// Invocation gate: which api_profiles may call which tool — the
// tool_conns table (one row per user+tool+profile) for built-ins AND
// custom tools (keyed by name), edited on the Tools page. toolConns
// keeps the legacy {toolName: [profileId,…]} shape for its callers.
export function toolConns(uid) {
    const m = {};
    if (!uid) return m;
    for (const r of db.prepare('SELECT tool_name AS n, api_profiles_id_fk AS p FROM tool_conns WHERE users_id_fk=? ORDER BY tool_name, api_profiles_id_fk').all(uid))
        (m[r.n] ||= []).push(r.p);
    return m;
}
export function setToolConns(uid, map) {
    db.prepare('DELETE FROM tool_conns WHERE users_id_fk=?').run(uid);
    const ins = db.prepare('INSERT OR IGNORE INTO tool_conns (users_id_fk,tool_name,api_profiles_id_fk) VALUES (?,?,?)');
    for (const [name, ids] of Object.entries(map || {}))
        if (Array.isArray(ids)) for (const id of ids) ins.run(uid, name, id);
}

// Tool call style per connection — the api_profiles.tool_direct flag.
// A flagged connection gets the real function defs in the request's
// tools field (the model emits e.g. github({…}) directly — one hop, no
// envelope); unflagged ones get the single use_tool catalog def. Direct
// suits models trained on native tool calls and small models that fumble
// the envelope; catalog keeps schemas out of every prompt.
export function toolDirect(uid) {
    if (!uid) return [];
    return db.prepare('SELECT api_profiles_id_pk AS p FROM api_profiles WHERE users_id_fk=? AND tool_direct=1').all(uid).map(r => r.p);
}
export function setToolDirect(uid, pids) {
    db.prepare('UPDATE api_profiles SET tool_direct=0 WHERE users_id_fk=?').run(uid);
    const on = db.prepare('UPDATE api_profiles SET tool_direct=1 WHERE api_profiles_id_pk=? AND users_id_fk=?');
    for (const p of Array.isArray(pids) ? pids : []) on.run(p, uid);
}
export function isToolDirect(conn) {
    if (conn?.tool_direct !== undefined) return !!conn.tool_direct;
    return !!(conn?.users_id_fk && conn?.api_profiles_id_pk
        && db.prepare('SELECT tool_direct FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?')
            .get(conn.api_profiles_id_pk, conn.users_id_fk)?.tool_direct);
}

// Per-user parameter overrides for built-in tools — the tool_params
// table as {toolName: [{name,type,required,description}]}. Names are
// locked — run() destructures them — so overrides only retune
// type/required/description.
export function paramOverrides(uid) {
    const m = {};
    if (!uid) return m;
    for (const r of db.prepare('SELECT tool_name AS t, param_name AS n, type, required, description FROM tool_params WHERE users_id_fk=? ORDER BY tool_name, ord').all(uid))
        (m[r.t] ||= []).push({ name: r.n, type: r.type, required: !!r.required, description: r.description });
    return m;
}
export function setParamOverrides(uid, map) {
    db.prepare('DELETE FROM tool_params WHERE users_id_fk=?').run(uid);
    const ins = db.prepare('INSERT OR REPLACE INTO tool_params (users_id_fk,tool_name,param_name,ord,type,required,description) VALUES (?,?,?,?,?,?,?)');
    for (const [tool, params] of Object.entries(map || {}))
        if (Array.isArray(params))
            params.forEach((p, i) => p?.name && ins.run(uid, tool, String(p.name), i,
                String(p.type || 'string'), p.required ? 1 : 0, String(p.description || '')));
}

// The built-in tool-use instruction (the `tool_use` prompt block's body
// when tools are enabled). One source of truth: generate.js falls back to
// it and the Tools page shows it as the override box's placeholder.
export const TOOL_USE_DEFAULT = 'You have tools: real functions for searching, fetching, looking things up, checking what has been said or remembered, and acting. They are capabilities you use on your own judgement, not extras you touch only when someone explicitly asks. Decide for each reply whether it needs information or an action beyond your own reasoning. Call a tool when the answer depends on current, external, private, or previously stored information; when someone asks you to find, check, search, verify, fetch, change, or do something; or when the task needs an action you cannot take by talking alone. Do not call a tool just because one exists — call the one that supplies what the task needs, and leave tools alone for ordinary conversation. Chat history and memories provide context, but they do not replace fetching information that may have changed, and a request to use a function is never optional: call it even if you believe you already know the answer. Your available functions are listed after this instruction — that list is the whole of what exists, so check it before claiming a request cannot be served. Call the use_tool function {name, describe:true} for a function\'s parameter schema when you need it, then {name, arguments} to run it. Emit the actual function call — describing or narrating a call in your reply text does not run it. When a tool is needed, make the call before answering and keep calling until the task is complete or a genuine limitation stops you. If no available tool covers the request, say so. Never pretend to have used a tool, never invent a result, and never state information a function would fetch without calling it first.';

// The direct-mode default — same rules as TOOL_USE_DEFAULT, but the
// real defs ride the request so there's no describe hop or envelope.
export const TOOL_USE_DIRECT = 'You have tools: real functions for searching, fetching, looking things up, checking what has been said or remembered, and acting. They are capabilities you use on your own judgement, not extras you touch only when someone explicitly asks. Decide for each reply whether it needs information or an action beyond your own reasoning. Call a tool when the answer depends on current, external, private, or previously stored information; when someone asks you to find, check, search, verify, fetch, change, or do something; or when the task needs an action you cannot take by talking alone. Do not call a tool just because one exists — call the one that supplies what the task needs, and leave tools alone for ordinary conversation. Chat history and memories provide context, but they do not replace fetching information that may have changed, and a request to use a function is never optional: call it even if you believe you already know the answer. Your available functions are provided with this request as callable function definitions — that set is the whole of what exists, so check it before claiming a request cannot be served. Call a function by emitting its tool call — describing or narrating a call in your reply text does not run it. When a tool is needed, make the call before answering and keep calling until the task is complete or a genuine limitation stops you. If no available tool covers the request, say so. Never pretend to have used a tool, never invent a result, and never state information a function would fetch without calling it first.';

// Optional per-user replacement for the built-in tool-use instruction.
// Blank means generate.js uses TOOL_USE_DEFAULT (or TOOL_USE_DIRECT on
// direct connections — a stored prompt replaces either).
export function toolSystemPrompt(uid) {
    return String(userSettings(uid).tool_system_prompt || '');
}
export function setToolSystemPrompt(uid, prompt) {
    setUserSetting(uid, 'tool_system_prompt', String(prompt || '').slice(0, 12000));
}

// Fallback instruction when a processor profile is picked but no custom
// prompt is written.
export const PROC_DEFAULT = 'Distill this tool output for the calling AI — keep the facts that answer the call, preserving specifics (dates, times, names, numbers, urls); drop boilerplate, navigation and unrelated sections. Prefer a compact list over tables.';

// Per-tool processor config for built-in tools — the tool_cfg table as
// {toolName: {proc_profile_id, proc_prompt, proc_append}} — a cheap model
// distills the raw tool result before the calling AI sees it.
export function toolCfg(uid) {
    const m = {};
    if (!uid) return m;
    for (const r of db.prepare('SELECT tool_name AS t, proc_api_profiles_id_fk AS p, proc_prompt, proc_append FROM tool_cfg WHERE users_id_fk=?').all(uid))
        m[r.t] = { proc_profile_id: r.p, proc_prompt: r.proc_prompt, proc_append: !!r.proc_append };
    return m;
}
export function setToolCfg(uid, map) {
    db.prepare('DELETE FROM tool_cfg WHERE users_id_fk=?').run(uid);
    const owns = db.prepare('SELECT 1 FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?');
    const ins = db.prepare('INSERT OR REPLACE INTO tool_cfg (users_id_fk,tool_name,proc_api_profiles_id_fk,proc_prompt,proc_append) VALUES (?,?,?,?,?)');
    for (const [name, c] of Object.entries(map || {}))
        if (c && typeof c === 'object')
            ins.run(uid, name,
                c.proc_profile_id && owns.get(c.proc_profile_id, uid) ? c.proc_profile_id : null,
                String(c.proc_prompt || ''), c.proc_append ? 1 : 0);
}

// Reply-loop tool budget — users.settings.tool_max_hops controls how many
// tool-result rounds one reply may execute before the forced no-tools wrap-up.
export const DEFAULT_TOOL_MAX_HOPS = 5;
export const TOOL_MAX_HOPS_LIMIT = 20;
export function validateToolMaxHops(raw) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > TOOL_MAX_HOPS_LIMIT)
        throw new Error(`tool hop count must be an integer from 1 to ${TOOL_MAX_HOPS_LIMIT}`);
    return n;
}
export function toolMaxHops(uid) {
    try { return validateToolMaxHops(userSettings(uid).tool_max_hops ?? DEFAULT_TOOL_MAX_HOPS); }
    catch { return DEFAULT_TOOL_MAX_HOPS; }
}
export function setToolMaxHops(uid, hops) {
    setUserSetting(uid, 'tool_max_hops', validateToolMaxHops(hops));
}

const OVR_TYPES = ['string', 'number', 'integer', 'boolean'];
// Merge a stored override onto a built-in def's parameter schema. Params the
// override doesn't mention keep their base type/required; names not in the
// base schema are ignored (they'd be dead args anyway).
export function withParamOverride(def, params) {
    if (!Array.isArray(params) || !params.length || !def?.function) return def;
    const base = def.function.parameters || {};
    const ov = new Map(params.map(p => [p?.name, p]));
    const properties = {}, required = [];
    for (const [n, b] of Object.entries(base.properties || {})) {
        const o = ov.get(n), prop = { ...b };
        if (o) {
            if (OVR_TYPES.includes(o.type)) prop.type = o.type;
            if (o.description) prop.description = String(o.description); else delete prop.description;
            if (o.required) required.push(n);
        } else if ((base.required || []).includes(n)) required.push(n);
        properties[n] = prop;
    }
    return { type: 'function', function: { ...def.function, parameters: { type: 'object', properties, required } } };
}
