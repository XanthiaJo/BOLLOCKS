// --- Budgets: the token dials gathered in one place. Chat = a connection's
// chat-reply + thinking caps; Prompt layout = the prompt-assembly layout;
// Memory profiles = a memory profile's injection + extraction spend.
// Numbers-only view — the full editors stay on their own pages (linked).
let conns = [], memProfs = [], injProfs = [], promptBlocks = [];
let curTab = new URLSearchParams(location.search).get('tab') || localStorage.mp_budgettab || 'chat';
if (!['chat', 'inj', 'mem'].includes(curTab)) curTab = 'chat';
let curConn = Number(localStorage.mp_budgetconn) || 0,
    curInj = Number(localStorage.mp_budgetinj) || 0,
    curMem = Number(localStorage.mp_budgetmem) || 0;

const TABS = [['chat', 'Chat'], ['mem', 'Memory profiles'], ['inj', 'Prompt layout']];
initHead($('pagehead'), {
    title: 'Budgets',
    tabs: TABS.map(([id, l]) => ({ id: `bt_${id}`, label: l, on: id === curTab, onclick: `btab('${id}')` })),
    select: { id: 'budsel', onchange: 'bpick(this.value)' },
    actions: [{ id: 'budactive', label: 'Make active', onclick: 'budActivate()', hidden: true },
              { id: 'buddel', label: 'Delete', cls: 'sec', onclick: 'budDel()', hidden: true }],
});

window.btab = t => {
    curTab = t; localStorage.mp_budgettab = t;
    for (const [id] of TABS) $(`bt_${id}`).classList.toggle('on', id === t);
    render();
};
window.bpick = v => {
    const id = v === '__new' ? 0 : (Number(v) || 0);
    if (curTab === 'chat') { curConn = id; localStorage.mp_budgetconn = id || ''; }
    else if (curTab === 'inj') { curInj = id; localStorage.mp_budgetinj = id || ''; }
    else { curMem = id; localStorage.mp_budgetmem = id || ''; }
    render();
    if (v === '__new') setTimeout(() => $('bd_name').focus(), 0);
};
window.budDel = async () => {
    const p = curTab === 'inj' ? injProfs.find(x => x.prompt_profiles_id_pk === curInj)
        : memProfs.find(x => x.mem_profiles_id_pk === curMem);
    if (!p || curTab === 'chat') return;
    if (!await mpConfirm(`Delete ${p.name}?`, { danger: true, ok: 'Delete' })) return;
    const r = await api(curTab === 'inj' ? 'promptprofiles/delete' : 'memprofiles/delete',
        { id: curTab === 'inj' ? p.prompt_profiles_id_pk : p.mem_profiles_id_pk });
    if (r?.error) return mpAlert(r.error);
    if (curTab === 'inj') { curInj = 0; localStorage.mp_budgetinj = ''; } else { curMem = 0; localStorage.mp_budgetmem = ''; }
    await load();
};
window.budActivate = async () => {
    const r = await api('promptprofiles/activate', { id: curInj });
    if (r?.error) return mpAlert(r.error);
    await load();
};

// memprofiles/update is a full-row write (memArgs maps every column, camelCase
// body) — a budget-only save must round-trip the untouched fields or they'd
// reset to defaults. Column name → request key, mirroring MEM_VALS.
const MEM_BODY = [
    ['every', 'mem_every'], ['budget', 'mem_budget'], ['max', 'mem_max'],
    ['maxFact', 'mem_max_fact'], ['maxEvent', 'mem_max_event'],
    ['maxRel', 'mem_max_relationship'], ['maxPref', 'mem_max_preference'],
    ['extractionPrompt', 'mem_extraction_prompt'], ['contextThreshold', 'mem_context_threshold'],
    ['responseLength', 'mem_response_length'], ['genBudget', 'mem_gen_budget'],
    ['unlimited', 'mem_unlimited'], ['unified', 'mem_unified'], ['triggers', 'mem_triggers'],
    ['autotune', 'mem_autotune'], ['refresh', 'mem_refresh'], ['activity', 'mem_activity'],
    ['actExtract', 'mem_act_extract'], ['actState', 'mem_act_state'], ['actSweep', 'mem_act_sweep'],
    ['actAudit', 'mem_act_audit'], ['actArc', 'mem_act_arc'],
    ['profileId', 'extraction_api_profiles_id_fk'], ['canonBudget', 'mem_canon_budget'],
    ['maxArcs', 'mem_max_arcs'], ['arcBudget', 'mem_arc_budget'],
    ['arcProfileId', 'arc_api_profiles_id_fk'], ['state', 'mem_state'],
    ['stateEvery', 'mem_state_every'], ['maxState', 'mem_max_state'],
    ['pruneMessages', 'mem_prune_messages'], ['stateBudget', 'mem_state_budget'],
    ['statePrompt', 'mem_state_prompt'], ['readonly', 'mem_readonly'],
    ['sweep', 'mem_sweep'], ['sweepEvery', 'mem_sweep_every'],
    ['sweepProfileId', 'sweep_api_profiles_id_fk'], ['sweepPrompt', 'mem_sweep_prompt'],
    ['closePrompt', 'mem_close_prompt'], ['arcMembersPrompt', 'mem_arc_members_prompt'],
    ['recent', 'mem_recent'],
];
const memBody = (row, ov) => {
    const b = { name: row.name };
    for (const [k, c] of MEM_BODY) b[k] = row[c];
    let app = []; try { app = JSON.parse(row.mem_prompt_append || '[]') || []; } catch { }
    b.promptAppend = app;
    return Object.assign(b, ov);
};

