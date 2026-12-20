// Tool functions offered to tool-capable models on the reply path.
// A connection opts in via api_profiles.tools (JSON array of names) —
// extraction/state/sweep calls never see tools.
//
// web_search backends, first hit wins on error/empty:
//   1. the connection owner's search_backends (users.settings — managed
//      on the Tools page; api_url decides shape: *.tavily.com → keyed
//      API, anything else → SearXNG base url)
//   2. BOLLOCKS_TAVILY_KEY env
//   3. BOLLOCKS_SEARX_URL env
//   4. lite.duckduckgo.com POST scrape — zero-config default
import { db } from '../db.js';
import { llmCall } from './llm.js';

const SEARX_URL = (process.env.BOLLOCKS_SEARX_URL || '').replace(/\/$/, '');
const TAVILY_KEY = process.env.BOLLOCKS_TAVILY_KEY || '';
const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0';
const MAX_RESULTS = 5;

const stripTags = s => (s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ').trim();
// lite.duckduckgo.com result links are redirect hops — the real url is the
// uddg param.
const realUrl = u => {
    try { return new URLSearchParams((u.split('?')[1] || '').replace(/&amp;/g, '&')).get('uddg') || u; }
    catch { return u; }
};

// Tavily — keyed search API built for agents. extraHeaders carries a
// routed connection profile's headers (auth etc.).
async function tavily(query, key = TAVILY_KEY, extraHeaders = {}) {
    const r = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { ...extraHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: key, query, max_results: MAX_RESULTS }),
        signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`tavily ${r.status}`);
    const d = await r.json();
    return (d.results || []).map(x => `${x.title} — ${x.content || ''} (${x.url})`);
}

