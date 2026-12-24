// Tool functions offered to tool-capable models on the reply path.
// The owner binds a tool to the connections that may call it on the
// Tools page — users.settings.tool_conns is {toolName: [api_profile
// ids]}; extraction/state/sweep calls never see tools.
//
// web_search backends, first hit wins on error/empty:
//   1. the connection owner's search_backends (users.settings — managed
//      on the Tools page; an entry's spec selects the generic JSON
//      runner, else api_url sniffs: tavily.com → keyed POST,
//      search.brave.com → keyed GET, anything else → SearXNG base url)
//   2. BOLLOCKS_TAVILY_KEY env
//   3. BOLLOCKS_SEARX_URL env
import { db, userSettings, setUserSetting } from '../db.js';
import { llmCall } from './llm.js';

const SEARX_URL = (process.env.BOLLOCKS_SEARX_URL || '').replace(/\/$/, '');
const TAVILY_KEY = process.env.BOLLOCKS_TAVILY_KEY || '';
const MAX_RESULTS = 5;

// Tavily — keyed search API built for agents.
async function tavily(query, key = TAVILY_KEY) {
    const r = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: key, query, max_results: MAX_RESULTS }),
        signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`tavily ${r.status}`);
    const d = await r.json();
    return (d.results || []).map(x => `${x.title} — ${x.content || ''} (${x.url})`);
}