const INTRO = {
    chat: 'What a chat reply through this connection may ask for — prompt, reply and thinking spend. Endpoint, keys and the hard ceilings live on the <a class="txm" href="/connection.html">Connections</a> page; sampling dials on <a class="txm" href="/chat.html">Chat settings</a>.',
    inj: 'The prompt layout every reply is assembled with — which sections it carries and in what order. The active profile applies to all your generations.',
    mem: 'A memory profile\'s token spend — what gets injected into each turn\'s prompt and what extraction runs may burn. The rest of the profile lives on <a class="txm" href="/memsettings.html">Memory profiles</a>.',
};

const PICKERS = {
    chat: { items: () => conns, cur: () => curConn, find: id => conns.find(x => x.id === id), pk: p => p.id, ph: '— pick a connection —', empty: 'Connection', noun: 'a connection' },
    inj: { items: () => injProfs.map(p => ({ id: p.prompt_profiles_id_pk, name: p.name + (p.active ? ' ★' : '') })), cur: () => curInj, find: id => injProfs.find(x => x.prompt_profiles_id_pk === id), pk: p => p.prompt_profiles_id_pk, ph: '— pick an injection profile —', empty: 'Injection profile', noun: 'an injection profile' },
    mem: { items: () => memProfs.map(p => ({ id: p.mem_profiles_id_pk, name: p.name })), cur: () => curMem, find: id => memProfs.find(x => x.mem_profiles_id_pk === id), pk: p => p.mem_profiles_id_pk, ph: '— pick a memory profile —', empty: 'Memory profile', noun: 'a memory profile' },
};

// The profile name lives in the edhead — view shows the h3 title, edit
// swaps it for the input (initEdHeads fires 'editing'). Chat connections
// rename on the Connections page — no name field for that tab.
document.querySelector('.edhead').addEventListener('editing', e => {
    const inHead = e.detail.on && curTab !== 'chat';
    $('bd_name').hidden = !inHead;
    $('budtitle').hidden = inHead;
    if (inHead) $('bd_name').placeholder = 'Profile name';
});

function render() {
    const P = PICKERS[curTab];
    const items = P.items();
    const p = P.find(P.cur());
    // Nothing picked on a profile tab IS the create draft — the picker's
    // + New option leads and the blank form opens editing, per the
    // initEditorPage convention. Chat keeps picker-only empties.
    const draft = curTab !== 'chat' && !p;
    // The accordion banners' isDraft check reads this hidden id (the
    // initEditorPage marker) — empty means 'new' form, so their Edit
    // chips hide: the edhead's Save is enough.
    $('bud_id').value = p ? P.pk(p) : '';
    fillSel('budsel', items, P.cur(), curTab === 'chat' ? P.ph : null);
    if (curTab !== 'chat') {
        $('budsel').insertAdjacentHTML('afterbegin', '<option value="__new">+ New profile</option>');
        if (draft) $('budsel').value = '__new';
    }
    $('budtitle').textContent = draft ? 'New profile' : (p ? p.name : P.empty);
    $('bd_name').value = draft ? '' : (p?.name || '');
    $('budintro').innerHTML = INTRO[curTab];
    $('budactive').hidden = !(curTab === 'inj' && p && !p.active);
    $('buddel').hidden = !(curTab !== 'chat' && p);
    if (!p && curTab === 'chat') {
        $('budbody').innerHTML = `<span class="hint">${items.length ? 'Pick a connection in the bar above.' : 'No connections yet — add one on the <a href="/connection.html" class="txm">Connections</a> page.'}</span>`;
    } else {
        $('budbody').innerHTML = curTab === 'chat' ? chatHtml(p) : (curTab === 'inj' ? injHtml(p || {}) : memHtml(p || {}));
        collapseGroups($('budbody'), `mp_bud_${curTab}_`);
        if (curTab === 'inj') { orderKeys = orderFrom(p?.prompt_order); renderOrder(); }
        if (curTab === 'mem') { updTotals(); window.updExtCeil(); }
    }
    initEdHeads();
    edSetEditing($('budpanel'), draft);
    const rb = [...document.querySelectorAll('.edhead .edbtns button')].find(b => b.textContent === 'Rename');
    if (rb && curTab === 'chat') rb.hidden = true;
}

