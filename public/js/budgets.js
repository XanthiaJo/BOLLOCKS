// --- Budgets: the token dials gathered in one place. Chat = a connection's
// ceilings + chat-reply caps; Injection/Memories = a memory profile's spend.
// Numbers-only view — the full editors stay on their own pages (linked).
let conns = [], memProfs = [];
let curTab = new URLSearchParams(location.search).get('tab') || localStorage.mp_budgettab || 'chat';
if (!['chat', 'inj', 'mem'].includes(curTab)) curTab = 'chat';
let curConn = Number(localStorage.mp_budgetconn) || 0, curMem = Number(localStorage.mp_budgetmem) || 0;

const TABS = [['chat', 'Chat'], ['inj', 'Injection'], ['mem', 'Memories']];
initHead($('pagehead'), {
    title: 'Budgets',
    tabs: TABS.map(([id, l]) => ({ id: `bt_${id}`, label: l, on: id === curTab, onclick: `btab('${id}')` })),
    select: { id: 'budsel', onchange: 'bpick(this.value)' },
});

window.btab = t => {
    curTab = t; localStorage.mp_budgettab = t;
    for (const [id] of TABS) $(`bt_${id}`).classList.toggle('on', id === t);
    render();
};
window.bpick = v => {
    const id = Number(v) || 0;
    if (curTab === 'chat') { curConn = id; localStorage.mp_budgetconn = id || ''; }
    else { curMem = id; localStorage.mp_budgetmem = id || ''; }
    render();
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
    chat: 'Token ceilings and chat-reply caps per connection — endpoint, model and keys live on the <a class="txm" href="/connection.html">Connections</a> page; sampling dials on <a class="txm" href="/chat.html">Chat settings</a>.',
    inj: 'What stored memory may add to each reply\'s prompt, per memory profile — the rest of the profile lives on <a class="txm" href="/memsettings.html">Memory profiles</a>.',
    mem: 'What the memory-writer may spend per extraction run, per memory profile — intervals, prompts and pruning live on <a class="txm" href="/memsettings.html">Memory profiles</a>.',
};

function render() {
    const isChat = curTab === 'chat';
    const items = isChat ? conns : memProfs.map(p => ({ id: p.mem_profiles_id_pk, name: p.name }));
    const cur = isChat ? curConn : curMem;
    fillSel('budsel', items, cur, isChat ? '— pick a connection —' : '— pick a memory profile —');
    const p = isChat ? conns.find(x => x.id === cur) : memProfs.find(x => x.mem_profiles_id_pk === cur);
    $('budtitle').textContent = p ? p.name : (isChat ? 'Connection' : 'Memory profile');
    $('budintro').innerHTML = INTRO[curTab];
    if (!items.length) {
        $('budbody').innerHTML = `<span class="hint">${isChat ? 'No connections yet — add one on the <a href="/connection.html" class="txm">Connections</a> page.' : 'No memory profiles yet — add one on the <a href="/memsettings.html" class="txm">Memory profiles</a> page.'}</span>`;
    } else if (!p) {
        $('budbody').innerHTML = `<span class="hint">Pick ${isChat ? 'a connection' : 'a memory profile'} in the bar above.</span>`;
    } else {
        $('budbody').innerHTML = curTab === 'chat' ? chatHtml(p) : (curTab === 'inj' ? injHtml(p) : memHtml(p));
        collapseGroups($('budbody'), `mp_bud_${curTab}_`);
        if (curTab === 'inj') updTotals();
    }
    edLockView(!!p);
}

// --- Chat tab: api_profiles ceilings + the per-connection chat budget ---
function chatHtml(p) {
    return pgroupHtml({
        title: 'Connection ceilings',
        hint: 'The most any call through this connection may use — chat replies, memory passes, recaps: whatever a job\'s budget asks, these cap it.',
        fields: [
            { id: 'bd_ctx', type: 'number', label: 'Context size (input)', min: 0, step: 512,
              hint: 'Total prompt cap for this model — every call kind, not just replies. 0 = unlimited.', val: p.context_size || 0 },
            { id: 'bd_maxr', type: 'number', label: 'Max response length (output)', min: 0, step: 128,
              hint: 'Max tokens the model may write per call — the output cap for every call kind. 0 = no cap.', val: p.max_response ?? 2048 },
        ],
    }) + pgroupHtml({
        title: 'Chat reply budgets',
        hint: 'What a chat reply through this connection may ask for — blank fields ride the ceilings above.',
        fields: [
            { id: 'bd_cctx', type: 'number', label: 'Max prompt tokens (input)', title: 'Prompt cap for chat replies',
              hint: `What a reply may spend on its prompt. (ceiling: ${p.context_size || 'unlimited'})`, attrs: 'min="0" step="512"', ph: p.context_size || 'ceiling', val: p.chat?.context ?? '' },
            { id: 'bd_cmax', type: 'number', label: 'Max response length (output)', title: 'Max tokens a reply may write',
              hint: `What a reply may write. (ceiling: ${p.max_response || 'unlimited'})`, attrs: 'min="0" step="128"', ph: p.max_response || 'ceiling', val: p.chat?.response ?? '' },
        ],
    });
}

// --- Injection tab: mem_profiles' per-turn prompt-injection caps ---
function injHtml(p) {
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

// --- Memories tab: what a profile's extraction runs may spend ---
function memHtml(p) {
    const ceil = conns.find(c => c.id === p.extraction_api_profiles_id_fk)?.max_response || 'unlimited';
    return pgroupHtml({
        title: 'Extraction spend',
        hint: `Per-run caps for the memory-writer — the extraction connection's Max response length caps all of these (ceiling: ${ceil}).`,
        fields: [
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
    if (curTab === 'chat') {
        if (!conns.find(x => x.id === curConn)) return mpAlert('Pick a connection first');
        r = await api('profiles/update', {
            id: curConn,
            contextSize: numIn('bd_ctx', 0, 0),
            maxResponse: numIn('bd_maxr', 0, 0),
            chat: { context: $('bd_cctx').value, response: $('bd_cmax').value },
        });
    } else {
        const p = memProfs.find(x => x.mem_profiles_id_pk === curMem);
        if (!p) return mpAlert('Pick a memory profile first');
        const b = curTab === 'inj'
            ? memBody(p, {
                budget: numIn('bd_memb', 800, 50), canonBudget: numIn('bd_canon', 800, 0),
                arcBudget: numIn('bd_arcb', 700, 0), stateBudget: numIn('bd_stateb', 400, 0),
            })
            : (() => {
                const gb = numIn('bd_genb', 0, 0);
                return memBody(p, {
                    genBudget: gb > 0 ? gb : 0, unlimited: gb > 0 ? 0 : 1,
                    responseLength: numIn('bd_resplen', 2000, 256),
                    contextThreshold: numIn('bd_ctxth', 80, 10),
                });
            })();
        r = await api('memprofiles/update', { id: p.mem_profiles_id_pk, ...b });
    }
    if (r?.error) return mpAlert(r.error);
    mpFlashSaved?.();
    await load();
};
window.budCancel = () => render();

async function load() {
    const [pr, mr] = await Promise.all([get('profiles'), get('memprofiles')]);
    conns = pr?.profiles || [];
    memProfs = mr?.profiles || [];
    render();
}
load();