// Brave — keyed GET, X-Subscription-Token header + a nested results path.
async function brave(query, key = '') {
    const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${MAX_RESULTS}`,
        { headers: { 'X-Subscription-Token': key, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`brave ${r.status}`);
    const d = await r.json();
    return (d.web?.results || []).slice(0, MAX_RESULTS)
        .map(x => `${x.title} — ${x.description || ''} (${x.url})`);
}

// SearXNG instance at `base` — needs formats:[json] in its settings.yml.
async function searx(query, base = SEARX_URL) {
    const r = await fetch(`${base.replace(/\/$/, '')}/search?q=${encodeURIComponent(query)}&format=json`,
        { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`searxng ${r.status}`);
    const d = await r.json();
    return (d.results || []).slice(0, MAX_RESULTS)
        .map(x => `${x.title} — ${x.content || ''} (${x.url})`);
}

// A backend entry may carry a `spec` instead of matching a known host —
// config, not code, so any JSON search API works without an adapter:
//   url    — the template: {{query}}, {{count}} and {{key}} placeholders
//            are filled per call
//   spec   — { header, param, results, title, desc, link }
//            header/param send the entry's key under a header name or a
//            query-param name (either, neither, or both); results is the
//            dotted path to the response's result array; title/desc/link
//            name the per-item fields (defaults shown).
async function jsonBackend(p, query) {
    const s = p.spec;
    let url = (p.url || '')
        .replaceAll('{{query}}', encodeURIComponent(query))
        .replaceAll('{{count}}', String(MAX_RESULTS))
        .replaceAll('{{key}}', encodeURIComponent(p.key || ''));
    if (s.param) url += `${url.includes('?') ? '&' : '?'}${s.param}=${encodeURIComponent(p.key || '')}`;
    const r = await fetch(url, {
        headers: s.header ? { [s.header]: p.key || '' } : {},
        signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`${p.name || 'backend'} ${r.status}`);
    const d = await r.json();
    const items = s.results.split('.').reduce((o, k) => o?.[k], d);
    if (!Array.isArray(items)) return [];
    const T = s.title || 'title', D = s.desc || 'description', L = s.link || 'url';
    return items.slice(0, MAX_RESULTS).map(x => `${x[T]} — ${x[D] || ''} (${x[L]})`);
}

// Search backends live in users.settings.search_backends — an ordered
// [{name,url,key,spec?}] list managed on the Tools page (same pattern as
// conn_groups). A spec picks the generic JSON runner; without one the
// url decides: tavily.com → keyed POST, search.brave.com → keyed GET,
// else a SearXNG base url.
export function searchBackends(uid) {
    try {
        const b = JSON.parse(db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(uid)?.settings || '{}').search_backends;
        return Array.isArray(b) ? b : [];
    } catch { return []; }
}
export function setSearchBackends(uid, list) {
    setUserSetting(uid, 'search_backends', list);
}

// Invocation gate: which api_profiles may call which tool —
// users.settings.tool_conns is {toolName: [profileId,…]} for built-ins
// AND custom tools (keyed by name), edited on the Tools page.
export function toolConns(uid) {
    const m = userSettings(uid).tool_conns;
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
}
export function setToolConns(uid, map) {
    setUserSetting(uid, 'tool_conns', map);
}

// Per-user parameter overrides for built-in tools, stored in
// users.settings.tool_params as {toolName: [{name,type,required,description}]}.
// Names are locked — run() destructures them — so overrides only retune
// type/required/description. Same settings-JSON pattern as search_backends.
export function paramOverrides(uid) {
    try {
        return JSON.parse(db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(uid)?.settings || '{}').tool_params || {};
    } catch { return {}; }
}
export function setParamOverrides(uid, map) {
    setUserSetting(uid, 'tool_params', map);
}

// Fallback instruction when a processor profile is picked but no custom
// prompt is written.
export const PROC_DEFAULT = 'Distill this tool output for the calling AI — keep the facts that answer the call, preserving specifics (dates, times, names, numbers, urls); drop boilerplate, navigation and unrelated sections. Prefer a compact list over tables.';

// Per-tool processor config for built-in tools, stored in
// users.settings.tool_cfg as {toolName: {proc_profile_id, proc_prompt}} —
// a cheap model distills the raw tool result before the calling AI sees it.
export function toolCfg(uid) {
    try {
        return JSON.parse(db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(uid)?.settings || '{}').tool_cfg || {};
    } catch { return {}; }
}
export function setToolCfg(uid, map) {
    setUserSetting(uid, 'tool_cfg', map);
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

// The connection owner's search backends → named backend fns (the name
// reaches the AI in error lines so it can say *which* connection broke).
function searchConns(conn) {
    if (!conn?.users_id_fk) return [];
    return searchBackends(conn.users_id_fk).map(p => ({
        name: p.name || p.url || 'backend',
        run: p.spec ? q => jsonBackend(p, q)
            : /tavily\.com/i.test(p.url || '') ? q => tavily(q, p.key || '')
            : /search\.brave\.com/i.test(p.url || '') ? q => brave(q, p.key || '')
            : q => searx(q, p.url),
    }));
}

const webSearchBackends = conn => [
    ...searchConns(conn),
    TAVILY_KEY && { name: 'tavily (env)', run: tavily },
    SEARX_URL && { name: 'searxng (env)', run: searx },
].filter(Boolean);

export const TOOLS = {
    web_search: {
        def: {
            type: 'function',
            function: {
                name: 'web_search',
                description: 'Search the web for current information — news, weather, facts and things you do not already know. Returns a few result lines.',
                parameters: {
                    type: 'object',
                    properties: { query: { type: 'string', description: 'The search query' } },
                    required: ['query'],
                },
            },
        },
        run: async ({ query = '' } = {}, conn) => {
            if (!query.trim()) return 'Error: empty query';
            const backends = webSearchBackends(conn);
            if (!backends.length)
                return 'Error: web_search is not set up — the profile owner adds a search connection on the Tools page, or the host sets BOLLOCKS_TAVILY_KEY / BOLLOCKS_SEARX_URL. Tell the user.';
            const fails = [];
            for (const b of backends) {
                try {
                    const rows = await b.run(query);
                    if (rows.length) return rows.join('\n');
                } catch (e) { fails.push(`${b.name}: ${e.message}`); }
            }
            // All dead → say so plainly; mixed (some empty, some errored)
            // → honest "no results" plus which backend is broken.
            if (fails.length === backends.length)
                return `Error: every search backend failed — ${fails.join('; ')}. The connection may need attention (bad key, unreachable URL) — tell the user.`;
            return `No results.${fails.length ? ` (backend failed: ${fails.join('; ')})` : ''}`;
        },
    },
    get_time: {
        def: {
            type: 'function',
            function: {
                name: 'get_time',
                description: 'Get the current date and time. Models do not know "now" — call this when the user asks about the current time, date, or anything time-dependent.',
                parameters: {
                    type: 'object',
                    properties: { timezone: { type: 'string', description: 'IANA timezone name, e.g. "Europe/London" — omit for UTC' } },
                },
            },
        },
        run: async ({ timezone } = {}) => {
            const now = new Date();
            const iso = now.toISOString();
            if (!timezone) return `Current time (UTC): ${iso}`;
            try {
                return `Current time: ${now.toLocaleString('en-GB', { timeZone: timezone, dateStyle: 'full', timeStyle: 'long' })} (${timezone})\nUTC: ${iso}`;
            } catch { return `Error: unknown timezone "${timezone}"`; }
        },
    },
};

// User-defined tools live in custom_tools (one row per user+name). The
// config column is {method,url,headers,body} — `{{param}}` placeholders in
// the url are URL-encoded on substitution, in the body raw. A write method
// with no body template gets the args as a JSON body.
const MAX_TOOL_OUT = 4000;
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const renderTpl = (s, args, encode) => s.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (m, k) => {
    const v = args[k];
    if (v == null) return '';
    const str = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return encode ? encodeURIComponent(str) : str;
});

async function runHttpTool(row, args) {
    let cfg = {};
    try { cfg = JSON.parse(row.config || '{}'); } catch { /* validated on save */ }
    const method = String(cfg.method || 'GET').toUpperCase();
    if (!HTTP_METHODS.includes(method)) throw new Error(`bad method: ${cfg.method}`);
    let u;
    try { u = new URL(renderTpl(String(cfg.url || ''), args, true)); }
    catch { throw new Error('bad url'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('url must be http(s)');
    const canBody = method !== 'GET' && method !== 'DELETE';
    let body = null;
    if (canBody) {
        body = cfg.body ? renderTpl(String(cfg.body), args, false) : JSON.stringify(args);
    }
    const headers = cfg.headers && typeof cfg.headers === 'object' ? { ...cfg.headers } : {};
    if (body != null && !Object.keys(headers).some(h => h.toLowerCase() === 'content-type'))
        headers['Content-Type'] = 'application/json';
    const resp = await fetch(u, { method, headers, body, signal: AbortSignal.timeout(15000) });
    const text = await resp.text();
    const out = resp.ok ? text : `HTTP ${resp.status}: ${text}`;
    return out.length > MAX_TOOL_OUT ? `${out.slice(0, MAX_TOOL_OUT)}\n…(truncated)` : out;
}

// All custom_tools rows owned by a user — for the tools settings page.
export function customToolsFor(userId) {
    if (!userId) return [];
    return db.prepare('SELECT tool_id_pk AS id,name,description,parameters,config FROM custom_tools WHERE users_id_fk=? ORDER BY tool_id_pk')
        .all(userId)
        .map(r => ({ ...r, parameters: JSON.parse(r.parameters || '{}'), config: JSON.parse(r.config || '{}') }));
}

const customDef = row => ({
    type: 'function',
    function: {
        name: row.name,
        description: row.description,
        parameters: (() => { try { return JSON.parse(row.parameters || '{}'); } catch { return {}; } })(),
    },
});

// Resolve the tools a connection may call to [{name, def}] — registry
// defs (with param overrides) plus the owner's custom tools, gated by
// the owner's tool_conns map (name → [api_profile ids]).
function toolDefsFor(conn) {
    const uid = conn?.users_id_fk, pid = conn?.api_profiles_id_pk;
    if (!uid || !pid) return [];
    const conns = toolConns(uid);
    const custom = new Map();
    for (const r of db.prepare('SELECT name,description,parameters FROM custom_tools WHERE users_id_fk=?').all(uid))
        custom.set(r.name, r);
    const ov = paramOverrides(uid);
    const defs = [];
    for (const [n, ids] of Object.entries(conns)) {
        if (!Array.isArray(ids) || !ids.includes(pid)) continue;
        if (TOOLS[n]) defs.push({ name: n, def: withParamOverride(TOOLS[n].def, ov[n]) });
        else if (custom.has(n)) defs.push({ name: n, def: customDef(custom.get(n)) });
    }
    return defs;
}

// Catalog mode: the model sees ONE function — use_tool. The enabled
// tools are indexed in the 'tool_use' prompt block (see generate.js);
// describe:true fetches a tool's parameter schema on demand.
// The enabled tools as {name, description} pairs for that block.
export function toolCatalog(conn) {
    return toolDefsFor(conn).map(d => ({ name: d.name, description: d.def.function.description }));
}

const USE_TOOL = {
    type: 'function',
    function: {
        name: 'use_tool',
        description: 'Run one of the available functions by name and return its result. Omit name to list every function with its parameter schema, or use {name, describe:true} for one function\'s schema.',
        parameters: {
            type: 'object',
            properties: {
                name: { type: 'string', description: 'Name of the function to run' },
                arguments: { type: 'object', description: 'Arguments object for the function' },
                describe: { type: 'boolean', description: 'Return the function\'s description + parameter schema instead of running it' },
            },
        },
    },
};

// Defs a connection may call: the owner's tool_conns bindings resolved
// against the registry + their custom tools — collapsed into the single
// use_tool def. Empty → no tools offered.
export function toolsFor(conn) {
    return toolDefsFor(conn).length ? [JSON.parse(JSON.stringify(USE_TOOL))] : [];
}

// Processor config for a tool call: custom tools carry it in config
// (proc_profile_id + proc_prompt), built-ins in users.settings.tool_cfg.
// Only the profile is required — a blank prompt falls back to PROC_DEFAULT.
function procFor(name, conn, custom) {
    const c = custom
        ? (() => { try { return JSON.parse(custom.config || '{}'); } catch { return {}; } })()
        : toolCfg(conn?.users_id_fk)[name];
    return c?.proc_profile_id
        ? { profile_id: c.proc_profile_id, prompt: c.proc_prompt || PROC_DEFAULT }
        : null;
}

// Cheap-model pass over the raw tool result — the distilled text is what
// the calling AI sees. Failures fall back to the raw output.
async function processResult(proc, raw, conn, roomId) {
    const prof = conn?.users_id_fk
        ? db.prepare('SELECT * FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(proc.profile_id, conn.users_id_fk)
        : null;
    if (!prof?.api_url) return null;
    const r = await llmCall({ ...prof, apiUrl: prof.api_url }, {
        model: prof.model || 'local',
        messages: [
            { role: 'system', content: 'You distill raw tool output for another AI assistant. Follow the instruction and output only the distilled result — no preamble, no commentary.' },
            { role: 'user', content: `${proc.prompt}\n\nTool output:\n${String(raw).slice(0, 12000)}` },
        ],
        temperature: 0.2,
        max_tokens: 2000,
    }, { roomId, kind: 'tool-process' }).catch(() => null);
    return r?.ok && r.text ? r.text.slice(0, 3000) : null;
}

// use_tool — the catalog entry point. {name, describe:true} returns the
// function's schema; {name, arguments} validates required params then
// delegates to runTool so the inner tool's processor still applies.
async function runUseTool(argsJson, conn, roomId) {
    let a = {};
    try { a = JSON.parse(argsJson || '{}'); } catch { return 'Error: malformed arguments'; }
    const tn = String(a.name || '').trim();
    // No name → the index: the real defs (name + description + parameter
    // schema) for everything this connection can run.
    if (!tn) {
        const defs = toolDefsFor(conn).map(d => ({
            name: d.name,
            description: d.def.function.description,
            parameters: d.def.function.parameters,
        }));
        return defs.length
            ? `Available functions:\n${JSON.stringify(defs)}\nCall use_tool with {name, arguments} to run one.`
            : 'No functions available on this connection.';
    }
    if (tn === 'use_tool') return 'Error: name a function to run';
    const inner = toolDefsFor(conn).find(d => d.name === tn);
    if (!inner) return `Unknown tool: ${tn}. Available: ${toolDefsFor(conn).map(d => d.name).join(', ') || '(none)'}`;
    if (a.describe)
        return JSON.stringify({ name: tn, description: inner.def.function.description, parameters: inner.def.function.parameters });
    let iargs = a.arguments;
    if (typeof iargs === 'string') {
        try { iargs = JSON.parse(iargs); } catch { return 'Error: arguments must be a JSON object'; }
    }
    if (iargs != null && (typeof iargs !== 'object' || Array.isArray(iargs))) return 'Error: arguments must be a JSON object';
    const missing = (inner.def.function.parameters?.required || []).filter(r => !(iargs && r in iargs));
    if (missing.length)
        return `Error: missing required parameter(s): ${missing.join(', ')} — call use_tool with describe:true for ${tn}'s schema`;
    return runTool(tn, JSON.stringify(iargs || {}), conn, roomId);
}

