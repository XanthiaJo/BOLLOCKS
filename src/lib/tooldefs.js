// The built-in tool registry — each entry is an OpenAI tool def plus a
// run(args, conn, roomId, cardId) impl. Everything here is invoked by the
// dispatcher in tools.js via runTool; the search/GitHub/fetch runners are
// private to this file.
import { db, MSG_SQL, PUBLIC_MSGS, CARD_VISIBLE } from '../db.js';
import { searchBackends } from './toolcfg.js';
import { ftsClause, wordHit } from './enforms.js';
import { validHttpUrl } from './util.js';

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

const FETCH_MAX_OUT = 3500;
const ghApi = () => process.env.BOLLOCKS_GITHUB_API || 'https://api.github.com';

// days/since/until — the window knobs history and memory_search share, so a
// malformed date errors identically for both. `parts` is the echo fragment
// for the result head ("last 7d", "since 2025-01-01").
const isoDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim().slice(0, 10)) ? String(v).trim().slice(0, 10) : null;
const parseWindow = ({ days, since, until } = {}) => {
    const d = Math.min(Math.max(parseInt(days, 10) || 0, 0), 365);
    const sD = isoDate(since), uD = isoDate(until);
    const err = (since && !sD) || (until && !uD)
        ? `Error: since/until take a date as YYYY-MM-DD${since && !sD ? ` — got "${since}"` : ` — got "${until}"`}.` : null;
    return { d, sD, uD, err, parts: [d && `last ${d}d`, sD && `since ${sD}`, uD && `until ${uD}`].filter(Boolean) };
};
// Lowercased search words; ftsIds ANDs them (porter-stemmed, irregular-form
// groups via ftsClause) with an OR pass only when strict finds nothing.
const ftsTerms = q => q.toLowerCase().split(/[^a-z0-9']+/).filter(w => w.length > 1);
const ftsIds = (table, terms, limit) => {
    if (!terms.length) return [];
    const fts = db.prepare(`SELECT rowid AS id FROM ${table} WHERE ${table} MATCH ? ORDER BY bm25(${table}) LIMIT ?`);
    const ids = fts.all(ftsClause(terms, ' '), limit).map(r => r.id);
    return ids.length || terms.length < 2 ? ids : fts.all(ftsClause(terms, ' OR '), limit).map(r => r.id);
};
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
                        search: { type: 'string', description: 'Only messages matching this text — word forms count ("fell" finds "falling"); skips sys lines except image captions' },
                        count: { type: 'integer', description: 'Limit to N results — pages from the range\'s anchor: oldest-first with days/since/after, newest-first with before/until or no bound — omit to get everything' },
                    },
                },
            },
        },
        // Same visibility as prompt history: this room, shared messages
        // only (for_users catch-up lines are private to their member).
        run: async ({ days, since, until, before, after, search, count } = {}, conn, roomId) => {
            if (!roomId) return 'Error: no room context';
            const n = Math.max(Number(count) || 0, 0);
            const wh = ['m.rooms_id_fk=?', PUBLIC_MSGS('m.')], args = [roomId];
            const { d, sD, uD, err, parts } = parseWindow({ days, since, until });
            if (err) return err;
            if (d) { wh.push("m.send_date >= datetime('now', ?)"); args.push(`-${d} days`); }
            if (sD) { wh.push('m.send_date >= ?'); args.push(sD); }
            if (uD) { wh.push('m.send_date <= ?'); args.push(`${uD} 23:59:59`); }
            if (Number(before)) { wh.push('m.messages_id_pk<?'); args.push(Number(before)); }
            if (Number(after)) { wh.push('m.messages_id_pk>?'); args.push(Number(after)); }
            const q = String(search || '').trim();
            if (q) {
                // messages_fts (porter-stemmed): terms AND'd — all must
                // hit — with an OR pass when strict matching finds
                // nothing; LIKE %q% catches what term-matching can't
                // (partial words, punctuation runs). ftsClause expands
                // each term to its irregular-forms group ("fell" also
                // asks for "fall"/"fallen") — stemming alone can't.
                const ids = ftsIds('messages_fts', ftsTerms(q), 500);
                if (ids.length) {
                    wh.push(`m.messages_id_pk IN (${ids.map(() => '?').join(',')})`);
                    args.push(...ids);
                } else {
                    wh.push('m.text LIKE ?');
                    args.push(`%${q}%`);
                }
                // Sys lines are display noise for search (dice rolls, tool
                // echoes, catch-ups) — except image captions, which carry
                // real content.
                wh.push(`(NOT (m.sys>0 OR m.cards_id_fk IS NULL)
                    OR m.stype='image')`);
            }
            // Selection anchors: `before` pages backwards (newest N in
            // range); a start bound (days/since/after — a bounded window
            // without before) pages forwards, so count takes the OLDEST
            // N — "the last week" starts at its first day. until-only or
            // no bound stays newest-N (the natural "latest" read).
            const asc = !Number(before) && !!(d || sD || Number(after));
            const rows = db.prepare(MSG_SQL + ` WHERE ${wh.join(' AND ')} ORDER BY m.messages_id_pk ${asc ? 'ASC' : 'DESC'} LIMIT ?`)
                .all(...args, n || -1);
            if (!asc) rows.reverse();
            const window = parts.join(' ');
            if (!rows.length)
                return `No messages${q ? ` containing "${q}"` : ''}${window ? ` ${window}` : ''}${before ? ` before #${before}` : ''}${after ? ` after #${after}` : ''}.`;
            // The query rides on top of the results — the room's sys line
            // is "<card> → history → <out>", so humans see what was
            // asked for ("pizza", before #104 — 12 messages:), not just
            // an unexplained transcript dump.
            const spec = [q && `"${q}"`, ...parts,
                          Number(before) && `before #${Number(before)}`,
                          Number(after) && `after #${Number(after)}`,
                          Number(count) && `n=${n}`].filter(Boolean).join(', ');
            const head = `${spec || 'latest'} — ${rows.length} message${rows.length === 1 ? '' : 's'}:`;
            const out = rows.map(m => `#${m.id} ${m.name}: ${m.text}${m.image ? ' [image]' : ''}`).join('\n');
            const tail = n && rows.length === n ? `\n…paged — before #${rows[0].id} for older, after #${rows.at(-1).id} for newer` : '';
            return `${head}\n` + out + tail;
        },
    },
    memory_search: {
        def: {
            type: 'function',
            function: {
                name: 'memory_search',
                description: 'Search this chat\'s long-term memories when you half-remember something — shared facts plus your own card\'s notes, including folded story beats and retired rows (marked). `days`/`since`/`until` bound when the memory was stored. Each hit carries `chat #N` — the message it was stored after; page `history` before/after that id to read the transcript around it.',
                parameters: {
                    type: 'object',
                    properties: {
                        query: { type: 'string', description: 'What to recall — matched against memory content and trigger keywords' },
                        days: { type: 'integer', description: 'Only memories stored in the last N days — use for "yesterday", "last week", "a month ago"' },
                        since: { type: 'string', description: 'YYYY-MM-DD — only memories stored on/after this date' },
                        until: { type: 'string', description: 'YYYY-MM-DD — only memories stored on/before this date' },
                        count: { type: 'integer', description: 'Limit hits — top-N by relevance with a query; on a bare window, oldest-N from a start bound (newest-N for until-only) — default 50' },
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
            const n = Math.max(Number(count) || 0, 0);
            const { d, sD, uD, err, parts } = parseWindow({ days, since, until });
            if (err) return err;
            if (!q && !d && !sD && !uD) return 'Error: give a query or a date window — what are you trying to recall?';
            const wh = [`rm.rooms_id_fk=?`,
                CARD_VISIBLE('m.')];
            const args = [roomId, cardId || 0];
            if (d) { wh.push("m.created >= datetime('now', ?)"); args.push(`-${d} days`); }
            if (sD) { wh.push('m.created >= ?'); args.push(sD); }
            if (uD) { wh.push('m.created <= ?'); args.push(`${uD} 23:59:59`); }
            const rows = db.prepare(`SELECT m.memories_id_pk AS id, m.content, m.type, m.created,
                    m.superseded_by_memories_id_fk AS sup, m.invalidated_at_msg AS inv, a.title AS arc,
                    (SELECT GROUP_CONCAT(mt.word,', ') FROM memory_triggers mt WHERE mt.memories_id_fk=m.memories_id_pk) AS triggers,
                    (SELECT GROUP_CONCAT(c.name,', ') FROM memory_cards mc JOIN cards c ON c.cards_id_pk=mc.cards_id_fk WHERE mc.memories_id_fk=m.memories_id_pk) AS forCards
                FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
                LEFT JOIN room_arcs a ON a.room_arcs_id_pk=m.room_arcs_id_fk
                WHERE ${wh.join(' AND ')}`)
                .all(...args);
            // FTS5 (porter-stemmed) does recall + ranking over content:
            // terms are AND'd — every word must hit — with an OR pass
            // only when the strict query found nothing (a sloppy extra
            // word shouldn't sink a real memory). ftsClause expands each
            // term to its irregular-forms group ("fell" → "fell" OR
            // "fall" OR "fallen") — stemming alone can't. bm25() weighs rare
            // words heavy, so a name used constantly can't flood the
            // tail. Trigger words and arc titles aren't in the index —
            // rows matching only there join as extras after ranked hits.
            // A date-window-only call pages from the window's bound like
            // history does: days/since take the oldest N (forward page);
            // until-only stays newest-N.
            const terms = ftsTerms(q);
            const rank = new Map(ftsIds('memories_fts', q ? terms : [], 300).map((id, i) => [id, i]));
            const fwd = !q && (d || sD);
            const scored = q
                ? rows.filter(m => rank.has(m.id)
                        || terms.some(w => wordHit(`${m.triggers || ''} ${m.arc || ''}`.toLowerCase(), w)))
                    .map(m => ({ m }))
                    .sort((a, b) => (rank.get(a.m.id) ?? 1e9) - (rank.get(b.m.id) ?? 1e9) || b.m.id - a.m.id)
                : rows.map(m => ({ m })).sort((a, b) => fwd ? a.m.id - b.m.id : b.m.id - a.m.id);
            const hits = scored.slice(0, n || 50);
            if (!q && !fwd) hits.reverse(); // window browse reads oldest → newest
            const window = parts.join(', ');
            if (!hits.length) return `No memories${q ? ` matching "${q}"` : ''}${window ? ` ${window}` : ''} in this chat.`;
            // Anchor each hit to the transcript: the newest message at or
            // before `created` sits inside the extraction window, so
            // `chat #N` is a `history before/after` breadcrumb back to
            // the source lines — derived, so it works on old memories too.
            const msgAt = db.prepare('SELECT MAX(messages_id_pk) AS id FROM messages WHERE rooms_id_fk=? AND send_date<=?');
            for (const h of hits) h.m.chatmsg = msgAt.get(roomId, h.m.created)?.id;
            const stamp = m => m.type === 'event' && m.created ? `(${m.created.slice(0, 16)}) ` : '';
            const line = ({ m }) => {
                const tag = [];
                if (m.arc) tag.push(`story: ${m.arc}`);
                if (m.forCards) tag.push(`for: ${m.forCards}`);
                if (m.triggers) tag.push(`triggers: ${m.triggers}`);
                if (m.sup) tag.push((m.sup === m.id ? 'retired' : 'superseded') + (m.inv ? ` at chat #${m.inv}` : ''));
                if (m.chatmsg) tag.push(`chat #${m.chatmsg}`);
                return `#${m.id} [${m.type}] ${stamp(m)}${m.content}${tag.length ? ` (${tag.join(' · ')})` : ''}`;
            };
            const spec = [q && `"${q}"`, window].filter(Boolean).join(', ');
            const head = `${spec} — ${scored.length > hits.length ? `${hits.length} of ${scored.length}` : hits.length} ${scored.length === 1 ? 'memory' : 'memories'}:`;
            return `${head}\n` + hits.map(line).join('\n');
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
            const { u, err } = validHttpUrl(url);
            if (err === 'bad url') return 'Error: bad url';
            if (err) return 'Error: http(s) urls only';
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
                return text.length > FETCH_MAX_OUT ? `${text.slice(0, FETCH_MAX_OUT)}\n…(truncated)` : text;
            } catch (e) { return `Error: fetch failed — ${e.message}`; }
        },
    },
    github: {
        def: {
            type: 'function',
            function: {
                name: 'github',
                description: 'Read a public GitHub repository: action=info (default), tree, file (needs path), issues/pulls/commits (lists), pr/issue/commit (drill into one — needs number or sha), diff (the actual patch text — number=PR, sha=commit), branches. Public repos only.',
                parameters: {
                    type: 'object',
                    properties: {
                        repo: { type: 'string', description: '"owner/name", e.g. "XanthiaJo/BOLLOCKS"' },
                        action: { type: 'string', enum: ['info', 'tree', 'file', 'issues', 'pulls', 'commits', 'issue', 'pr', 'commit', 'diff', 'branches'], description: 'What to read — default: info' },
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
            const acts = ['info', 'tree', 'file', 'issues', 'pulls', 'commits', 'issue', 'pr', 'commit', 'diff', 'branches'];
            if (!acts.includes(action)) return `Error: unknown action "${action}" — one of: ${acts.join(', ')}`;
            if (action === 'file' && !String(fp).trim()) return 'Error: action=file needs a path';
            if (['issue', 'pr'].includes(action) && !Number(number)) return `Error: action=${action} needs a number`;
            if (action === 'diff' && !Number(number) && !String(sha || '').trim()) return 'Error: action=diff needs a PR number or a commit sha';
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
                    return out + (t.truncated ? '\n…(GitHub truncated this tree — narrow it with path)' : '');
                }
                if (action === 'file') {
                    const f = await ghFetch(`/repos/${r}/contents/${String(fp).trim().replace(/^\/+/, '')}?ref=${encodeURIComponent(ref)}`);
                    if (Array.isArray(f)) // path was a directory — list it
                        return f.map(e => `${e.type === 'dir' ? 'd' : 'f'} ${e.path}`).join('\n');
                    if (f.encoding !== 'base64' || f.content == null)
                        return `Error: can't read ${fp} (${f.encoding || 'unknown encoding'})`;
                    return Buffer.from(f.content, 'base64').toString('utf8');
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
                            lines.push(`${c.user?.login || '?'}: ${(c.body || '').replace(/\s+/g, ' ')}`);
                    }
                    return lines.join('\n');
                }
                if (action === 'pr') {
                    const p = await ghFetch(`/repos/${r}/pulls/${Number(number)}`);
                    const files = await ghFetch(`/repos/${r}/pulls/${p.number}/files?per_page=30`).catch(() => []);
                    const reviews = await ghFetch(`/repos/${r}/pulls/${p.number}/reviews?per_page=10`).catch(() => []);
                    const lines = [
                        `#${p.number} ${p.title} — ${p.merged_at ? 'merged' : p.state}, opened by ${p.user?.login || '?'} ${(p.created_at || '').slice(0, 10)}`,
                        `${p.head?.ref || '?'} → ${p.base?.ref || '?'} · +${p.additions ?? '?'} −${p.deletions ?? '?'} · ${p.changed_files ?? '?'} files`,
                        (p.body || '').trim(),
                    ];
                    if (files.length) {
                        lines.push('', '— files —');
                        for (const f of files) lines.push(`${f.status} ${f.filename} (+${f.additions} −${f.deletions})`);
                    }
                    if (reviews.length) {
                        lines.push('', '— reviews —');
                        for (const rv of reviews)
                            lines.push(`${rv.user?.login || '?'} ${String(rv.state || '').toLowerCase()}${rv.body ? `: ${rv.body.replace(/\s+/g, ' ')}` : ''}`);
                    }
                    return lines.filter(Boolean).join('\n');
                }
                // The actual patch text — pr/commit only carry the stats
                // around it. GitHub omits `patch` on binary files and very
                // large diffs, and caps the files list itself on huge PRs.
                if (action === 'diff') {
                    let label = `#${Number(number)}`, files = null;
                    if (Number(number)) {
                        files = await ghFetch(`/repos/${r}/pulls/${Number(number)}/files?per_page=100`);
                    } else {
                        const c = await ghFetch(`/repos/${r}/commits/${encodeURIComponent(String(sha).trim())}`);
                        label = String(c.sha || sha).slice(0, 10); // resolved sha, not the short input
                        files = c.files;
                    }
                    if (!files?.length) return `No patch for ${label}.`;
                    const parts = [`${label} — ${files.length} file${files.length === 1 ? '' : 's'} changed`];
                    for (const f of files) {
                        parts.push('', `${f.status} ${f.filename} (+${f.additions} −${f.deletions})`,
                            f.patch || '(no patch — binary or too large for GitHub to inline)');
                    }
                    return parts.join('\n');
                }
                if (action === 'commit') {
                    const c = await ghFetch(`/repos/${r}/commits/${encodeURIComponent(String(sha).trim())}`);
                    return [
                        `${c.sha.slice(0, 10)} — ${c.commit?.author?.name || '?'}, ${(c.commit?.author?.date || '').slice(0, 10)}`,
                        (c.commit?.message || '').trim(),
                        `+${c.stats?.additions ?? '?'} −${c.stats?.deletions ?? '?'} · ${(c.files || []).length} files`,
                        ...(c.files || []).map(f => `${f.status} ${f.filename} (+${f.additions} −${f.deletions})`),
                    ].join('\n');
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