// --- Chat tab: the per-connection chat-reply + thinking budget ---
function chatHtml(p) {
    return pgroupHtml({
        title: 'Chat reply budgets',
        hint: 'What a chat reply through this connection may ask for — blank fields ride the connection\'s Token ceilings.',
        fields: [
            { id: 'bd_cctx', type: 'number', label: 'Max prompt tokens (input)', title: 'Prompt cap for chat replies',
              hint: `What a reply may spend on its prompt. (ceiling: ${p.context_size || 'unlimited'})`, min: 0, step: 512, ph: p.context_size || 'ceiling', val: p.chat?.context ?? '' },
            { id: 'bd_cmax', type: 'number', label: 'Max response length (output)', title: 'Max tokens a reply may write',
              hint: `What a reply may write. (ceiling: ${p.max_response || 'unlimited'})`, min: 0, step: 128, ph: p.max_response || 'ceiling', val: p.chat?.response ?? '' },
            { id: 'bd_cthink', type: 'number', label: 'Max thinking tokens', title: 'Cap on hidden reasoning tokens a reply may burn',
              hint: 'Cap on the model\'s hidden reasoning — sent as reasoning.max_tokens (OpenRouter-style; providers that don\'t know it ignore it). Blank = uncapped.', min: 0, step: 256, ph: 'uncapped', val: p.chat?.thinking ?? '' },
        ],
    });
}

// --- Prompt layout tab: prompt_profiles — the prompt-assembly layout ---
// Order list: stored order wins; unknown keys dropped, missing appended so
// new blocks can't silently vanish. Same shape as connection.js's editor.
let orderKeys = [], openBlocks = new Set();
function orderFrom(raw) { const keys = promptBlocks.map(b => b.key); let a = null; try { a = JSON.parse(raw); } catch {}
    if (!Array.isArray(a)) return keys;
    a = a.filter(k => keys.includes(k));
    return [...a, ...keys.filter(k => !a.includes(k))]; }
window.budTgl = k => { openBlocks.has(k) ? openBlocks.delete(k) : openBlocks.add(k); renderOrder(); };
window.budMove = (i, d) => { const j = i + d; if (j < 0 || j >= orderKeys.length) return;
    [orderKeys[i], orderKeys[j]] = [orderKeys[j], orderKeys[i]]; renderOrder(); };
function renderOrder() { const el = $('order_list'); if (!el) return;
    el.innerHTML = orderKeys.map((k, i) => { const b = promptBlocks.find(x => x.key === k); const open = openBlocks.has(k);
        return `<li class="gchip fcol wfull mb3"><div class="frow wfull">` +
            `<span class="grow fs90 ptr" onclick="budTgl('${k}')">${open ? '▾' : '▸'} ${b ? esc(b.label) : k}</span>` +
            `<button onclick="budMove(${i},-1)"${i ? '' : ' disabled'}>&uarr;</button>` +
            `<button onclick="budMove(${i},1)"${i < orderKeys.length - 1 ? '' : ' disabled'}>&darr;</button></div>` +
            (open ? `<pre class="defpre">${esc(b?.example || '(no example)')}</pre>` : '') +
            `</li>`; }).join(''); }

