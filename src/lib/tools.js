// Tool functions offered to tool-capable models on the reply path.
// The owner binds a tool to the connections that may call it on the
// Tools page — users.settings.tool_conns is {toolName: [api_profile
// ids]}; extraction/state/sweep calls never see tools.
//
// web_search backends: the connection owner's search_backends
// (users.settings — managed on the Tools page), first hit wins on
// error/empty. An entry's spec selects the generic JSON runner; without
// one the entry is a SearXNG base url (formats:[json] in settings.yml).
import { db, userSettings, setUserSetting, MSG_SQL } from '../db.js';
import { llmCall } from './llm.js';

const MAX_RESULTS = 5;

// SearXNG instance at `base` — needs formats:[json] in its settings.yml.
async function searx(query, base) {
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
//   spec   — { method, body, header, param, results, title, desc, link }
//            method is GET (default) or POST; body is a request-body
//            template filled the same way ({{…}} raw, not url-encoded —
//            write JSON). header/param send the entry's key under a
//            header name or a query-param name (either, neither, or
//            both); results is the dotted path to the response's result
//            array; title/desc/link name the per-item fields (defaults
//            shown). Tavily, for example: POST + body
//            '{"api_key":"{{key}}","query":"{{query}}","max_results":{{count}}}'
//            + results 'results' + desc 'content'.
async function jsonBackend(p, query) {
    const s = p.spec;
    const fill = (t, esc) => String(t)
        .replaceAll('{{query}}', esc ? encodeURIComponent(query) : query)
        .replaceAll('{{count}}', String(MAX_RESULTS))
        .replaceAll('{{key}}', esc ? encodeURIComponent(p.key || '') : (p.key || ''));
    let url = fill(p.url || '', true);
    if (s.param) url += `${url.includes('?') ? '&' : '?'}${s.param}=${encodeURIComponent(p.key || '')}`;
    const method = (s.method || 'GET').toUpperCase();
    const headers = s.header ? { [s.header]: p.key || '' } : {};
    const body = method !== 'GET' && s.body ? fill(s.body, false) : undefined;
    if (body) headers['Content-Type'] = 'application/json';
    const r = await fetch(url, {
        method, headers, ...(body !== undefined ? { body } : {}),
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
// entry is a SearXNG base url.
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
        run: p.spec ? q => jsonBackend(p, q) : q => searx(q, p.url),
    }));
}

const webSearchBackends = conn => searchConns(conn);

