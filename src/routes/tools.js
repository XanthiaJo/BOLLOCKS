// Tool routes: registry + the user's custom HTTP tools (custom_tools).
import { db } from '../db.js';
import { send, readBody, validHttpUrl } from '../lib/util.js';
import { ownsProfile } from '../lib/access.js';
import { TOOLS } from '../lib/tooldefs.js';
import { searchBackends, setSearchBackends, paramOverrides, setParamOverrides, withParamOverride, toolCfg, setToolCfg, toolConns, setToolConns, toolMaxHops, setToolMaxHops, toolSystemPrompt, setToolSystemPrompt, toolDirect, setToolDirect, TOOL_USE_DEFAULT, PROC_DEFAULT } from '../lib/toolcfg.js';
import { customToolsFor } from '../lib/tools.js';
import { imgPrefs, setImgPrefs, DESCRIBE } from '../lib/vision.js';

const NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const PARAM_RE = /^[\w-]{1,64}$/;
const PARAM_TYPES = ['string', 'number', 'integer', 'boolean'];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

// Request body → {parameters, config} JSON for storage, or an error string.
// params arrive as [{name,type,required,description}] — the server builds
// the JSON schema so the stored shape is always canonical. procProfileId+
// procPrompt route the raw result through a cheap model first.
function toolSpec(b, uid) {
    if (!NAME_RE.test(b.name || '')) return 'name must be 1-64 chars: letters, digits, _ or - (start with a letter)';
    if (TOOLS[b.name]) return `name "${b.name}" is a built-in tool`;
    if (!String(b.description || '').trim()) return 'description required';
    const params = Array.isArray(b.params) ? b.params : [];
    const properties = {}, required = [];
    for (const p of params) {
        const n = String(p?.name || '').trim();
        if (!PARAM_RE.test(n)) return `bad parameter name: ${p?.name}`;
        if (properties[n]) return `duplicate parameter: ${n}`;
        const type = PARAM_TYPES.includes(p?.type) ? p.type : 'string';
        properties[n] = { type, ...(p?.description ? { description: String(p.description) } : {}) };
        if (p?.required) required.push(n);
    }
    const parameters = { type: 'object', properties, ...(required.length ? { required } : {}) };

    const method = String(b.method || 'GET').toUpperCase();
    if (!METHODS.includes(method)) return `method must be one of ${METHODS.join('/')}`;
    // Templates make the url unparseable — blank {{…}} holes, then validate.
    const urlProbe = String(b.url || '').replace(/\{\{[^}]*\}\}/g, 'x');
    const { err } = validHttpUrl(urlProbe);
    if (err === 'bad url') return 'url must be a valid http(s) URL';
    if (err) return 'url must be http(s)';
    let headers = {};
    if (b.headers && typeof b.headers === 'object')
        for (const [k, v] of Object.entries(b.headers)) headers[k] = String(v);
    const procProfileId = b.procProfileId ? Number(b.procProfileId) : null;
    const procPrompt = String(b.procPrompt || '').trim();
    if (procProfileId && !ownsProfile(uid, procProfileId))
        return 'unknown processor profile';
    const config = {
        method, url: String(b.url || ''), headers,
        ...(b.body ? { body: String(b.body) } : {}),
        // Blank prompt stays blank — procFor falls back to PROC_DEFAULT.
        ...(procProfileId ? { proc_profile_id: procProfileId, proc_prompt: procPrompt.slice(0, 2000),
            ...(b.procAppend ? { proc_append: 1 } : {}) } : {}),
    };
    return { parameters, config };
}

// Search-backend body → {url, U, spec} or {error}. The url is a template
// for spec-backed backends ({{query}} etc.) — validate the *shape*, not
// literal parseability of a template. spec opts the entry out of
// host-sniffing into the generic JSON runner — see lib/tools.js
// jsonBackend; results path is the one required key.
function backendSpec(b) {
    const url = String(b.apiUrl || b.url || '').trim();
    const { u: U, err: uerr } = validHttpUrl(url.replace(/\{\{\w+\}\}/g, 'x'));
    if (uerr === 'bad url') return { error: 'apiUrl must be a valid http(s) URL' };
    if (uerr) return { error: 'apiUrl must be http(s)' };
    let spec = null;
    if (b.spec !== undefined && b.spec !== null) {
        if (typeof b.spec !== 'object' || Array.isArray(b.spec))
            return { error: 'spec must be an object' };
        if (typeof b.spec.results !== 'string' || !/^[\w.]+$/.test(b.spec.results))
            return { error: 'spec.results must be a dotted path like "web.results"' };
        spec = {};
        for (const k of ['header', 'param', 'results', 'title', 'desc', 'link'])
            if (b.spec[k] !== undefined) {
                if (typeof b.spec[k] !== 'string' || !/^[\w.-]*$/.test(b.spec[k]))
                    return { error: `spec.${k} must be a plain name` };
                if (b.spec[k]) spec[k] = b.spec[k];
            }
        if (b.spec.method !== undefined) {
            const m = String(b.spec.method).toUpperCase();
            if (m !== 'GET' && m !== 'POST') return { error: 'spec.method must be GET or POST' };
            spec.method = m;
        }
        if (b.spec.body !== undefined) {
            if (typeof b.spec.body !== 'string' || !b.spec.body.trim())
                return { error: 'spec.body must be a non-empty template string' };
            spec.body = b.spec.body;
        }
    }
    return { url, U, spec };
}

