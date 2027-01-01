// Two profile kinds share this page: 'api' = connection profiles (endpoint,
// model, key), 'inj' = injection profiles (prompt assembly). The kind tabs
// swap which list the picker shows and which editor body renders.
let allProfs = [], connGroups = [], injProfs = [], promptBlocks = [], toolCatalog = [];
let modelList = [], modelsTried = false;
let orderKeys = [], openBlocks = new Set();

// ---- model picker: suggestion dropdown opens on focus (auto-fetch once
// per endpoint change); the Models ▾ button always refetches + alerts ----
function renderModelMenu(filter) {
    const cur = $('ep_conn_f_model').value.trim().toLowerCase();
    const hits = modelList.filter(m => !filter || m.toLowerCase().includes(cur));
    $('modelmenu').innerHTML = hits.slice(0, 200)
        .map(m => `<div class="opt ellip fs85${cur && m.toLowerCase() === cur ? ' sel' : ''}" data-m="${esc(m)}" onmousedown="pickModel(this.dataset.m);event.preventDefault()" title="${esc(m)}">${esc(m)}</div>`).join('')
        || '<div class="opt note">no matches</div>';
    $('modelmenu').hidden = false;
    $('modelmenu').querySelector('.opt.sel')?.scrollIntoView({ block: 'nearest' });
}
window.pickModel = m => { $('ep_conn_f_model').value = m; $('modelmenu').hidden = true; $('ep_conn_f_model').focus(); };
window.fetchModels = async quiet => {
    $('modelmenu').innerHTML = '<div class="opt note">loading…</div>'; $('modelmenu').hidden = false;
    let r;
    try {
        r = await api('models', { profileId: window.__ep_conn_cur().item?.id || null,
            apiUrl: $('ep_conn_f_api_url').value.trim(), key: $('ep_conn_f_api_key').value.trim(), headers: $('ep_conn_f_headers').value.trim() || '{}' });
    } catch (e) {
        if (quiet) { $('modelmenu').innerHTML = '<div class="opt note">model list failed — ' + esc(String(e?.message || e)) + '</div>'; return; }
        $('modelmenu').hidden = true; return mpAlert('Model list failed: ' + (e?.message || e));
    }
    if (r?.error) {
        if (quiet) { $('modelmenu').innerHTML = '<div class="opt note">' + esc(r.error) + '</div>'; return; }
        $('modelmenu').hidden = true; return mpAlert(r.error);
    }
    modelList = r?.models || [];
    if (!modelList.length) { $('modelmenu').innerHTML = '<div class="opt note">endpoint returned no models</div>'; return; }
    if (document.activeElement !== $('ep_conn_f_model')) $('ep_conn_f_model').focus();
    renderModelMenu(!!quiet);
};

// ---- Enable reasoning checkbox — edits the Extra body JSON in place rather
// than existing beside it: unchecked merges {"reasoning":{"enabled":false}}
// in, checked strips only the enabled:false it added. ----
function reasonRead() { try { return JSON.parse($('ep_conn_f_extra_body').value || '{}').reasoning?.enabled !== false; } catch { return true; } }
window.reasonApply = on => {
    let x = {};
    try { x = JSON.parse($('ep_conn_f_extra_body').value || '{}'); } catch {
        if (on) return true;
        mpAlert('Extra body must be JSON — fix it before toggling reasoning');
        return false;
    }
    if (on) {
        if (x.reasoning?.enabled === false) {
            delete x.reasoning.enabled;
            if (!Object.keys(x.reasoning).length) delete x.reasoning;
        }
    } else {
        const r = x.reasoning && typeof x.reasoning === 'object' && !Array.isArray(x.reasoning) ? x.reasoning : {};
        x.reasoning = { ...r, enabled: false };
    }
    const s = JSON.stringify(x); $('ep_conn_f_extra_body').value = s === '{}' ? '' : s;
    return true;
};

// ---- prompt-order list (inj kind): stored order wins; unknown keys
// dropped, missing appended so new blocks can't silently vanish ----
function orderFrom(raw) { const keys = promptBlocks.map(b => b.key); let a = null; try { a = JSON.parse(raw); } catch {}
    if (!Array.isArray(a)) return keys;
    a = a.filter(k => keys.includes(k));
    return [...a, ...keys.filter(k => !a.includes(k))]; }
