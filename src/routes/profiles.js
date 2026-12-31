// Connection routes: API profiles, memory profiles, /models proxy.
import { db, userSettings, setUserSetting } from '../db.js';
import { send, readBody } from '../lib/util.js';
import { llmFetch } from '../lib/llm.js';
import { validateSampling, storedSampling, saveProfileSampling, deleteProfileSampling } from '../lib/sampling.js';
import { chatBudget, saveChatBudget, deleteChatBudget } from '../lib/chatbudget.js';
import { MEM_EXTRACT_PROMPT, MEM_STATE_PROMPT, MEM_SWEEP_PROMPT, MEM_CLOSE_PROMPT, MEM_ARC_MEMBERS_PROMPT, MEM_PROFILE_FIELDS, MEM_PROMPT_FIELDS, PROMPT_BLOCKS } from '../lib/memprompts.js';
import { MEM_ACT_LEVELS, MEM_ACT_DEFAULT } from '../lib/mempass.js';

// mem_* column → request value; MEM_PROFILE_FIELDS order drives the
// generated INSERT/UPDATE column lists so they can never drift apart.
const MEM_VALS = {
    mem_every: b => b.every ?? 10, mem_budget: b => b.budget ?? 800,
    mem_max: b => b.max ?? 50, mem_max_fact: b => b.maxFact ?? 15,
    mem_max_event: b => b.maxEvent ?? 15, mem_max_relationship: b => b.maxRel ?? 15,
    mem_max_preference: b => b.maxPref ?? 15, mem_extraction_prompt: b => b.extractionPrompt || '',
    mem_context_threshold: b => b.contextThreshold ?? 80, mem_response_length: b => b.responseLength ?? 2000,
    mem_gen_budget: b => b.genBudget ?? 2000, mem_unlimited: b => b.unlimited ? 1 : 0,
    mem_unified: b => (b.unified ?? 1) ? 1 : 0, mem_triggers: b => (b.triggers ?? 1) ? 1 : 0,
    mem_autotune: b => b.autotune ? 1 : 0, mem_refresh: b => b.refresh ?? 1,
    mem_activity: b => b.activity ? 1 : 0,
    mem_act_extract: b => actLvl('extract', b.actExtract, b.activityDetail),
    mem_act_state: b => actLvl('state', b.actState, b.activityDetail),
    mem_act_sweep: b => actLvl('sweep', b.actSweep, b.activityDetail),
    mem_act_audit: b => actLvl('audit', b.actAudit, b.activityDetail),
    mem_act_arc: b => actLvl('arc', b.actArc, b.activityDetail),
    extraction_api_profiles_id_fk: b => b.profileId || null,
    mem_canon_budget: b => b.canonBudget ?? 800, mem_max_arcs: b => b.maxArcs ?? 10,
    mem_arc_budget: b => b.arcBudget ?? 700, arc_api_profiles_id_fk: b => b.arcProfileId || null,
    mem_state: b => b.state ? 1 : 0, mem_state_every: b => b.stateEvery ?? 1,
    mem_max_state: b => b.maxState ?? 30, mem_prune_messages: b => b.pruneMessages ?? 50,
    mem_state_budget: b => b.stateBudget ?? 400, mem_state_prompt: b => b.statePrompt || '',
    mem_readonly: b => b.readonly ? 1 : 0,
    mem_sweep: b => b.sweep ? 1 : 0, mem_sweep_every: b => b.sweepEvery ?? 5,
    sweep_api_profiles_id_fk: b => b.sweepProfileId || null,
    mem_sweep_prompt: b => b.sweepPrompt || '',
    mem_close_prompt: b => b.closePrompt || '',
    mem_arc_members_prompt: b => b.arcMembersPrompt || '',
    mem_recent: b => b.recent ?? 3,
    mem_prompt_append: b => JSON.stringify((Array.isArray(b.promptAppend) ? b.promptAppend : [])
        .filter(f => MEM_PROMPT_FIELDS.includes(f))),
};
// A per-pass activity level: an offered level wins; the legacy
// activityDetail flag still forces the pass's top level; else its default.
const actLvl = (pass, v, legacyDetail) =>
    MEM_ACT_LEVELS[pass].includes(v) ? v : (legacyDetail ? MEM_ACT_LEVELS[pass].at(-1) : MEM_ACT_DEFAULT[pass]);
