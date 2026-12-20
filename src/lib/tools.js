// Tool functions offered to tool-capable models on the reply path.
// A connection opts in via api_profiles.tools (JSON array of names) —
// extraction/state/sweep calls never see tools.
//
// web_search backends, first hit wins on error/empty:
//   1. the connection owner's 'search'-kind api_profiles (api_url decides
//      shape: *.tavily.com → keyed API; anything else → SearXNG base url)
//   2. BOLLOCKS_TAVILY_KEY env
//   3. BOLLOCKS_SEARX_URL env
//   4. lite.duckduckgo.com POST scrape — zero-config default
import { db } from '../db.js';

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

// SearXNG instance at `base` — needs formats:[json] in its settings.yml.
async function searx(query, base = SEARX_URL) {
    const r = await fetch(`${base.replace(/\/$/, '')}/search?q=${encodeURIComponent(query)}&format=json`,
        { signal: AbortSignal.timeout(10000) });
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

// The connection owner's 'search'-kind api_profiles → backend fns.
// api_url decides the shape: tavily.com → keyed API (key column), else a
// SearXNG base url.
function searchConns(conn) {
    if (!conn?.users_id_fk) return [];
    return db.prepare("SELECT api_url,key FROM api_profiles WHERE users_id_fk=? AND kind='search' ORDER BY api_profiles_id_pk")
        .all(conn.users_id_fk)
        .map(p => /tavily\.com/i.test(p.api_url)
            ? q => tavily(q, p.key)
            : q => searx(q, p.api_url));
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
};

// Defs a connection opts into: its tools column (JSON array of names)
// intersected with the registry. Missing column / bad JSON → no tools.
export function toolsFor(conn) {
    let names = [];
    try { names = JSON.parse(conn?.tools || '[]'); } catch { return []; }
    if (!Array.isArray(names)) return [];
    return names.filter(n => TOOLS[n]).map(n => TOOLS[n].def);
}

// Dispatcher for a model-emitted tool_call. Unknown names, bad args and
// backend failures return text — the model reads the error and moves on.
export async function runTool(name, argsJson, conn) {
    const t = TOOLS[name];
    if (!t) return `Unknown tool: ${name}`;
    let args = {};
    try { args = JSON.parse(argsJson || '{}'); } catch { return 'Error: malformed arguments'; }
    try { return String(await t.run(args, conn)); }
    catch (e) { return `Error: ${e.message || e}`; }
}