// SearXNG instance at `base` — needs formats:[json] in its settings.yml.
async function searx(query, base = SEARX_URL, extraHeaders = {}) {
    const r = await fetch(`${base.replace(/\/$/, '')}/search?q=${encodeURIComponent(query)}&format=json`,
        { headers: extraHeaders, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`searxng ${r.status}`);
    const d = await r.json();
    return (d.results || []).slice(0, MAX_RESULTS)
        .map(x => `${x.title} — ${x.content || ''} (${x.url})`);
}

// lite.duckduckgo.com's table markup — a result-link <a> per result with a
// result-snippet <td> after it. Exported for tests.
export function parseDdgLite(html, max = MAX_RESULTS) {
    const re = /class=['"]result-link['"][^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>|href=['"]([^'"]+)['"][^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/g;
    const links = [];
    let m;
    while ((m = re.exec(html)))
        links.push({ url: m[1] || m[3], title: stripTags(m[2] || m[4]), pos: m.index });
    const snips = [...html.matchAll(/class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g)];
    return links.slice(0, max).map(l => {
        const snip = snips.find(s => s.index > l.pos);
        return `${l.title} — ${snip ? stripTags(snip[1]) : ''} (${realUrl(l.url)})`;
    });
}

// lite.duckduckgo.com: the GET endpoint answers bots with a 202 challenge
// page; the POST endpoint serves the real result table.
async function ddgLite(query) {
    const r = await fetch('https://lite.duckduckgo.com/lite/', {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `q=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`ddg ${r.status}`);
    return parseDdgLite(await r.text());
}

// Search backends live in users.settings.search_backends — an ordered
// [{name,url,key}] list managed on the Tools page (same pattern as
// conn_groups). url decides the shape: tavily.com → keyed API, else a
// SearXNG base url.
export function searchBackends(uid) {
    try {
        return JSON.parse(db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(uid)?.settings || '{}').search_backends || [];
    } catch { return []; }
}
export function setSearchBackends(uid, list) {
    const row = db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(uid);
    let s = {}; try { s = JSON.parse(row?.settings || '{}'); } catch { /* fall through */ }
    s.search_backends = list;
    db.prepare('UPDATE users SET settings=? WHERE users_id_pk=?').run(JSON.stringify(s), uid);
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
    const row = db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(uid);
    let s = {}; try { s = JSON.parse(row?.settings || '{}'); } catch { /* fall through */ }
    s.tool_params = map;
    db.prepare('UPDATE users SET settings=? WHERE users_id_pk=?').run(JSON.stringify(s), uid);
}

// Fallback instruction when a processor profile is picked but no custom
// prompt is written.
export const PROC_DEFAULT = 'Distill this tool output for the calling AI — keep only what it needs to answer, drop anything else.';

// Per-tool processor config for built-in tools, stored in
// users.settings.tool_cfg as {toolName: {proc_profile_id, proc_prompt}} —
// a cheap model distills the raw tool result before the calling AI sees it.
export function toolCfg(uid) {
    try {
        return JSON.parse(db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(uid)?.settings || '{}').tool_cfg || {};
    } catch { return {}; }
}
export function setToolCfg(uid, map) {
    const row = db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(uid);
    let s = {}; try { s = JSON.parse(row?.settings || '{}'); } catch { /* fall through */ }
    s.tool_cfg = map;
    db.prepare('UPDATE users SET settings=? WHERE users_id_pk=?').run(JSON.stringify(s), uid);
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

// The connection owner's search backends → backend fns. A backend may
// route through an api_profiles row (profile_id): the profile's key and
// extra headers are used for the request — the backend's own key field
// still wins for the Tavily api_key when both are set.
function searchConns(conn) {
    if (!conn?.users_id_fk) return [];
    const profStmt = db.prepare('SELECT key,headers FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?');
    return searchBackends(conn.users_id_fk).map(p => {
        let prof = null;
        if (p.profile_id) { try { prof = profStmt.get(p.profile_id, conn.users_id_fk); } catch { /* fall through */ } }
        let headers = {};
        try { headers = JSON.parse(prof?.headers || '{}'); } catch { /* fall through */ }
        const key = p.key || prof?.key || '';
        return /tavily\.com/i.test(p.url || '')
            ? q => tavily(q, key, headers)
            : q => searx(q, p.url, headers);
    });
}

const webSearchBackends = conn => [
    ...searchConns(conn),
    TAVILY_KEY && tavily,
    SEARX_URL && searx,
    ddgLite,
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
            for (const b of webSearchBackends(conn)) {
                try {
                    const rows = await b(query);
                    if (rows.length) return rows.join('\n');
                } catch { /* next backend */ }
            }
            return 'No results.';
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
    // Optional credential routing: an api_profiles row lends its extra
    // headers and key (as Bearer when no Authorization header is set).
    // Explicit tool headers win over the profile's.
    let profHeaders = {}, profKey = '';
    if (cfg.profile_id) {
        const prof = db.prepare('SELECT key,headers FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?')
            .get(cfg.profile_id, row.users_id_fk);
        try { profHeaders = JSON.parse(prof?.headers || '{}'); } catch { /* fall through */ }
        profKey = prof?.key || '';
    }
    const headers = { ...profHeaders, ...(cfg.headers && typeof cfg.headers === 'object' ? cfg.headers : {}) };
    if (body != null && !Object.keys(headers).some(h => h.toLowerCase() === 'content-type'))
        headers['Content-Type'] = 'application/json';
    if (profKey && !Object.keys(headers).some(h => h.toLowerCase() === 'authorization'))
        headers['Authorization'] = `Bearer ${profKey}`;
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

// Defs a connection opts into: its tools column (JSON array of names)
// intersected with the registry + the owner's custom tools. Missing column
// / bad JSON → no tools.
export function toolsFor(conn) {
    let names = [];
    try { names = JSON.parse(conn?.tools || '[]'); } catch { return []; }
    if (!Array.isArray(names)) return [];
    const custom = new Map();
    if (conn?.users_id_fk)
        for (const r of db.prepare('SELECT name,description,parameters FROM custom_tools WHERE users_id_fk=?').all(conn.users_id_fk))
            custom.set(r.name, r);
    const ov = conn?.users_id_fk ? paramOverrides(conn.users_id_fk) : {};
    const defs = [];
    for (const n of names) {
        if (TOOLS[n]) defs.push(withParamOverride(TOOLS[n].def, ov[n]));
        else if (custom.has(n)) defs.push(customDef(custom.get(n)));
    }
    return defs;
}

// Processor config for a tool call: custom tools carry it in config
// (proc_profile_id + proc_prompt), built-ins in users.settings.tool_cfg.
// Both fields required — a profile without an instruction (or vice
// versa) means no processing.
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
        max_tokens: 800,
    }, { roomId, kind: 'tool-process' }).catch(() => null);
    return r?.ok && r.text ? r.text.slice(0, 3000) : null;
}

// Dispatcher for a model-emitted tool_call. Unknown names, bad args and
// backend failures return text — the model reads the error and moves on.
// roomId is optional; it only feeds the processor call's prompt log.
export async function runTool(name, argsJson, conn, roomId = null) {
    const t = TOOLS[name];
    const custom = !t && conn?.users_id_fk
        ? db.prepare('SELECT * FROM custom_tools WHERE users_id_fk=? AND name=?').get(conn.users_id_fk, name)
        : null;
    if (!t && !custom) return `Unknown tool: ${name}`;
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