export default {
    // Tools settings tab — built-in registry, the user's custom tools, and
    // which web_search backends are configured (search conns, env fallbacks).
    'GET /api/tools': async (req, res, u) => {
        const profName = db.prepare('SELECT name FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?');
        const searchConns = searchBackends(u.users_id_pk)
            .map((b, i) => ({ id: i, name: b.name, url: b.url, has_key: !!b.key, spec: b.spec || null }));
        const ov = paramOverrides(u.users_id_pk);
        const tcfg = toolCfg(u.users_id_pk);
        const conns = toolConns(u.users_id_pk);
        const pname = id => id ? profName.get(id, u.users_id_pk)?.name || null : null;
        send(res, 200, {
            tools: Object.entries(TOOLS).map(([name, t]) => ({
                name, description: t.def?.function?.description || '',
                parameters: withParamOverride(t.def, ov[name])?.function?.parameters || null,
                overridden: !!ov[name],
                conns: Array.isArray(conns[name]) ? conns[name] : [],
                proc: tcfg[name] ? { profile_id: tcfg[name].proc_profile_id, profile_name: pname(tcfg[name].proc_profile_id), prompt: tcfg[name].proc_prompt, append: !!tcfg[name].proc_append } : null,
            })),
            customTools: customToolsFor(u.users_id_pk)
                .map(t => ({ ...t, conns: Array.isArray(conns[t.name]) ? conns[t.name] : [] })),
            img: imgPrefs(u.users_id_pk),
            maxHops: toolMaxHops(u.users_id_pk),
            // Connections flagged for direct call style — real function
            // defs in the request instead of the use_tool catalog.
            direct: toolDirect(u.users_id_pk),
            // The built-in prompts the override boxes fall back to — the
            // editors show them as placeholder text inside the input.
            procDefault: PROC_DEFAULT, imgDefault: DESCRIBE, toolPromptDefault: TOOL_USE_DEFAULT,
            toolSystemPrompt: toolSystemPrompt(u.users_id_pk),
            backends: {
                searchConns,
                // No env fallbacks — the user's saved list is the whole chain.
            },
        });
    },
    'POST /api/tools': async (req, res, u) => {
        const b = await readBody(req);
        const spec = toolSpec(b, u.users_id_pk);
        if (typeof spec === 'string') return send(res, 400, { error: spec });
        const dup = db.prepare('SELECT 1 FROM custom_tools WHERE users_id_fk=? AND name=?').get(u.users_id_pk, b.name);
        if (dup) return send(res, 400, { error: `you already have a tool named "${b.name}"` });
        const id = db.prepare('INSERT INTO custom_tools (users_id_fk,name,description,parameters,config) VALUES (?,?,?,?,?)')
            .run(u.users_id_pk, b.name, String(b.description).trim(), JSON.stringify(spec.parameters), JSON.stringify(spec.config)).lastInsertRowid;
        send(res, 200, { id });
    },
    'POST /api/tools/update': async (req, res, u) => {
        const b = await readBody(req);
        const { id: toolId, ...fields } = b;
        const row = db.prepare('SELECT * FROM custom_tools WHERE tool_id_pk=? AND users_id_fk=?').get(toolId, u.users_id_pk);
        if (!row) return send(res, 404, { error: 'not found' });
        // Merge over the stored spec so partial payloads keep their fields.
        const p = JSON.parse(row.parameters || '{}'), c = JSON.parse(row.config || '{}');
        const merged = {
            name: row.name, description: row.description,
            params: Object.entries(p.properties || {}).map(([n, v]) => ({
                name: n, type: v.type, required: (p.required || []).includes(n), description: v.description || '',
            })),
            method: c.method, url: c.url, headers: c.headers, body: c.body,
            procProfileId: c.proc_profile_id, procPrompt: c.proc_prompt, procAppend: c.proc_append,
        };
        for (const [k, v] of Object.entries(fields)) if (v !== undefined) merged[k] = v;
        const spec = toolSpec(merged, u.users_id_pk);
        if (typeof spec === 'string') return send(res, 400, { error: spec });
        const dup = db.prepare('SELECT 1 FROM custom_tools WHERE users_id_fk=? AND name=? AND tool_id_pk!=?').get(u.users_id_pk, merged.name, toolId);
        if (dup) return send(res, 400, { error: `you already have a tool named "${merged.name}"` });
        db.prepare('UPDATE custom_tools SET name=?,description=?,parameters=?,config=? WHERE tool_id_pk=?')
            .run(merged.name, String(merged.description).trim(), JSON.stringify(spec.parameters), JSON.stringify(spec.config), toolId);
        send(res, 200, { ok: true });
    },
    // Built-in parameter overrides — retune type/required/description per
    // user (names are locked: run() destructures them). {tool, params} saves,
    // {tool, reset:true} restores the registry schema.
    'POST /api/tools/params': async (req, res, u) => {
        const b = await readBody(req);
        const t = TOOLS[b.tool];
        if (!t) return send(res, 404, { error: 'unknown tool' });
        const map = paramOverrides(u.users_id_pk);
        if (b.reset) {
            delete map[b.tool];
        } else {
            const base = t.def.function.parameters?.properties || {};
            if (!Array.isArray(b.params)) return send(res, 400, { error: 'params must be an array' });
            const seen = new Set(), clean = [];
            for (const p of b.params) {
                const n = String(p?.name || '').trim();
                if (!base[n]) return send(res, 400, { error: `unknown parameter: ${n || '(blank)'}` });
                if (seen.has(n)) return send(res, 400, { error: `duplicate parameter: ${n}` });
                seen.add(n);
                clean.push({
                    name: n,
                    type: PARAM_TYPES.includes(p?.type) ? p.type : 'string',
                    required: !!p?.required,
                    description: String(p?.description || '').slice(0, 300),
                });
            }
            map[b.tool] = clean;
        }
        setParamOverrides(u.users_id_pk, map);
        send(res, 200, { ok: true });
    },
    // Built-in result processing — {tool, procProfileId, procPrompt} routes
    // the raw tool result through a cheap model first. procProfileId null
    // disables it.
    'POST /api/tools/config': async (req, res, u) => {
        const b = await readBody(req);
        if (!TOOLS[b.tool]) return send(res, 404, { error: 'unknown tool' });
        const map = toolCfg(u.users_id_pk);
        const pid = b.procProfileId ? Number(b.procProfileId) : null;
        const prompt = String(b.procPrompt || '').trim();
        if (pid) {
            if (!ownsProfile(u.users_id_pk, pid))
                return send(res, 400, { error: 'unknown processor profile' });
            // Blank prompt stays blank — procFor falls back to PROC_DEFAULT.
            map[b.tool] = { proc_profile_id: pid, proc_prompt: prompt.slice(0, 2000), ...(b.procAppend ? { proc_append: 1 } : {}) };
        } else delete map[b.tool];
        setToolCfg(u.users_id_pk, map);
        send(res, 200, { ok: true });
    },
    // Invocation gate — which api_profiles may call a tool (built-in or
    // custom). {name, conns:[profileIds]}; an empty list unbinds it.
    'POST /api/tools/conns': async (req, res, u) => {
        const b = await readBody(req);
        const name = String(b.name || '');
        const known = TOOLS[name] || db.prepare('SELECT 1 FROM custom_tools WHERE users_id_fk=? AND name=?').get(u.users_id_pk, name);
        if (!known) return send(res, 404, { error: 'unknown tool' });
        const ids = [...new Set((Array.isArray(b.conns) ? b.conns : []).map(Number).filter(Number.isInteger))];
        if (ids.some(id => !ownsProfile(u.users_id_pk, id))) return send(res, 400, { error: 'unknown profile' });
        const map = toolConns(u.users_id_pk);
        if (ids.length) map[name] = ids; else delete map[name];
        setToolConns(u.users_id_pk, map);
        send(res, 200, { ok: true });
    },
    // The same gate, transposed for the Connection page: {conn, tools:[names]}
    // rewrites one connection's whole tool set — it's removed from every
    // other tool's list, then added to the named ones.
    'POST /api/tools/connTools': async (req, res, u) => {
        const b = await readBody(req);
        const pid = Number(b.conn);
        if (!ownsProfile(u.users_id_pk, pid))
            return send(res, 404, { error: 'unknown profile' });
        const names = [...new Set((Array.isArray(b.tools) ? b.tools : []).map(String))];
        const known = n => TOOLS[n] || db.prepare('SELECT 1 FROM custom_tools WHERE users_id_fk=? AND name=?').get(u.users_id_pk, n);
        if (names.some(n => !known(n))) return send(res, 400, { error: 'unknown tool' });
        const map = toolConns(u.users_id_pk);
        for (const k of Object.keys(map)) map[k] = map[k].filter(id => id !== pid);
        for (const n of names) map[n] = [...(map[n] || []), pid];
        for (const k of Object.keys(map)) if (!map[k].length) delete map[k];
        setToolConns(u.users_id_pk, map);
        send(res, 200, { ok: true });
    },
    // Call style — {conn, style:'catalog'|'direct'} flags/unflags a
    // connection for real function defs in the request
    // (users.settings.tool_direct); the Tools page's per-connection rows.
    'POST /api/tools/style': async (req, res, u) => {
        const b = await readBody(req);
        const pid = Number(b.conn);
        if (!ownsProfile(u.users_id_pk, pid))
            return send(res, 404, { error: 'unknown profile' });
        if (b.style !== 'catalog' && b.style !== 'direct')
            return send(res, 400, { error: 'style must be catalog or direct' });
        const dl = toolDirect(u.users_id_pk).filter(id => id !== pid);
        if (b.style === 'direct') dl.push(pid);
        setToolDirect(u.users_id_pk, dl);
        send(res, 200, { ok: true, direct: toolDirect(u.users_id_pk) });
    },
    // Per-user tool-use system prompt. Blank resets to the generated built-in.
    'POST /api/tools/prompt': async (req, res, u) => {
        const b = await readBody(req);
        if (typeof b.prompt !== 'string') return send(res, 400, { error: 'prompt must be text' });
        if (b.prompt.length > 12000) return send(res, 400, { error: 'prompt must be 12000 characters or fewer' });
        setToolSystemPrompt(u.users_id_pk, b.prompt);
        send(res, 200, { ok: true });
    },
    // Reply-loop budget — {maxHops} is user-wide, 1..20 tool-result rounds.
    'POST /api/tools/hops': async (req, res, u) => {
        const b = await readBody(req);
        try {
            setToolMaxHops(u.users_id_pk, b.maxHops);
            send(res, 200, { ok: true, maxHops: toolMaxHops(u.users_id_pk) });
        } catch (e) { send(res, 400, { error: String(e.message || e) }); }
    },
    // Chat images — the user's caption worker (the connection paying for
    // describe calls) + their describe-prompt override. Replaces
    // api_profiles.is_vision.
    'POST /api/tools/image': async (req, res, u) => {
        const b = await readBody(req);
        const worker = b.worker ? Number(b.worker) : null;
        if (worker && !ownsProfile(u.users_id_pk, worker)) return send(res, 400, { error: 'unknown profile' });
        setImgPrefs(u.users_id_pk, worker, b.prompt, b.append);
        send(res, 200, { ok: true });
    },
    'POST /api/tools/delete': async (req, res, u) => {
        const b = await readBody(req);
        db.prepare('DELETE FROM custom_tools WHERE tool_id_pk=? AND users_id_fk=?').run(b.id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    // web_search backends — users.settings.search_backends [{name,url,key}].
    'POST /api/tools/backend': async (req, res, u) => {
        const b = await readBody(req);
        const v = backendSpec(b);
        if (v.error) return send(res, 400, { error: v.error });
        const list = searchBackends(u.users_id_pk);
        list.push({ name: String(b.name || '').trim() || v.U.host, url: v.url, key: String(b.key || ''), ...(v.spec ? { spec: v.spec } : {}) });
        setSearchBackends(u.users_id_pk, list);
        send(res, 200, { ok: true });
    },
    // In-place edit — index-addressed like delete. name/url are always
    // replaced; key omitted keeps the stored one ('' clears it);
    // spec omitted keeps it, null removes it (back to host-sniffing).
    'POST /api/tools/backend/update': async (req, res, u) => {
        const b = await readBody(req);
        const list = searchBackends(u.users_id_pk);
        if (!Number.isInteger(b.index) || b.index < 0 || b.index >= list.length) return send(res, 404, { error: 'not found' });
        const v = backendSpec(b);
        if (v.error) return send(res, 400, { error: v.error });
        const cur = list[b.index];
        list[b.index] = {
            name: String(b.name || '').trim() || v.U.host, url: v.url,
            key: b.key === undefined ? (cur.key || '') : String(b.key),
            ...(b.spec === undefined ? (cur.spec ? { spec: cur.spec } : {}) : (v.spec ? { spec: v.spec } : {})),
        };
        setSearchBackends(u.users_id_pk, list);
        send(res, 200, { ok: true });
    },
    'POST /api/tools/backend/delete': async (req, res, u) => {
        const b = await readBody(req);
        const list = searchBackends(u.users_id_pk);
        if (!Number.isInteger(b.index) || b.index < 0 || b.index >= list.length) return send(res, 404, { error: 'not found' });
        list.splice(b.index, 1);
        setSearchBackends(u.users_id_pk, list);
        send(res, 200, { ok: true });
    },
};