function injHtml(p) {
    return pgroupHtml({
        title: 'Prompt injection',
        hint: 'How each reply\'s prompt is assembled — which sections it carries, and where each lands.',
        fields: [
            { id: 'bd_itime', type: 'check', label: 'Current time',
              title: 'Adds the current date/time and how long ago the last message was, right before the AI\'s reply.',
              hint: 'Include current date, time and time since last message.', val: !!p.include_time },
            { id: '_order', type: 'custom',
              html: () => `<div class="lbl" title="Order the prompt sections are assembled in — earlier sections are more likely to stay in the provider's prompt cache.">Prompt order</div><span class="hint">Where each section lands in the AI's prompt. The default order is cache-friendly: stable card text first, sections that change often last. Move a section below Chat history to inject it after the conversation — right before the AI's reply. Click a name to see what it injects.</span><ol id="order_list" class="nolist mt4 mb10"></ol>` },
        ],
    });
}

// --- Memory profiles tab: a mem_profile's injection budgets + extraction spend ---
function injBudHtml(p) {
    return pgroupHtml({
        title: 'Injection budgets',
        hint: 'Token caps on each block of memory text added to a reply\'s prompt — the totals are the worst case and the average per turn.',
        fields: [
            { id: 'bd_memb', type: 'number', label: 'Memory injection budget', min: 50, max: 4000,
              title: 'Max tokens of memory content injected into each generation prompt.',
              hint: `Max memory text added to each reply's prompt — injects every ${p.mem_refresh || 1}th reply (refresh rate). Default: 800.`, val: p.mem_budget ?? 800 },
            { id: 'bd_canon', type: 'number', label: 'Canon injection budget', min: 0, max: 4000,
              title: 'Token cap for canon (always-true world facts) in prompts.',
              hint: 'Canon memories (no trigger keywords) inject every turn at full value — immune to the refresh rate. Default: 800.', val: p.mem_canon_budget ?? 800 },
            { id: 'bd_arcb', type: 'number', label: 'Thread injection budget', min: 0, max: 4000,
              title: 'Token cap for open-threads context in prompts.',
              hint: 'Cap on open story-thread context — only spent while threads are open, every turn. Default: 700.', val: p.mem_arc_budget ?? 700 },
            { id: 'bd_stateb', type: 'number', label: 'Scene injection budget', min: 0, max: 4000, rowCls: p.mem_state ? '' : 'boff',
              title: 'Token cap for the Scene block in prompts.',
              hint: `Cap on the live scene-state snapshot — injects every turn while tracking is on (${p.mem_state ? 'on' : 'currently off for this profile'}). Default: 400.`, val: p.mem_state_budget ?? 400 },
            {
                id: '_tot', type: 'custom', html: () =>
                    `<div class="row btotal"><span class="lbl">Peak per turn</span><span class="hint">Sum of the enabled budgets — the most memory text a single reply can add, all spent inside the replying connection's context size.</span><output id="bd_total"></output></div>` +
                    `<div class="row"><span class="lbl">Average per turn</span><span class="hint">The memory block only injects every Nth reply (the profile's refresh rate, ${p.mem_refresh || 1}) — canon, threads and scene inject every turn.</span><output id="bd_avg"></output></div>`
            },
        ],
    });
}
function updTotals() {
    const peak = ['bd_memb', 'bd_canon', 'bd_arcb', 'bd_stateb']
        .reduce((s, id) => s + ($(id)?.closest('.row').classList.contains('boff') ? 0 : (Number($(id)?.value) || 0)), 0);
    const p = memProfs.find(x => x.mem_profiles_id_pk === curMem);
    const refresh = Math.max(1, p?.mem_refresh || 1);
    const mem = Number($('bd_memb')?.value) || 0;
    if ($('bd_total')) $('bd_total').textContent = Math.max(0, peak);
    if ($('bd_avg')) $('bd_avg').textContent = Math.max(0, Math.round(peak - mem + mem / refresh));
}
window.updExtCeil = () => {
    const c = conns.find(x => x.id === Number($('bd_extconn')?.value));
    if ($('bd_ceil')) $('bd_ceil').textContent = c ? (c.max_response || 'unlimited') : 'no connection picked';
};