// GitHub — read-only access to PUBLIC repos over the REST API. Two env
// knobs: BOLLOCKS_GITHUB_API retargets the base URL (tests, GHE /api/v3);
// BOLLOCKS_GITHUB_KEY is an optional token that lifts the anonymous
// 60/hr rate limit. Output is capped so a fat tree can't flood context.
const GH_MAX_OUT = 3500;
const ghApi = () => process.env.BOLLOCKS_GITHUB_API || 'https://api.github.com';
// web_fetch's readability pass — drop script/style entirely, tags to
// spaces, collapse the whitespace soup into lines.
const htmlToText = h => h
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
async function ghFetch(p) {
    const headers = { 'Accept': 'application/vnd.github+json', 'User-Agent': 'BOLLOCKS' };
    if (process.env.BOLLOCKS_GITHUB_KEY) headers.Authorization = `Bearer ${process.env.BOLLOCKS_GITHUB_KEY}`;
    const resp = await fetch(`${ghApi()}${p}`, { headers, signal: AbortSignal.timeout(15000) });
    if (!resp.ok) {
        const body = await resp.text();
        let msg;
        try { msg = JSON.parse(body).message; } catch { msg = body.slice(0, 120); }
        const err = new Error(msg || `HTTP ${resp.status}`);
        err.status = resp.status;
        throw err;
    }
    return resp.json();
}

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
                return 'Error: web_search is not set up — the profile owner adds a search backend on the Tools page. Tell the user.';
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
    history: {
        def: {
            type: 'function',
            function: {
                name: 'history',
                description: 'Read messages in this chat that scrolled out of what you can see. `days` looks back N days (yesterday is 1, last week is 7), `since`/`until` bound a date range (YYYY-MM-DD), `before`/`after` page around a message id, `search` finds text — results are tagged #id so you can page again.',
                parameters: {
                    type: 'object',
                    properties: {
                        days: { type: 'integer', description: 'Look back this many days — use for "yesterday", "last week", "a month ago"' },
                        since: { type: 'string', description: 'YYYY-MM-DD — only messages on/after this date' },
                        until: { type: 'string', description: 'YYYY-MM-DD — only messages on/before this date' },
                        before: { type: 'integer', description: 'Message id — return messages older than this' },
                        after: { type: 'integer', description: 'Message id — return messages newer than this' },
                        search: { type: 'string', description: 'Only messages containing this text — skips sys lines except image captions' },
                        count: { type: 'integer', description: 'How many — default 20, max 40' },
                    },
                },
            },
        },
        // Same visibility as prompt history: this room, shared messages
        // only (for_users catch-up lines are private to their member).
        run: async ({ days, since, until, before, after, search, count } = {}, conn, roomId) => {
            if (!roomId) return 'Error: no room context';
            const n = Math.min(Math.max(Number(count) || 20, 1), 40);
            const wh = ['m.rooms_id_fk=?', 'm.for_users_id_fk IS NULL'], args = [roomId];
            const d = Math.min(Math.max(parseInt(days, 10) || 0, 0), 365);
            if (d) { wh.push("m.send_date >= datetime('now', ?)"); args.push(`-${d} days`); }
            const iso = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim().slice(0, 10)) ? String(v).trim().slice(0, 10) : null;
            const sD = iso(since), uD = iso(until);
            if ((since && !sD) || (until && !uD)) return `Error: since/until take a date as YYYY-MM-DD${since && !sD ? ` — got "${since}"` : ` — got "${until}"`}.`;
            if (sD) { wh.push('m.send_date >= ?'); args.push(sD); }
            if (uD) { wh.push('m.send_date <= ?'); args.push(`${uD} 23:59:59`); }
            if (Number(before)) { wh.push('m.messages_id_pk<?'); args.push(Number(before)); }
            if (Number(after)) { wh.push('m.messages_id_pk>?'); args.push(Number(after)); }
            const q = String(search || '').trim();
            if (q) {
                wh.push('m.text LIKE ?'); args.push(`%${q}%`);
                // Sys lines are display noise for search (dice rolls, tool
                // echoes, catch-ups) — except image captions, which carry
                // real content. Mirrors MSG_SQL's sys-kind + 'image' stype.
                wh.push(`(NOT (m.sys>0 OR m.cards_id_fk IS NULL)
                    OR (m.sys<>2 AND m.text LIKE 'image →%'))`);
            }
            const rows = db.prepare(MSG_SQL + ` WHERE ${wh.join(' AND ')} ORDER BY m.messages_id_pk DESC LIMIT ?`)
                .all(...args, n).reverse();
            const window = [d && `last ${d}d`, sD && `since ${sD}`, uD && `until ${uD}`].filter(Boolean).join(' ');
            if (!rows.length)
                return `No messages${q ? ` containing "${q}"` : ''}${window ? ` ${window}` : ''}${before ? ` before #${before}` : ''}${after ? ` after #${after}` : ''}.`;
            // The query rides on top of the results — the room's sys line
            // is "<card> → history → <out>", so humans see what was
            // asked for ("pizza", before #104 — 12 messages:), not just
            // an unexplained transcript dump.
            const spec = [q && `"${q}"`,
                          d && `last ${d}d`,
                          sD && `since ${sD}`,
                          uD && `until ${uD}`,
                          Number(before) && `before #${Number(before)}`,
                          Number(after) && `after #${Number(after)}`,
                          Number(count) && `n=${n}`].filter(Boolean).join(', ');
            const head = `${spec || 'latest'} — ${rows.length} message${rows.length === 1 ? '' : 's'}:`;
            const out = rows.map(m => `#${m.id} ${m.name}: ${m.text}${m.image ? ' [image]' : ''}`).join('\n');
            const tail = rows.length === n ? `\n…paged — before #${rows[0].id} for older, after #${rows.at(-1).id} for newer` : '';
            return out.length > GH_MAX_OUT
                ? `${head}\n` + out.slice(0, GH_MAX_OUT).replace(/\n[^\n]*$/, '') + `\n…truncated — narrow it with count/before/after${tail}`
                : `${head}\n` + out + tail;
        },
    },
    memory_search: {
        def: {
            type: 'function',
            function: {
                name: 'memory_search',
                description: 'Search this chat\'s long-term memories when you half-remember something — shared facts plus your own card\'s notes, including folded story beats and retired rows (marked). `days`/`since`/`until` bound when the memory was stored.',
                parameters: {
                    type: 'object',
                    properties: {
                        query: { type: 'string', description: 'What to recall — matched against memory content and trigger keywords' },
                        days: { type: 'integer', description: 'Only memories stored in the last N days — use for "yesterday", "last week", "a month ago"' },
                        since: { type: 'string', description: 'YYYY-MM-DD — only memories stored on/after this date' },
                        until: { type: 'string', description: 'YYYY-MM-DD — only memories stored on/before this date' },
                        count: { type: 'integer', description: 'Max hits — default 8, max 20' },
                    },
                },
            },
        },
        // Scope is a security property: the replying card's accessible set =
        // this room's shared memories + its own card-scoped rows (folded
        // beats included — their arc title is searchable too). Another
        // card's private rows and other rooms never reach the haystack.
        run: async ({ query, days, since, until, count } = {}, conn, roomId, cardId) => {
            if (!roomId) return 'Error: no room context';
            const q = String(query || '').trim();
            const n = Math.min(Math.max(Number(count) || 8, 1), 20);
            const d = Math.min(Math.max(parseInt(days, 10) || 0, 0), 365);
            const iso = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim().slice(0, 10)) ? String(v).trim().slice(0, 10) : null;
            const sD = iso(since), uD = iso(until);
            if ((since && !sD) || (until && !uD)) return `Error: since/until take a date as YYYY-MM-DD${since && !sD ? ` — got "${since}"` : ` — got "${until}"`}.`;
            if (!q && !d && !sD && !uD) return 'Error: give a query or a date window — what are you trying to recall?';
            const wh = [`rm.rooms_id_fk=?`,
                `(NOT EXISTS (SELECT 1 FROM memory_cards mc WHERE mc.memories_id_fk=m.memories_id_pk)
                 OR EXISTS (SELECT 1 FROM memory_cards mc WHERE mc.memories_id_fk=m.memories_id_pk AND mc.cards_id_fk=?))`];
            const args = [roomId, cardId || 0];
            if (d) { wh.push("m.created >= datetime('now', ?)"); args.push(`-${d} days`); }
            if (sD) { wh.push('m.created >= ?'); args.push(sD); }
            if (uD) { wh.push('m.created <= ?'); args.push(`${uD} 23:59:59`); }
            const rows = db.prepare(`SELECT m.memories_id_pk AS id, m.content, m.type, m.created,
                    m.superseded_by_memories_id_fk AS sup, a.title AS arc,
                    (SELECT GROUP_CONCAT(mt.word,', ') FROM memory_triggers mt WHERE mt.memories_id_fk=m.memories_id_pk) AS triggers,
                    (SELECT GROUP_CONCAT(c.name,', ') FROM memory_cards mc JOIN cards c ON c.cards_id_pk=mc.cards_id_fk WHERE mc.memories_id_fk=m.memories_id_pk) AS forCards
                FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
                LEFT JOIN room_arcs a ON a.room_arcs_id_pk=m.room_arcs_id_fk
                WHERE ${wh.join(' AND ')}`)
                .all(...args);
            // Whole-word hits (same style as trigger matching) against
            // content + trigger words + arc title; an exact-phrase hit in
            // the content outranks word soup, a trigger-word hit counts
            // double — a memory filed under the word is *about* it. A
            // date-window-only call lists the window newest-first.
            const words = q.toLowerCase().split(/[^a-z0-9']+/).filter(w => w.length > 1);
            const wordHit = (hay, w) =>
                new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 's?\\b').test(hay);
            const ql = q.toLowerCase();
            const scored = q
                ? rows.map(m => {
                    const hay = `${m.content} ${m.triggers || ''} ${m.arc || ''}`.toLowerCase();
                    let score = words.reduce((a, w) => a + (wordHit(hay, w) ? 1 : 0), 0)
                        + String(m.triggers || '').split(',').filter(t => t && words.includes(t.trim().toLowerCase())).length;
                    if (m.content.toLowerCase().includes(ql)) score += 5;
                    return { m, score };
                }).filter(h => h.score > 0)
                  .sort((a, b) => b.score - a.score || b.m.id - a.m.id)
                : rows.map(m => ({ m })).sort((a, b) => b.m.id - a.m.id);
            const hits = scored.slice(0, n);
            const window = [d && `last ${d}d`, sD && `since ${sD}`, uD && `until ${uD}`].filter(Boolean).join(', ');
            if (!hits.length) return `No memories${q ? ` matching "${q}"` : ''}${window ? ` ${window}` : ''} in this chat.`;
            const stamp = m => m.type === 'event' && m.created ? `(${m.created.slice(0, 16)}) ` : '';
            const line = ({ m }) => {
                const tag = [];
                if (m.arc) tag.push(`story: ${m.arc}`);
                if (m.forCards) tag.push(`for: ${m.forCards}`);
                if (m.triggers) tag.push(`triggers: ${m.triggers}`);
                if (m.sup) tag.push(m.sup === m.id ? 'retired' : 'superseded');
                return `#${m.id} [${m.type}] ${stamp(m)}${m.content}${tag.length ? ` (${tag.join(' · ')})` : ''}`;
            };
            const out = hits.map(line).join('\n');
            const spec = [q && `"${q}"`, window].filter(Boolean).join(', ');
            const head = `${spec} — ${scored.length > n ? `${hits.length} of ${scored.length}` : hits.length} ${scored.length === 1 ? 'memory' : 'memories'}:`;
            return out.length > GH_MAX_OUT
                ? `${head}\n` + out.slice(0, GH_MAX_OUT).replace(/\n[^\n]*$/, '') + '\n…truncated — narrow it with the query or count'
                : `${head}\n${out}`;
        },
    },
    web_fetch: {
        def: {
            type: 'function',
            function: {
                name: 'web_fetch',
                description: 'Fetch a public URL (GET) and read its content — follow up a web_search result or read a linked page/doc. HTML pages are stripped to text; output is capped.',
                parameters: {
                    type: 'object',
                    properties: { url: { type: 'string', description: 'The http(s) URL to fetch' } },
                    required: ['url'],
                },
            },
        },
        run: async ({ url = '' } = {}) => {
            let u;
            try { u = new URL(String(url).trim()); } catch { return 'Error: bad url'; }
            if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Error: http(s) urls only';
            try {
                const resp = await fetch(u, {
                    headers: { 'User-Agent': 'BOLLOCKS/1.0 (+github.com/XanthiaJo/BOLLOCKS)' },
                    signal: AbortSignal.timeout(15000),
                    redirect: 'follow',
                });
                if (!resp.ok) return `Error: HTTP ${resp.status} from ${u.host}`;
                const ctype = resp.headers.get('content-type') || '';
                let text = await resp.text();
                if (ctype.includes('html')) text = htmlToText(text);
                else if (ctype.includes('json')) { try { text = JSON.stringify(JSON.parse(text), null, 1); } catch { /* keep raw */ } }
                text = text.trim();
                if (!text) return `(empty response from ${u.host})`;
                return text.length > GH_MAX_OUT ? `${text.slice(0, GH_MAX_OUT)}\n…(truncated)` : text;
            } catch (e) { return `Error: fetch failed — ${e.message}`; }
        },
    },
    github: {
        def: {
            type: 'function',
            function: {
                name: 'github',
                description: 'Read a public GitHub repository: action=info (default), tree, file (needs path), issues/pulls/commits (lists), pr/issue/commit (drill into one — needs number or sha), branches. Public repos only.',
                parameters: {
                    type: 'object',
                    properties: {
                        repo: { type: 'string', description: '"owner/name", e.g. "XanthiaJo/BOLLOCKS"' },
                        action: { type: 'string', enum: ['info', 'tree', 'file', 'issues', 'pulls', 'commits', 'issue', 'pr', 'commit', 'branches'], description: 'What to read — default: info' },
                        path: { type: 'string', description: 'File or directory path inside the repo — required for action=file, narrows action=tree' },
                        branch: { type: 'string', description: "Branch or tag — defaults to the repo's default branch" },
                        number: { type: 'integer', description: 'Issue or pull-request number — required for action=issue and action=pr' },
                        sha: { type: 'string', description: 'Commit sha — required for action=commit' },
                    },
                    required: ['repo'],
                },
            },
        },
        run: async ({ repo = '', action = 'info', path: fp = '', branch, number, sha } = {}) => {
            const m = String(repo).trim().match(/^([\w.-]+)\/([\w.-]+)$/);
            if (!m) return 'Error: repo must be "owner/name", e.g. "XanthiaJo/BOLLOCKS"';
            const r = `${m[1]}/${m[2]}`;
            const acts = ['info', 'tree', 'file', 'issues', 'pulls', 'commits', 'issue', 'pr', 'commit', 'branches'];
            if (!acts.includes(action)) return `Error: unknown action "${action}" — one of: ${acts.join(', ')}`;
            if (action === 'file' && !String(fp).trim()) return 'Error: action=file needs a path';
            if (['issue', 'pr'].includes(action) && !Number(number)) return `Error: action=${action} needs a number`;
            if (action === 'commit' && !String(sha || '').trim()) return 'Error: action=commit needs a sha';
            try {
                // Only tree/file/commits need a ref — resolve the default
                // branch lazily instead of paying a lookup on every call.
                let ref = branch?.trim();
                if (!ref && ['tree', 'file', 'commits'].includes(action))
                    ref = (await ghFetch(`/repos/${r}`)).default_branch || 'main';
                if (action === 'info') {
                    const i = await ghFetch(`/repos/${r}`);
                    return [
                        `${i.full_name} — ${i.description || '(no description)'}`,
                        `★ ${i.stargazers_count} · forks ${i.forks_count} · open issues ${i.open_issues_count}`,
                        `default branch: ${i.default_branch} · language: ${i.language || '?'}`,
                        `license: ${i.license?.spdx_id || 'none'} · last push: ${i.pushed_at}`,
                    ].join('\n');
                }
                if (action === 'tree') {
                    const t = await ghFetch(`/repos/${r}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
                    const pre = String(fp).trim().replace(/^\/+|\/+$/g, '');
                    const files = t.tree.filter(e => e.type === 'blob').map(e => e.path)
                        .filter(x => !pre || x === pre || x.startsWith(pre + '/'));
                    if (!files.length) return `No files${pre ? ` under ${pre}` : ''} on ${ref}.`;
                    const out = files.join('\n');
                    if (out.length > GH_MAX_OUT) {
                        const shown = out.slice(0, GH_MAX_OUT).replace(/\n[^\n]*$/, '');
                        return `${shown}\n…${files.length - shown.split('\n').length} more files — narrow the listing with the path parameter`;
                    }
                    return out + (t.truncated ? '\n…(GitHub truncated this tree — narrow it with path)' : '');
                }
                if (action === 'file') {
                    const f = await ghFetch(`/repos/${r}/contents/${String(fp).trim().replace(/^\/+/, '')}?ref=${encodeURIComponent(ref)}`);
                    if (Array.isArray(f)) // path was a directory — list it
                        return f.map(e => `${e.type === 'dir' ? 'd' : 'f'} ${e.path}`).join('\n').slice(0, GH_MAX_OUT);
                    if (f.encoding !== 'base64' || f.content == null)
                        return `Error: can't read ${fp} (${f.encoding || 'unknown encoding'})`;
                    const text = Buffer.from(f.content, 'base64').toString('utf8');
                    return text.length > GH_MAX_OUT
                        ? `${text.slice(0, GH_MAX_OUT)}\n…(truncated — file is ${f.size} bytes)`
                        : text;
                }
                if (action === 'branches') {
                    const list = await ghFetch(`/repos/${r}/branches?per_page=40`);
                    if (!list.length) return `No branches on ${r}.`;
                    return list.map(b => `${b.name}${b.protected ? ' (protected)' : ''}`).join('\n');
                }
                if (action === 'issue') {
                    const i = await ghFetch(`/repos/${r}/issues/${Number(number)}`);
                    const comments = await ghFetch(`/repos/${r}/issues/${i.number}/comments?per_page=10`).catch(() => []);
                    const lines = [
                        `#${i.number} ${i.title} — ${i.state}, opened by ${i.user?.login || '?'} ${(i.created_at || '').slice(0, 10)}`,
                        (i.body || '').trim(),
                    ];
                    if (comments.length) {
                        lines.push('', '— comments —');
                        for (const c of comments)
                            lines.push(`${c.user?.login || '?'}: ${(c.body || '').replace(/\s+/g, ' ').slice(0, 300)}`);
                    }
                    return lines.join('\n').slice(0, GH_MAX_OUT);
                }
                if (action === 'pr') {
                    const p = await ghFetch(`/repos/${r}/pulls/${Number(number)}`);
                    const files = await ghFetch(`/repos/${r}/pulls/${p.number}/files?per_page=30`).catch(() => []);
                    const reviews = await ghFetch(`/repos/${r}/pulls/${p.number}/reviews?per_page=10`).catch(() => []);
                    const lines = [
                        `#${p.number} ${p.title} — ${p.merged_at ? 'merged' : p.state}, opened by ${p.user?.login || '?'} ${(p.created_at || '').slice(0, 10)}`,
                        `${p.head?.ref || '?'} → ${p.base?.ref || '?'} · +${p.additions ?? '?'} −${p.deletions ?? '?'} · ${p.changed_files ?? '?'} files`,
                        (p.body || '').trim().slice(0, 1200),
                    ];
                    if (files.length) {
                        lines.push('', '— files —');
                        for (const f of files) lines.push(`${f.status} ${f.filename} (+${f.additions} −${f.deletions})`);
                    }
                    if (reviews.length) {
                        lines.push('', '— reviews —');
                        for (const rv of reviews)
                            lines.push(`${rv.user?.login || '?'} ${String(rv.state || '').toLowerCase()}${rv.body ? `: ${rv.body.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`);
                    }
                    return lines.filter(Boolean).join('\n').slice(0, GH_MAX_OUT);
                }
                if (action === 'commit') {
                    const c = await ghFetch(`/repos/${r}/commits/${encodeURIComponent(String(sha).trim())}`);
                    return [
                        `${c.sha.slice(0, 10)} — ${c.commit?.author?.name || '?'}, ${(c.commit?.author?.date || '').slice(0, 10)}`,
                        (c.commit?.message || '').trim(),
                        `+${c.stats?.additions ?? '?'} −${c.stats?.deletions ?? '?'} · ${(c.files || []).length} files`,
                        ...(c.files || []).slice(0, 30).map(f => `${f.status} ${f.filename} (+${f.additions} −${f.deletions})`),
                    ].join('\n').slice(0, GH_MAX_OUT);
                }
                if (action === 'issues' || action === 'pulls') {
                    const list = await ghFetch(`/repos/${r}/${action === 'issues' ? 'issues' : 'pulls'}?state=open&per_page=15`);
                    const items = action === 'issues' ? list.filter(i => !i.pull_request) : list;
                    if (!items.length) return `No open ${action} on ${r}.`;
                    return items.map(i => `#${i.number} ${i.title} — ${i.user?.login || '?'}, ${(i.created_at || '').slice(0, 10)}`).join('\n');
                }
                const list = await ghFetch(`/repos/${r}/commits?sha=${encodeURIComponent(ref)}&per_page=15`);
                if (!list.length) return `No commits on ${ref}.`;
                return list.map(c => `${c.sha.slice(0, 7)} ${(c.commit?.message || '').split('\n')[0]} — ${c.commit?.author?.name || '?'}, ${(c.commit?.author?.date || '').slice(0, 10)}`).join('\n');
            } catch (e) {
                if (e.status === 404) return `Error: not found — ${r}${fp ? ` (${fp})` : ''}. Only public repos are readable; check the owner/name.`;
                if (e.status === 403) return 'Error: GitHub refused (403) — likely the anonymous 60/hr rate limit; set BOLLOCKS_GITHUB_KEY to raise it.';
                if (e.status === 401) return 'Error: BOLLOCKS_GITHUB_KEY was rejected — check the token.';
                return `Error: GitHub request failed — ${e.message}`;
            }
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
export function toolDefsFor(conn) {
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
// Only the profile is required — a blank prompt falls back to PROC_DEFAULT;
// proc_append rides the stored prompt after the default instead of
// replacing it.
function procFor(name, conn, custom) {
    const c = custom
        ? (() => { try { return JSON.parse(custom.config || '{}'); } catch { return {}; } })()
        : toolCfg(conn?.users_id_fk)[name];
    if (!c?.proc_profile_id) return null;
    const prompt = String(c.proc_prompt || '').trim();
    return { profile_id: c.proc_profile_id,
        prompt: !prompt ? PROC_DEFAULT : c.proc_append ? `${PROC_DEFAULT}\n\n${prompt}` : prompt };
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
// Small models fumble the envelope — the code tolerates it: name also
// reads tool/tool_name/function_name, the arg bag reads
// arguments/args/params/parameters/input, flattened top-level keys are
// collected as arguments, an unknown name returns the index, and a
// missing-required error carries the schema it was missing.
const index = conn => toolDefsFor(conn).map(d => ({
    name: d.name,
    description: d.def.function.description,
    parameters: d.def.function.parameters,
}));

const ARG_BAG = ['arguments', 'args', 'params', 'parameters', 'input'];
const NAME_KEYS = ['name', 'tool', 'tool_name', 'function_name'];
const KNOWN = new Set([...NAME_KEYS, ...ARG_BAG, 'describe']);

async function runUseTool(argsJson, conn, roomId, cardId) {
    let a = {};
    try { a = JSON.parse(argsJson || '{}'); } catch { return 'Error: malformed arguments'; }
    const tn = String(NAME_KEYS.map(k => a[k]).find(v => v != null) ?? '').trim();
    // No name → the index: the real defs (name + description + parameter
    // schema) for everything this connection can run.
    if (!tn) {
        const defs = index(conn);
        return defs.length
            ? `Available functions:\n${JSON.stringify(defs)}\nCall use_tool with {name, arguments} to run one.`
            : 'No functions available on this connection.';
    }
    if (tn === 'use_tool') return 'Error: name a function to run';
    const inner = toolDefsFor(conn).find(d => d.name === tn);
    // Unknown name — most likely an invented index request
    // ('list_functions' etc.). Answer with the index itself so the next
    // call can succeed instead of retrying the same guess.
    if (!inner) return `Unknown tool: ${tn} — the index of what exists:\n${JSON.stringify(index(conn))}\nCall use_tool with {name, arguments} to run one.`;
    if (a.describe)
        return JSON.stringify({ name: tn, description: inner.def.function.description, parameters: inner.def.function.parameters });
    let iargs = ARG_BAG.map(k => a[k]).find(v => v != null);
    if (typeof iargs === 'string') {
        try { iargs = JSON.parse(iargs); } catch { return 'Error: arguments must be a JSON object'; }
    }
    // No arg bag at all — treat leftover top-level keys as the arguments
    // ({name:'github', repo:…, action:…} — a common small-model shape).
    if (iargs == null) {
        const rest = Object.fromEntries(Object.entries(a).filter(([k]) => !KNOWN.has(k)));
        if (Object.keys(rest).length) iargs = rest;
    }
    if (iargs != null && (typeof iargs !== 'object' || Array.isArray(iargs))) return 'Error: arguments must be a JSON object';
    const missing = (inner.def.function.parameters?.required || []).filter(r => !(iargs && r in iargs));
    if (missing.length)
        return `Error: missing required parameter(s): ${missing.join(', ')} — ${tn}'s schema: ${JSON.stringify(inner.def.function.parameters)}`;
    return runTool(tn, JSON.stringify(iargs || {}), conn, roomId, cardId);
}

// Dispatcher for a model-emitted tool_call. Unknown names, bad args and
// backend failures return text — the model reads the error and moves on.
// roomId is optional; it only feeds the processor call's prompt log.
export async function runTool(name, argsJson, conn, roomId = null, cardId = null) {
    if (name === 'use_tool') return runUseTool(argsJson, conn, roomId, cardId);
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
        let out = String(await (t ? t.run(args, conn, roomId, cardId) : runHttpTool(custom, args)));
        const proc = procFor(name, conn, custom);
        if (proc) out = (await processResult(proc, out, conn, roomId)) || out;
        return out;
    }
    catch (e) { return `Error: ${e.message || e}`; }
}