const memArgs = b => MEM_PROFILE_FIELDS.map(f => MEM_VALS[f](b));

// Connection groups live in users.settings.conn_groups — an ordered
// name list so empty groups can exist and order/names persist even
// when no profile currently carries the label.
const connGroups = uid => userSettings(uid).conn_groups || [];
const setConnGroups = (uid, groups) => setUserSetting(uid, 'conn_groups', groups);
// Profiles may name a group nobody registered (typed freehand, or a
// stale label after a rename raced) — keep the list a superset.
const allGroups = uid => {
    const g = connGroups(uid);
    for (const r of db.prepare("SELECT DISTINCT grp FROM api_profiles WHERE users_id_fk=? AND grp!=''").all(uid))
        if (!g.includes(r.grp)) g.push(r.grp);
    return g;
};

// Chat profiles: named presets of chat-behavior settings (spontaneous
// speech first; more knobs land here as chat settings split off `rooms`).
const CHAT_FIELDS = ['chat_after', 'chat_jitter', 'chat_max_chain'];
const CHAT_VALS = {
    chat_after: b => b.after ?? 300,
    chat_jitter: b => b.jitter ?? 120,
    chat_max_chain: b => b.maxChain ?? 3,
};
const chatArgs = b => CHAT_FIELDS.map(f => CHAT_VALS[f](b));