function memHtml(p) {
    return injBudHtml(p) + pgroupHtml({
        title: 'Extraction spend',
        hintHtml: `<span class="hint">Per-run caps for the memory-writer — the extraction connection's Max response length caps all of these (ceiling: <output id="bd_ceil"></output>).</span>`,
        fields: [
            { id: 'bd_extconn', type: 'select', label: 'Extraction profile (required)',
              title: 'Which API profile runs memory extraction — smart memories stay off until you pick one.',
              hint: 'Which connection the memory-writer uses (set up under Connections). A small/cheap model is usually plenty.',
              options: () => connOpts(conns, { none: '— none (extraction off) —', noneVal: '0', sel: p.extraction_api_profiles_id_fk || 0 }),
              onchange: 'updExtCeil()' },
            { id: 'bd_genb', type: 'number', label: 'Extraction reply cap (tokens)', min: 0, max: 32768,
              title: 'Max tokens the memory LLM may use per extraction call. Unlimited (0) warns it may be slow/costly.',
              hint: 'How much the memory-writer may write per run — ~4 characters ≈ 1 token. Default: 2000. 0 = unlimited (within the ceiling).', val: p.mem_unlimited ? 0 : (p.mem_gen_budget ?? 2000) },
            { id: 'bd_resplen', type: 'number', label: 'Extraction reply fallback (tokens)', min: 256, max: 8192,
              title: 'Max tokens for the summarizer response.',
              hint: 'Fallback reply length — only used when the cap above is unset. Usually safe to leave alone. Default: 2000.', val: p.mem_response_length ?? 2000 },
            { id: 'bd_ctxth', type: 'number', label: 'Context threshold (%)', min: 10, max: 100,
              title: 'Summarize early when context usage exceeds this percent.',
              hint: 'Also run extraction early once the chat fills this % of the model\'s context — so nothing important is lost before old messages get trimmed. Default: 80.', val: p.mem_context_threshold || 80 },
        ],
    });
}

// --- Save/cancel — the edhead's edlock buttons call these ---
window.budSave = async () => {
    let r;
    const nm = $('bd_name').value.trim();
    if (curTab === 'chat') {
        if (!conns.find(x => x.id === curConn)) return mpAlert('Pick a connection first');
        r = await api('profiles/update', {
            id: curConn,
            chat: { context: $('bd_cctx').value, response: $('bd_cmax').value, thinking: $('bd_cthink').value },
        });
    } else if (curTab === 'inj') {
        const p = injProfs.find(x => x.prompt_profiles_id_pk === curInj);
        const b = { name: nm, order: orderKeys, includeTime: $('bd_itime').checked ? 1 : 0 };
        if (p) r = await api('promptprofiles/update', { id: p.prompt_profiles_id_pk, ...b });
        else {
            if (!nm) return mpAlert('needs a name');
            r = await api('promptprofiles', b);
            if (r?.id) { curInj = r.id; localStorage.mp_budgetinj = r.id; }
        }
    } else {
        const p = memProfs.find(x => x.mem_profiles_id_pk === curMem);
        const gb = numIn('bd_genb', 0, 0);
        const ov = {
            budget: numIn('bd_memb', 800, 50), canonBudget: numIn('bd_canon', 800, 0),
            arcBudget: numIn('bd_arcb', 700, 0), stateBudget: numIn('bd_stateb', 400, 0),
            genBudget: gb > 0 ? gb : 0, unlimited: gb > 0 ? 0 : 1,
            responseLength: numIn('bd_resplen', 2000, 256),
            contextThreshold: numIn('bd_ctxth', 80, 10),
            profileId: Number($('bd_extconn')?.value) || 0,
        };
        if (p) r = await api('memprofiles/update', { id: p.mem_profiles_id_pk, ...memBody(p, { name: nm || p.name, ...ov }) });
        else {
            if (!nm) return mpAlert('needs a name');
            r = await api('memprofiles', { name: nm, ...ov });
            if (r?.id) { curMem = r.id; localStorage.mp_budgetmem = r.id; }
        }
    }
    if (r?.error) return mpAlert(r.error);
    mpFlashSaved?.();
    await load();
};
window.budCancel = () => render();

async function load() {
    const qid = new URLSearchParams(location.search).get('id');
    if (qid) {
        const id = Number(qid) || 0;
        if (curTab === 'chat') { curConn = id; localStorage.mp_budgetconn = id || ''; }
        else if (curTab === 'inj') { curInj = id; localStorage.mp_budgetinj = id || ''; }
        else { curMem = id; localStorage.mp_budgetmem = id || ''; }
        history.replaceState(null, '', location.pathname + (curTab === 'chat' ? '' : `?tab=${curTab}`));
    }
    const [pr, mr, pp] = await Promise.all([get('profiles'), get('memprofiles'), get('promptprofiles')]);
    conns = pr?.profiles || [];
    memProfs = mr?.profiles || [];
    injProfs = pp?.profiles || [];
    promptBlocks = pp?.promptBlocks || [];
    render();
}
load();
