// Tool functions offered to tool-capable models on the reply path.
// The owner binds a tool to the connections that may call it on the
// Tools page — users.settings.tool_conns is {toolName: [api_profile
// ids]}; extraction/state/sweep calls never see tools.
//
// web_search backends: the connection owner's search_backends
// (users.settings — managed on the Tools page), first hit wins on
// error/empty. An entry's spec selects the generic JSON runner; without
// one the entry is a SearXNG base url (formats:[json] in settings.yml).
import { db } from '../db.js';
import { validHttpUrl } from './util.js';
import { llmCall } from './llm.js';
import { TOOLS } from './tooldefs.js';
import { toolConns, paramOverrides, withParamOverride, toolCfg, PROC_DEFAULT, isToolDirect } from './toolcfg.js';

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
    const { u, err } = validHttpUrl(renderTpl(String(cfg.url || ''), args, true));
    if (err === 'bad url') throw new Error('bad url');
    if (err) throw new Error('url must be http(s)');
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
// against the registry + their custom tools. Catalog mode collapses them
// into the single use_tool def (schemas via describe:true); a direct-mode
// connection (users.settings.tool_direct) gets the real defs so the model
// emits e.g. github({…}) in one hop — use_tool stays offered as the index
// fallback, and the shipped defs drop their function-level description:
// the names and per-param docs carry the meaning, the prose is billable
// noise on every request. Empty → no tools offered.
export function toolsFor(conn) {
    const defs = toolDefsFor(conn);
    if (!defs.length) return [];
    if (isToolDirect(conn))
        return [...defs.map(d => {
            const def = JSON.parse(JSON.stringify(d.def));
            delete def.function.description;
            return def;
        }), JSON.parse(JSON.stringify(USE_TOOL))];
    return [JSON.parse(JSON.stringify(USE_TOOL))];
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