export default {
    'POST /api/models': async (req, res, u) => {
        const b = await readBody(req);
        let apiUrl = b.apiUrl || '', key = b.key || '', headers = b.headers;
        if (b.profileId) {
            const p = db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(b.profileId, u.users_id_pk);
            if (p) { apiUrl = apiUrl || p.api_url; key = key || p.key; headers = headers === undefined ? p.headers : headers; }
        }
        if (!apiUrl) return send(res, 400, { error: 'api url required' });
        try {
            const r = await fetch(`${apiUrl.replace(/\/$/, '')}/models`, {
                headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}),
                    ...(() => { try { return JSON.parse(headers || '{}'); } catch { return {}; } })() },
            });
            const d = await r.json();
            // OpenAI shape is {data:[{id}]}, but some endpoints answer
            // {models:[...]} or plain string arrays — take whatever exists.
            const list = Array.isArray(d) ? d : (d.data || d.models || []);
            send(res, 200, { models: list.map(m => typeof m === 'string' ? m : (m.id || m.name)).filter(Boolean).sort() });
        } catch (e) { send(res, 502, { error: String(e.message || e) }); }
    },

    // Connection test — fires a minimal chat completion through llmFetch,
    // the same path real calls take (extra_body merged, headers, bearer).
    // Fields resolve like /models: typed values win, the stored profile
    // fills gaps — so a blank key field tests the saved key, and a
    // profileless POST tests a not-yet-saved endpoint.
    'POST /api/profiles/test': async (req, res, u) => {
        const b = await readBody(req);
        const p = b.profileId ? db.prepare('SELECT * FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(b.profileId, u.users_id_pk) : null;
        if (b.profileId && !p) return send(res, 404, { error: 'profile not found' });
        const conn = {
            apiUrl: b.apiUrl || p?.api_url || '',
            key: b.key || p?.key || '',
            headers: b.headers === undefined ? (p?.headers || '{}') : b.headers,
            extra_body: b.extraBody === undefined ? (p?.extra_body || '') : b.extraBody,
        };
        const model = b.model || p?.model || '';
        if (!conn.apiUrl) return send(res, 400, { error: 'api url required' });
        if (!model) return send(res, 400, { error: 'model required' });
        let sampling;
        try { sampling = b.sampling === undefined ? storedSampling(u.users_id_pk, b.profileId) : validateSampling(b.sampling); }
        catch (e) { return send(res, 400, { error: String(e.message || e) }); }
        if ((sampling.seed ?? 0) < 0) delete sampling.seed; // the random sentinel never goes on the wire
        const t0 = Date.now();
        try {
            const r = await llmFetch(conn, {
                model,
                messages: [{ role: 'user', content: 'Reply with just the word ok.' }],
                max_tokens: 8,
                ...sampling,
            }, { signal: AbortSignal.timeout(15000) });
            const d = await r.json().catch(() => null);
            const latency = Date.now() - t0;
            if (!r.ok) return send(res, 200, { ok: false, status: r.status, latency,
                error: (typeof d?.error === 'object' ? d.error?.message : d?.error) || d?.message || r.statusText || `http ${r.status}` });
            const reply = d?.choices?.[0]?.message?.content?.trim() || '';
            send(res, 200, { ok: true, status: r.status, latency, reply,
                finish: d?.choices?.[0]?.finish_reason || '', usage: d?.usage || null });
        } catch (e) {
            send(res, 200, { ok: false, latency: Date.now() - t0,
                error: e.name === 'TimeoutError' ? 'timed out (15s)' : String(e.message || e) });
        }
    },

    // Sidebar grouping for the connection list: named labels stored per
    // user; rename/delete cascade onto the profiles carrying the label.
    'POST /api/profiles/groups': async (req, res, u) => {
        const b = await readBody(req);
        const name = String(b.name || '').trim(), to = String(b.to || '').trim();
        let groups = connGroups(u.users_id_pk);
        if (b.op === 'add') {
            if (!name) return send(res, 400, { error: 'name required' });
            if (!groups.includes(name)) groups.push(name);
        } else if (b.op === 'rename') {
            const i = groups.indexOf(name);
            if (i < 0 || !to) return send(res, 400, { error: 'unknown group or empty target name' });
            if (!groups.includes(to)) groups[i] = to; else groups.splice(i, 1); // rename onto existing = merge
            db.prepare('UPDATE api_profiles SET grp=? WHERE users_id_fk=? AND grp=?').run(to, u.users_id_pk, name);
        } else if (b.op === 'delete') {
            if (!groups.includes(name)) return send(res, 400, { error: 'unknown group' });
            groups = groups.filter(g => g !== name);
            db.prepare("UPDATE api_profiles SET grp='' WHERE users_id_fk=? AND grp=?").run(u.users_id_pk, name);
        } else return send(res, 400, { error: 'op must be add|rename|delete' });
        setConnGroups(u.users_id_pk, groups);
        send(res, 200, { ok: true, groups });
    },

    'GET /api/profiles': async (req, res, u) => {
        const profiles = db.prepare('SELECT api_profiles_id_pk AS id,name,api_url,model,active,strip_prefix,headers,context_size,max_response,extra_body,grp,(key!=\'\') has_key FROM api_profiles WHERE users_id_fk=? ORDER BY api_profiles_id_pk')
            .all(u.users_id_pk).map(p => ({ ...p, sampling: storedSampling(u.users_id_pk, p.id), chat: chatBudget(u.users_id_pk, p.id) }));
        send(res, 200, { profiles, groups: allGroups(u.users_id_pk) });
    },
    'POST /api/profiles': async (req, res, u) => {
        const b = await readBody(req);
        if (!b.name) return send(res, 400, { error: 'name required' });
        let sampling;
        try { sampling = b.sampling === undefined ? null : validateSampling(b.sampling); }
        catch (e) { return send(res, 400, { error: String(e.message || e) }); }
        const first = !db.prepare('SELECT 1 FROM api_profiles WHERE users_id_fk=?').get(u.users_id_pk);
        const id = db.prepare('INSERT INTO api_profiles (users_id_fk,name,api_url,model,key,active,strip_prefix,grp) VALUES (?,?,?,?,?,?,?,?)')
            .run(u.users_id_pk, b.name, b.apiUrl || '', b.model || '', b.key || '', first ? 1 : 0, b.stripPrefix === false ? 0 : 1, b.grp || '').lastInsertRowid;
        if (sampling !== null) saveProfileSampling(u.users_id_pk, id, sampling);
        if (b.grp) { const g = connGroups(u.users_id_pk); if (!g.includes(b.grp)) setConnGroups(u.users_id_pk, [...g, b.grp]); }
        send(res, 200, { id });
    },
    'POST /api/profiles/duplicate': async (req, res, u) => {
        const b = await readBody(req);
        const p = db.prepare('SELECT * FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(b.id, u.users_id_pk);
        if (!p) return send(res, 404, { error: 'not found' });
        const id = db.prepare('INSERT INTO api_profiles (users_id_fk,name,api_url,model,key,active,strip_prefix,headers,context_size,max_response,extra_body,grp) VALUES (?,?,?,?,?,0,?,?,?,?,?,?)')
            .run(u.users_id_pk, p.name + ' (copy)', p.api_url, p.model, p.key, p.strip_prefix, p.headers, p.context_size, p.max_response, p.extra_body, p.grp || '').lastInsertRowid;
        const sampling = storedSampling(u.users_id_pk, p.api_profiles_id_pk);
        if (Object.keys(sampling).length) saveProfileSampling(u.users_id_pk, id, sampling);
        const chat = chatBudget(u.users_id_pk, p.api_profiles_id_pk);
        if (Object.keys(chat).length) saveChatBudget(u.users_id_pk, id, chat);
        send(res, 200, { id });
    },
    'POST /api/profiles/update': async (req, res, u) => {
        const b = await readBody(req);
        const sets = [], args = [];
        if (b.name !== undefined) { sets.push('name=?'); args.push(b.name); }
        if (b.apiUrl !== undefined) { sets.push('api_url=?'); args.push(b.apiUrl); }
        if (b.model !== undefined) { sets.push('model=?'); args.push(b.model); }
        if (b.headers !== undefined) { sets.push('headers=?'); args.push(b.headers || '{}'); }
        if (b.contextSize !== undefined) { sets.push('context_size=?'); args.push(Number(b.contextSize) || 0); }
        if (b.maxResponse !== undefined) { sets.push('max_response=?'); args.push(b.maxResponse === '' || b.maxResponse === null || !Number.isFinite(+b.maxResponse) ? 2048 : Math.max(0, +b.maxResponse)); }
        if (b.stripPrefix !== undefined) { sets.push('strip_prefix=?'); args.push(b.stripPrefix ? 1 : 0); }
        if (b.extraBody !== undefined) { sets.push('extra_body=?'); args.push(b.extraBody || ''); }
        if (b.sampling !== undefined) {
            try { saveProfileSampling(u.users_id_pk, b.id || b.world_books_id_pk, b.sampling); }
            catch (e) { return send(res, 400, { error: String(e.message || e) }); }
        }
        if (b.chat !== undefined) {
            try { saveChatBudget(u.users_id_pk, b.id || b.world_books_id_pk, b.chat); }
            catch (e) { return send(res, 400, { error: String(e.message || e) }); }
        }
        if (b.grp !== undefined) {
            const grp = String(b.grp || '').trim();
            sets.push('grp=?'); args.push(grp);
            if (grp) { const g = connGroups(u.users_id_pk); if (!g.includes(grp)) setConnGroups(u.users_id_pk, [...g, grp]); }
        }
        if (b.key) { sets.push('key=?'); args.push(b.key); }
        if (sets.length) {
            args.push(b.id || b.world_books_id_pk, u.users_id_pk);
            db.prepare(`UPDATE api_profiles SET ${sets.join(',')} WHERE api_profiles_id_pk=? AND users_id_fk=?`).run(...args);
        }
        send(res, 200, { ok: true });
    },
    'POST /api/profiles/activate': async (req, res, u) => {
        const b = await readBody(req);
        const id = b.id || b.world_books_id_pk;
        db.prepare('UPDATE api_profiles SET active=0 WHERE users_id_fk=?').run(u.users_id_pk);
        db.prepare('UPDATE api_profiles SET active=1 WHERE api_profiles_id_pk=? AND users_id_fk=?').run(id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    'POST /api/profiles/delete': async (req, res, u) => {
        const b = await readBody(req);
        const id = b.id || b.world_books_id_pk;
        db.prepare('UPDATE cards SET api_profiles_id_fk=NULL WHERE api_profiles_id_fk=?').run(id);
        db.prepare('UPDATE mem_profiles SET extraction_api_profiles_id_fk=NULL WHERE extraction_api_profiles_id_fk=?').run(id);
        db.prepare('UPDATE mem_profiles SET arc_api_profiles_id_fk=NULL WHERE arc_api_profiles_id_fk=?').run(id);
        deleteProfileSampling(u.users_id_pk, id);
        deleteChatBudget(u.users_id_pk, id);
        db.prepare('DELETE FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').run(id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    // Smart-memory profiles: named presets of the mem_* room settings.
    'GET /api/memprofiles': async (req, res, u) => {
        const profiles = db.prepare('SELECT * FROM mem_profiles WHERE users_id_fk=? ORDER BY mem_profiles_id_pk').all(u.users_id_pk);
        send(res, 200, { profiles, defaultPrompt: MEM_EXTRACT_PROMPT, defaultStatePrompt: MEM_STATE_PROMPT,
            defaultSweepPrompt: MEM_SWEEP_PROMPT, defaultClosePrompt: MEM_CLOSE_PROMPT, defaultArcMembersPrompt: MEM_ARC_MEMBERS_PROMPT });
    },
    'POST /api/memprofiles': async (req, res, u) => {
        const b = await readBody(req);
        if (!b.name) return send(res, 400, { error: 'name required' });
        const id = db.prepare(`INSERT INTO mem_profiles (users_id_fk,name,${MEM_PROFILE_FIELDS.join(',')})
            VALUES (?,?${',?'.repeat(MEM_PROFILE_FIELDS.length)})`)
            .run(u.users_id_pk, b.name, ...memArgs(b)).lastInsertRowid;
        send(res, 200, { id });
    },
    'POST /api/memprofiles/update': async (req, res, u) => {
        const b = await readBody(req);
        db.prepare(`UPDATE mem_profiles SET name=COALESCE(NULLIF(?,''),name),
            ${MEM_PROFILE_FIELDS.map(f => f + '=?').join(',')}
            WHERE mem_profiles_id_pk=? AND users_id_fk=?`)
            .run(String(b.name ?? '').trim(), ...memArgs(b), b.id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    'POST /api/memprofiles/delete': async (req, res, u) => {
        const b = await readBody(req);
        // Rooms following the deleted profile are re-pointed at another of
        // the SAME user's profiles (NULL = feature-less when none remain).
        // Only the owner's own rooms can legitimately follow.
        db.prepare(`UPDATE rooms SET mem_profiles_id_fk=(SELECT mem_profiles_id_pk FROM mem_profiles WHERE mem_profiles_id_pk<>? AND users_id_fk=? ORDER BY mem_profiles_id_pk LIMIT 1)
            WHERE mem_profiles_id_fk=? AND owner_users_id_fk=?`).run(b.id, u.users_id_pk, b.id, u.users_id_pk);
        // Any other room still pointing at the deleted profile (e.g. a
        // legacy link) falls back to none rather than blocking the delete.
        db.prepare('UPDATE rooms SET mem_profiles_id_fk=NULL WHERE mem_profiles_id_fk=?').run(b.id);
        db.prepare('DELETE FROM mem_profiles WHERE mem_profiles_id_pk=? AND users_id_fk=?').run(b.id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    // Chat profiles: named presets of chat behavior (spontaneous speech
    // cadence + chain cap today — the sweep that reads them is #231).
    'GET /api/chatprofiles': async (req, res, u) => {
        const profiles = db.prepare('SELECT * FROM chat_profiles WHERE users_id_fk=? ORDER BY chat_profiles_id_pk').all(u.users_id_pk);
        send(res, 200, { profiles });
    },
    'POST /api/chatprofiles': async (req, res, u) => {
        const b = await readBody(req);
        if (!b.name) return send(res, 400, { error: 'name required' });
        const id = db.prepare(`INSERT INTO chat_profiles (users_id_fk,name,${CHAT_FIELDS.join(',')})
            VALUES (?,?${',?'.repeat(CHAT_FIELDS.length)})`)
            .run(u.users_id_pk, b.name, ...chatArgs(b)).lastInsertRowid;
        send(res, 200, { id });
    },
    'POST /api/chatprofiles/update': async (req, res, u) => {
        const b = await readBody(req);
        db.prepare(`UPDATE chat_profiles SET name=COALESCE(NULLIF(?,''),name),
            ${CHAT_FIELDS.map(f => f + '=?').join(',')}
            WHERE chat_profiles_id_pk=? AND users_id_fk=?`)
            .run(String(b.name ?? '').trim(), ...chatArgs(b), b.id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    'POST /api/chatprofiles/delete': async (req, res, u) => {
        const b = await readBody(req);
        // Same repoint-then-clear as mem profiles: owner's rooms move to
        // another of their profiles, strays fall back to none.
        db.prepare(`UPDATE rooms SET chat_profiles_id_fk=(SELECT chat_profiles_id_pk FROM chat_profiles WHERE chat_profiles_id_pk<>? AND users_id_fk=? ORDER BY chat_profiles_id_pk LIMIT 1)
            WHERE chat_profiles_id_fk=? AND owner_users_id_fk=?`).run(b.id, u.users_id_pk, b.id, u.users_id_pk);
        db.prepare('UPDATE rooms SET chat_profiles_id_fk=NULL WHERE chat_profiles_id_fk=?').run(b.id);
        db.prepare('DELETE FROM chat_profiles WHERE chat_profiles_id_pk=? AND users_id_fk=?').run(b.id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    // Injection profiles: named prompt-assembly presets (section order today,
    // templates/block triggers later). The user's `active` one applies to all
    // their generations — layout survives swapping API connections.
    'GET /api/promptprofiles': async (req, res, u) => {
        const profiles = db.prepare('SELECT * FROM prompt_profiles WHERE users_id_fk=? ORDER BY prompt_profiles_id_pk').all(u.users_id_pk);
        send(res, 200, { profiles, promptBlocks: PROMPT_BLOCKS });
    },
    'POST /api/promptprofiles': async (req, res, u) => {
        const b = await readBody(req);
        if (!b.name) return send(res, 400, { error: 'name required' });
        const first = !db.prepare('SELECT 1 FROM prompt_profiles WHERE users_id_fk=?').get(u.users_id_pk);
        const id = db.prepare('INSERT INTO prompt_profiles (users_id_fk,name,prompt_order,active,include_time) VALUES (?,?,?,?,?)')
            .run(u.users_id_pk, b.name, b.order ? JSON.stringify(b.order) : null, first ? 1 : 0, b.includeTime ? 1 : 0).lastInsertRowid;
        send(res, 200, { id });
    },
    'POST /api/promptprofiles/update': async (req, res, u) => {
        const b = await readBody(req);
        db.prepare(`UPDATE prompt_profiles SET name=COALESCE(NULLIF(?,''),name), prompt_order=?, include_time=COALESCE(?,include_time)
            WHERE prompt_profiles_id_pk=? AND users_id_fk=?`)
            .run(String(b.name ?? '').trim(), b.order ? JSON.stringify(b.order) : null,
                b.includeTime === undefined ? null : (b.includeTime ? 1 : 0), b.id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    'POST /api/promptprofiles/activate': async (req, res, u) => {
        const b = await readBody(req);
        db.prepare('UPDATE prompt_profiles SET active=0 WHERE users_id_fk=?').run(u.users_id_pk);
        db.prepare('UPDATE prompt_profiles SET active=1 WHERE prompt_profiles_id_pk=? AND users_id_fk=?').run(b.id, u.users_id_pk);
        send(res, 200, { ok: true });
    },
    'POST /api/promptprofiles/delete': async (req, res, u) => {
        const b = await readBody(req);
        // Deleting the active profile falls back to the next one, so a
        // generation never silently loses its assigned layout.
        const wasActive = db.prepare('SELECT active FROM prompt_profiles WHERE prompt_profiles_id_pk=? AND users_id_fk=?').get(b.id, u.users_id_pk)?.active;
        db.prepare('DELETE FROM prompt_profiles WHERE prompt_profiles_id_pk=? AND users_id_fk=?').run(b.id, u.users_id_pk);
        if (wasActive) db.prepare('UPDATE prompt_profiles SET active=1 WHERE users_id_fk=? ORDER BY prompt_profiles_id_pk LIMIT 1').run(u.users_id_pk);
        send(res, 200, { ok: true });
    },
};