// Dispatcher for a model-emitted tool_call. Unknown names, bad args and
// backend failures return text — the model reads the error and moves on.
// roomId is optional; it only feeds the processor call's prompt log.
export async function runTool(name, argsJson, conn, roomId = null) {
    if (name === 'use_tool') return runUseTool(argsJson, conn, roomId);
    const t = TOOLS[name];
    const custom = !t && conn?.users_id_fk
        ? db.prepare('SELECT * FROM custom_tools WHERE users_id_fk=? AND name=?').get(conn.users_id_fk, name)
        : null;
    if (!t && !custom) return `Unknown tool: ${name}`;
    // A tool_call naming a real tool but emitted by a connection the tool
    // isn't bound to is rejected — same gate the catalog applies.
    if (conn?.users_id_fk && conn?.api_profiles_id_pk && !toolDefsFor(conn).some(d => d.name === name))
        return `Unknown tool: ${name}. Available: ${toolDefsFor(conn).map(d => d.name).join(', ') || '(none)'}`;
    let args = {};
    try { args = JSON.parse(argsJson || '{}'); } catch { return 'Error: malformed arguments'; }
    try {
        let out = String(await (t ? t.run(args, conn) : runHttpTool(custom, args)));
        const proc = procFor(name, conn, custom);
        if (proc) out = (await processResult(proc, out, conn, roomId)) || out;
        return out;
    }
    catch (e) { return `Error: ${e.message || e}`; }
}