window.toggleBlock = k => { openBlocks.has(k) ? openBlocks.delete(k) : openBlocks.add(k); renderOrder(); };
window.moveOrder = (i, d) => { const j = i + d; if (j < 0 || j >= orderKeys.length) return;
    [orderKeys[i], orderKeys[j]] = [orderKeys[j], orderKeys[i]]; renderOrder(); };
function renderOrder() { const el = $('order_list'); if (!el) return;
    el.innerHTML = orderKeys.map((k, i) => { const b = promptBlocks.find(x => x.key === k); const open = openBlocks.has(k);
        return `<li class="gchip fcol wfull mb3"><div class="frow wfull">` +
            `<span class="grow fs90 ptr" onclick="toggleBlock('${k}')">${open ? '▾' : '▸'} ${b ? esc(b.label) : k}</span>` +
            `<button onclick="moveOrder(${i},-1)"${i ? '' : ' disabled'}>&uarr;</button>` +
            `<button onclick="moveOrder(${i},1)"${i < orderKeys.length - 1 ? '' : ' disabled'}>&darr;</button></div>` +
            (open ? `<pre class="defpre">${esc(b?.example || '(no example)')}</pre>` : '') +
            `</li>`; }).join(''); }

// The Functions checklist — the same tool_conns gate as the Tools page's
// "Usable by", transposed: one box per tool, checked when it lists this conn.
function renderTools() {
    const pid = window.__ep_conn_cur().item?.id || 0;
    $('conn_tools').innerHTML = toolCatalog.map(t => `<label class="cb"><input type="checkbox" data-tn="${esc(t.name)}"${(t.conns || []).includes(pid) ? ' checked' : ''}><span>${esc(t.name)}${t.description ? `<span class="hint">${esc(t.description)}</span>` : ''}</span></label>`).join('')
        || '<div class="hint">No tools yet — define them on the Tools tab.</div>';
}

// Headers field accepts JSON or "name: value" lines — normalize to a JSON
// string for both save and test (null = malformed, caller alerts).
function headersJson(raw) {
    const v = (raw || '').trim() || '{}';
    try { JSON.parse(v); return v; } catch {
        const h = {};
        for (const line of v.split(/[\n,]+/)) { const i = line.indexOf(':'); if (i < 1) return null; h[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
        return JSON.stringify(h);
    }
}

// Blank controls are absent from the request — providers keep their own
// defaults. Seed -1 is kept as the ST "random" marker but generate.js omits it.
window.testConn = async () => {
    const el = $('conn_testres');
    const headers = headersJson($('ep_conn_f_headers').value);
    if (headers === null) return mpAlert('Headers must be JSON or "name: value" lines');
    if ($('ep_conn_f_extra_body').value.trim()) { try { JSON.parse($('ep_conn_f_extra_body').value); } catch { return mpAlert('Extra body must be JSON'); } }
    el.className = 'tres'; el.textContent = 'testing…';
    const r = await api('profiles/test', { profileId: window.__ep_conn_cur().item?.id || null,
        apiUrl: $('ep_conn_f_api_url').value.trim(), model: $('ep_conn_f_model').value.trim(), key: $('ep_conn_f_api_key').value.trim(),
        headers, extraBody: $('ep_conn_f_extra_body').value.trim() }).catch(e => ({ error: String(e?.message || e) }));
    if (r?.ok) el.className = 'tres tok',
        el.textContent = `ok · ${(r.latency / 1000).toFixed(1)}s${r.reply ? ` — “${r.reply.slice(0, 60)}”` : ''}${r.finish === 'length' ? ' (truncated)' : ''}${r.usage ? ` · ${r.usage.total_tokens ?? (r.usage.prompt_tokens ?? 0) + (r.usage.completion_tokens ?? 0)}t` : ''}`;
    else { el.className = 'tres terr'; el.textContent = '✗ ' + (r?.error || 'test failed') + (r?.status ? ` (http ${r.status})` : ''); }
};

// Group management — modal-driven since the picker is a <select> now
// (optgroups can't host buttons). The server keeps the name list; rename
// moves member profiles, delete ungroups them (profiles are never deleted).
window.manageGroups = async () => {
    const op = await mpDialog({
        title: 'Groups',
        html: `<p class="mt0 hint">${esc(connGroups.join(', ') || '(none)')}</p>`,
        buttons: [{ label: 'Add', val: 'add' }, { label: 'Rename', val: 'rename' }, { label: 'Delete', val: 'delete', cls: 'del' }, { label: 'Cancel', cls: 'sec' }],
    });
    if (!op) return;
    if (op === 'add') {
        const g = await mpPrompt('New group', { label: 'Name' });
        if (g?.trim()) await api('profiles/groups', { op: 'add', name: g.trim() });
    } else {
        const g = await mpDialog({ title: `${op === 'rename' ? 'Rename' : 'Delete'} group`, input: { label: 'Group', type: 'select', options: connGroups.map(x => ({ v: x, label: x })) }, buttons: [{ label: 'OK', input: true }, { label: 'Cancel', cls: 'sec' }] });
        if (!g) return;
        if (op === 'rename') {
            const to = await mpPrompt(`Rename "${g}"`, { label: 'New name', def: g });
            if (to?.trim() && to.trim() !== g) await api('profiles/groups', { op: 'rename', name: g, to: to.trim() });
        }
        else if (await mpConfirm(`Delete group "${g}"? Its members become ungrouped — no profiles are deleted.`, { danger: true, ok: 'Delete' })) await api('profiles/groups', { op: 'delete', name: g });
    }
    window.__ep_conn_cur().reload();
};
window.connAct = () => { const { item, kind, reload } = window.__ep_conn_cur(); if (item) api(kind === 'inj' ? 'promptprofiles/activate' : 'profiles/activate', { id: item.id ?? item.prompt_profiles_id_pk }).then(reload); };
window.connDup = () => { const { item, reload } = window.__ep_conn_cur(); if (item) api('profiles/duplicate', { id: item.id }).then(reload); };

initEditorPage({
    key: 'conn', title: 'Connection', nav: mpSettingsTabs(),
    placeholder: '— pick a profile —', newLabel: '+ New profile',
    draftTitle: 'New profile',
    delConfirm: () => 'Delete this profile?',
    tailHtml: '<small>Generation uses the <b>active</b> connection profile and the <b>active</b> injection profile — they switch independently.</small>',
    kinds: {
        ls: 'mp_conntab',
        kinds: {
            api: {
                label: 'Connection', ls: 'prof_api',
                name: { label: 'Profile name', hint: 'A label for this connection.', ph: 'OpenRouter free' },
                groups: [
                    { title: 'Endpoint', hint: 'Where replies are sent — an OpenAI-compatible server and the model to ask for.', fields: [
                        { id: 'api_url', label: 'API URL', hint: 'OpenAI-compatible endpoint — the /v1 base.', ph: 'https://openrouter.ai/api/v1' },
                        { id: 'model', type: 'custom',
                          html: () => `<div class="lbl mt10">Model</div><span class="hint">Model id to request. Focus the field to list what the endpoint offers, then type to filter; Models ▾ refreshes the list.</span><span class="frow"><span class="rel wfull"><input id="ep_conn_f_model" placeholder="openrouter/free" class="wfull" autocomplete="off"><div id="modelmenu" class="menu" hidden></div></span><button onclick="fetchModels()" class="nowrap">Models ▾</button></span>`,
                          write: v => { $('ep_conn_f_model').value = v.model || ''; modelList = []; modelsTried = false; $('modelmenu').hidden = true; },
                          read: v => { v.model = $('ep_conn_f_model').value; },
                          mount: () => {
                              const el = $('ep_conn_f_model');
                              el.addEventListener('focus', () => {
                                  if (modelList.length) return renderModelMenu(true);
                                  if (modelsTried) return;
                                  if (!window.__ep_conn_cur().item && !$('ep_conn_f_api_url').value.trim()) return;
                                  modelsTried = true; fetchModels(true);
                              });
                              el.addEventListener('input', () => { if (modelList.length) renderModelMenu(true); });
                              el.addEventListener('click', () => { if (modelList.length && $('modelmenu').hidden) renderModelMenu(true); });
                              el.addEventListener('keydown', e => {
                                  if ($('modelmenu').hidden) return;
                                  if (e.key === 'Escape') { e.preventDefault(); $('modelmenu').hidden = true; }
                                  if (e.key === 'Enter') { const q = el.value.trim().toLowerCase(), m = modelList.find(x => x.toLowerCase() === q) || modelList.find(x => x.toLowerCase().includes(q)); if (m) { e.preventDefault(); pickModel(m); } }
                              });
                              el.addEventListener('blur', () => { $('modelmenu').hidden = true; });
                              for (const id of ['ep_conn_f_api_url', 'ep_conn_f_api_key', 'ep_conn_f_headers']) $(id).addEventListener('input', () => { modelList = []; modelsTried = false; });
                          } },
                        { id: 'api_key', label: 'API key', hint: 'Stored server-side, never reaches other clients. Leave blank to keep the existing key.', ph: 'sk-…', input: 'password' },
                        { id: 'headers', label: 'Extra headers', hint: 'JSON or "name: value" lines — merged into every request (e.g. OpenRouter HTTP-Referer).', ph: '{"HTTP-Referer": "https://…"}' },
                        { id: '_noreason', type: 'check', label: 'Enable reasoning', onchange: 'if(!reasonApply(this.checked))this.checked=reasonRead()',
                          title: 'Unchecked writes "reasoning.enabled": false into Extra body — merges with whatever else is in there; checking removes only that flag. Best effort: not all models honour it.',
                          hint: 'Some models spend tokens on hidden thinking — uncheck to ask the provider to skip it. Best effort: not all models respect it.' },
                        { id: 'extra_body', label: 'Extra body', hint: 'JSON merged into every request body — for provider-specific flags. Enable reasoning above is the common case (reasoning.exclude only hides the field, it doesn\'t stop the spend).', ph: '{"provider":{"order":["…"]}}' },
                        { id: 'grp', type: 'custom',
                          html: () => `<div class="lbl mt10">Group</div><span class="hint">Optional label grouping this connection with others in the profile dropdown (e.g. OpenRouter, Local). Pick an existing group or type a new name. Blank = ungrouped.</span><input id="ep_conn_f_grp" list="grp_dl" placeholder="OpenRouter" class="wfull"><datalist id="grp_dl"></datalist>`,
                          write: v => { $('ep_conn_f_grp').value = v.grp || ''; $('grp_dl').innerHTML = connGroups.map(g => `<option value="${esc(g)}">`).join(''); },
                          read: v => { v.grp = $('ep_conn_f_grp').value; } },
                    ]},
                    { title: 'Test', fields: [{ id: '_test', type: 'custom',
                        html: () => `<div class="lbl mt10">Test</div><span class="hint">Fires a minimal chat call with the Endpoint fields — proves url, key, model and extra body before you save. A blank API-key field tests the saved key.</span><span class="frow mt8"><button onclick="testConn()" class="nowrap">Test connection</button><span id="conn_testres" class="tres"></span></span>` }]},
                    { title: 'Token ceilings', hint: 'The most any call through this connection may use — chat replies, memory passes, recaps: whatever a job\'s own budget asks, these cap it. Each job\'s budget sits on its own settings page.', fields: [
                        { id: 'context_size', type: 'number', label: 'Context size (input)', min: 0, step: 512,
                          hint: 'Total prompt cap for this model — every call kind, not just replies. 0 = unlimited.' },
                        { id: 'max_response', type: 'number', label: 'Max response length (output)', min: 0, step: 128,
                          hint: 'Max tokens the model may write per call — the output cap for every call kind. 0 = no cap.' },
                    ]},
                    { title: 'Functions', hint: 'Tools this connection may call — the same gate as the Tools page\'s "Usable by" list, seen from the other side. Schemas, backends, per-tool processing and the catalog/direct call style live on the Tools page.', fields: [{ id: '_tools', type: 'custom',
                        html: () => '<div id="conn_tools" class="fcol fs90 mt4"></div>',
                        write: () => renderTools(),
                        read: v => { v._tools = [...$('conn_tools').querySelectorAll('input:checked')].map(cb => cb.dataset.tn); } }]},
                    { title: 'Chat reply dials', hint: 'Sampling dials (temperature, penalties, seed…) shape chat replies only — they live on the Chat settings page.', fields: [] },
                ],
                actions: [
                    { id: 'conn_act', label: 'Make active', cls: 'act', hidden: true, onclick: 'connAct()' },
                    { id: 'conn_dup', label: 'Duplicate', cls: 'sec', hidden: true, onclick: 'connDup()' },
                    { id: 'conn_grp', label: 'Groups', onclick: 'manageGroups()' },
                ],
                syncActions: a => { $('conn_act').hidden = !(a && !a.active); $('conn_dup').hidden = !a; },
                load: async () => {
                    const r = await get('profiles'); allProfs = r?.profiles || []; connGroups = r?.groups || [];
                    const tr = await get('tools'); toolCatalog = [...(tr?.tools || []), ...(tr?.customTools || [])];
                    // Grouped picker: ungrouped first, then one optgroup per
                    // stored group name (plus stray labels) in group order.
                    for (const p of allProfs) if (p.grp && !connGroups.includes(p.grp)) connGroups.push(p.grp);
                    allProfs.sort((a, b) => (a.grp || '') < (b.grp || '') ? -1 : (a.grp || '') > (b.grp || '') ? 1 : 0);
                    return allProfs;
                },
                itemGroup: p => p.grp || null,
                labelOf: p => p.name + (p.active ? ' ★' : ''),
                titleOf: p => 'Edit ' + p.name,
                values: p => ({ name: p.name, api_url: p.api_url, model: p.model, api_key: '', headers: p.headers && p.headers !== '{}' ? p.headers : '', extra_body: p.extra_body || '', context_size: p.context_size || 0, max_response: p.max_response ?? 2048, grp: p.grp || '', _noreason: undefined }),
                afterFill: p => { $('ep_conn_f__noreason').checked = reasonRead(); },
                validate: v => {
                    if (v.extra_body.trim()) { try { JSON.parse(v.extra_body); } catch { return 'Extra body must be JSON'; } }
                    if (headersJson(v.headers) === null) return 'Headers must be JSON or "name: value" lines';
                    if (!v.name.trim()) return 'needs a name';
                    return null;
                },
                save: async (id, v) => {
                    const b = { name: v.name.trim(), apiUrl: v.api_url.trim(), model: v.model.trim(), key: v.api_key.trim(),
                        headers: headersJson(v.headers), extraBody: v.extra_body.trim(),
                        contextSize: Number(v.context_size) || 0, maxResponse: Math.max(0, Number(v.max_response) || 2048),
                        grp: v.grp.trim() };
                    const r = id ? await api('profiles/update', { id, ...b }) : await api('profiles', b);
                    const pid = id || r?.id;
                    if (pid) { const rc = await api('tools/connTools', { conn: pid, tools: v._tools }); if (rc?.error) return mpAlert(rc.error); }
                    return r;
                },
                del: p => api('profiles/delete', { id: p.id }),
            },
            inj: {
                label: 'Injection', ls: 'prof_inj', pk: 'prompt_profiles_id_pk',
                draftTitle: 'New injection profile',
                name: { label: 'Profile name', hint: 'A label for this prompt-layout preset.', ph: 'e.g. Cache-friendly' },
                groups: [
                    { title: 'Prompt injection', hint: 'What extra context the AI\'s prompt carries, and where each section lands in it.', fields: [
                        { id: 'include_time', type: 'check', label: 'Current time',
                          title: 'Adds the current date/time and how long ago the last message was, right before the AI\'s reply.',
                          hint: 'Include current date, time and time since last message.' },
                        { id: '_order', type: 'custom',
                          html: () => `<div class="lbl" title="Order the prompt sections are assembled in — earlier sections are more likely to stay in the provider's prompt cache.">Prompt order</div><span class="hint">Where each section lands in the AI's prompt. The default order is cache-friendly: stable card text first, sections that change often last. Move a section below Chat history to inject it after the conversation — right before the AI's reply. Click a name to see what it injects.</span><ol id="order_list" class="nolist mt4 mb10"></ol>`,
                          write: v => { orderKeys = orderFrom(v._order); renderOrder(); },
                          read: v => { v._order = orderKeys; } },
                    ]},
                ],
                actions: [{ id: 'conn_acti', label: 'Make active', cls: 'act', hidden: true, onclick: 'connAct()' }],
                syncActions: a => { $('conn_acti').hidden = !(a && !a.active); },
                load: async () => {
                    const r = await get('promptprofiles'); injProfs = r?.profiles || []; promptBlocks = r?.promptBlocks || [];
                    return injProfs;
                },
                labelOf: p => p.name + (p.active ? ' ★' : ''),
                titleOf: p => 'Edit ' + p.name,
                values: p => ({ name: p.name, include_time: !!p.include_time, _order: p.prompt_order }),
                validate: v => v.name.trim() ? null : 'needs a name',
                save: (id, v) => {
                    const b = { name: v.name.trim(), order: orderKeys, includeTime: v.include_time ? 1 : 0 };
                    return id ? api('promptprofiles/update', { id, ...b }) : api('promptprofiles', b);
                },
                del: p => api('promptprofiles/delete', { id: p.prompt_profiles_id_pk }),
            },
        },
    },
});
