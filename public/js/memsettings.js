// --- Memory profiles page: presets a chat's memory-writer follows ---
let memProfiles = [], apiProfs = [];
let defPrompt = '', defStatePrompt = '', defSweepPrompt = '', defClosePrompt = '', defArcMembersPrompt = '';

// The bracket note inside a call-budget hint tracks the picked
// connection's ceiling — extraction budgets cap at its max_response.
function updCeils() {
    const c = apiProfs.find(p => p.id === Number($('ep_memprof_f_extraction_api_profiles_id_fk')?.value));
    const txt = ` (ceiling: ${c?.max_response || 'unlimited'})`;
    for (const id of ['ep_ceil_genbudget', 'ep_ceil_resplen']) { const el = $(id); if (el) el.textContent = txt; }
}
// Budgets accordion: running total of the enabled per-turn injection caps.
// A row's data-enable names the control that gates it (checkbox, or any
// number/select where 0/empty means off) — gated-off rows dim and drop out.
function updBudgetTotal() {
    const t = $('ep_bt_total'); if (!t) return;
    let peak = 0;
    for (const row of document.querySelectorAll('#budgets .row')) {
        const inp = row.querySelector('input[type=number]:not([disabled])');
        if (!inp) continue;
        const ctl = row.dataset.enable && $(row.dataset.enable);
        const on = !ctl || (ctl.type === 'checkbox' ? ctl.checked : Number(ctl.value) > 0);
        row.classList.toggle('boff', !on);
        if (on) peak += Number(inp.value) || 0;
    }
    t.textContent = Math.max(0, peak);
    const a = $('ep_bt_avg');
    if (a) {
        const refresh = Math.max(1, Number($('ep_memprof_f_mem_refresh')?.value) || 0);
        const mem = $('ep_memprof_f_mem_budget')?.closest('.row').classList.contains('boff') ? 0 : (Number($('ep_memprof_f_mem_budget')?.value) || 0);
        a.textContent = Math.max(0, Math.round(peak - mem + mem / refresh));
    }
}

const num = (x, def, min = 0) => Math.max(min, Number(x) || def);
const PROMPT_FIELDS = ['mem_extraction_prompt', 'mem_state_prompt', 'mem_sweep_prompt', 'mem_close_prompt', 'mem_arc_members_prompt'];

initEditorPage({
    key: 'memprof', pk: 'mem_profiles_id_pk',
    title: 'Memory profiles', nav: mpSettingsTabs(),
    placeholder: '— pick a profile —', newLabel: '+ New profile',
    fields: [{
        id: '_top', type: 'custom',
        html: () => `<div class="frow fend between fwrap g12"><div><label class="lbl db">Profile name</label><input id="ep_memprof_f_name" class="w240"></div>` +
            `<label class="row cbrow grow"><span class="lbl">Read-only mode</span><span class="hint">Protect memories</span><input type="checkbox" id="ep_memprof_f_mem_readonly"></label></div>`,
        write: v => { $('ep_memprof_f_name').value = v.name || ''; $('ep_memprof_f_mem_readonly').checked = !!v.mem_readonly; },
        read: v => { v.name = $('ep_memprof_f_name').value; v.mem_readonly = $('ep_memprof_f_mem_readonly').checked; },
    }],
    groups: [
        {
            id: 'pg_ext', title: 'Extraction', acc: 'mp_mem_acc_ext',
            hint: 'The "memory-writer": how new chat becomes stored memories, threads and scene state.',
            sections: [
                { title: 'Memory LLM', hint: 'A second AI that reads new chat and decides what to store. These settings control how it runs.', fields: [
                    { id: 'extraction_api_profiles_id_fk', type: 'select', label: 'Extraction profile (required)', cls: 'w220',
                      title: 'Which API profile runs memory extraction — smart memories stay off until the room owner picks one.',
                      hint: 'Which API connection the memory-writer uses (set up under Connection). Smart memory can\'t run until you pick one — a small/cheap model is usually plenty.',
                      options: () => connOpts(apiProfs, { none: '— none (extraction off) —', noneVal: '0' }),
                      onchange: 'updCeils()' },
                    { id: 'mem_gen_budget', type: 'number', label: 'Extraction reply cap (tokens)', min: 0, max: 32768,
                      title: 'Max tokens the memory LLM may use per extraction call. Unlimited (0) warns it may be slow/costly.',
                      hintHtml: '<span class="hint">How much the memory-writer may write per run — capped by the extraction connection\'s Max response length. ~4 characters ≈ 1 token. Default: 2000. 0 = unlimited (within that cap) — can be slow or expensive on paid APIs.<span class="ceil" id="ep_ceil_genbudget"></span></span>' },
                    { id: '_act', type: 'info', label: 'Activity lines',
                      hint: 'Set in the chat sidebar\'s System tab — each pass\'s memory → line level (off / counts / detail; scene state also has "changes only") plus the snackbar indicator. They write this profile.' },
                    { id: '_trig', type: 'info', label: 'Contextual triggers',
                      hint: 'Always on: the writer tags each memory with keywords, and a memory is only added to the prompt when a keyword appeared in the last few messages. A memory without keywords is refused.' },
                    { id: 'mem_autotune', type: 'check', label: 'Auto-tune budgets', disabled: true,
                      hint: 'Automatically raise the injection token budget (below) if stored memories keep getting cut off. Temporarily disabled while the design gets reworked.' },
                ]},
                { title: 'Extraction', hint: 'When and how new chat gets turned into stored memories.', fields: [
                    { id: 'mem_every', type: 'number', label: 'Extract after every N new messages', min: 2, max: 100,
                      title: 'How many new messages before the extractor summarizes them.',
                      hint: 'How often the memory-writer runs. Smaller = more up-to-date but more API calls. Default: 10.' },
                    { id: 'mem_extraction_prompt', type: 'prompt', label: 'Extraction prompt template', ph: '(default extraction prompt)',
                      title: 'The instruction sent to the memory LLM when summarizing chat into memories. Leave blank for default.',
                      hint: 'Custom instructions for the memory-writer (e.g. focus on plot, ignore OOC). Leave blank for the built-in prompt',
                      def: () => defPrompt,
                      append: 'Append to the built-in prompt — the text above is added after it instead of replacing it' },
                    { id: 'mem_context_threshold', type: 'number', label: 'Context threshold (%)', min: 10, max: 100,
                      title: 'Summarize early when context usage exceeds this percent.',
                      hint: 'Also run extraction early once the chat fills this % of the model\'s context — so nothing important is lost before old messages get trimmed. Default: 80.' },
                    { id: 'mem_response_length', type: 'number', label: 'Extraction reply fallback (tokens)', min: 256, max: 8192,
                      title: 'Max tokens for the summarizer response.',
                      hintHtml: '<span class="hint">Fallback reply length — only used when the extraction reply cap above is unset. Usually safe to leave alone. Default: 2000.<span class="ceil" id="ep_ceil_resplen"></span></span>' },
                ]},
                { title: 'Active threads', hint: 'Story arcs tracked per chat — managed on the Stories page, or opened/closed automatically by extraction. 0 = extraction ignores threads.', fields: [
                    { id: 'mem_max_arcs', type: 'number', label: 'Max tracked arcs', min: 0, max: 100,
                      title: 'How many open story threads are tracked at once. Oldest-touched threads drop first.' },
                    { id: 'mem_close_prompt', type: 'prompt', label: 'Thread close prompt', ph: '(default thread-close prompt)',
                      title: 'The instruction sent when a thread closes — writes its one-to-two-sentence ending. Leave blank for default.',
                      hint: 'Custom instructions for the thread chronicler. Leave blank for the built-in prompt',
                      def: () => defClosePrompt },
                    { id: 'mem_arc_members_prompt', type: 'prompt', label: 'Thread members prompt', ph: '(default member-selection prompt)',
                      title: 'The instruction sent when a closed thread picks which memories to fold. Leave blank for default.',
                      hint: 'Custom instructions for the member-selection pass on thread close. Leave blank for the built-in prompt',
                      def: () => defArcMembersPrompt },
                ]},
                { title: 'Scene state', hint: 'A "what is true right now" snapshot — locations, held objects, ongoing conditions. The memory-writer refreshes it wholesale (the old snapshot is discarded); it always injects when present.', fields: [
                    { id: 'mem_state', type: 'check', label: 'Track scene state',
                      hint: 'Refresh a live scene snapshot each memory-writer run — who is where, holding what, doing what.' },
                    { id: 'mem_state_every', type: 'number', label: 'Refresh every N extractions', min: 1, max: 50,
                      title: 'Refresh the snapshot every N extraction runs.',
                      hint: '1 = refresh every extraction run; higher = cheaper but staler. Default: 1.' },
                    { id: 'mem_max_state', type: 'number', label: 'Max scene entries', min: 0, max: 200,
                      title: 'Cap on live snapshot lines kept per chat.',
                      hint: 'Cap on snapshot lines kept per chat — the memory-writer\'s output is trimmed to this. Default: 30.' },
                    { id: 'mem_state_prompt', type: 'prompt', label: 'Scene-state prompt template', ph: '(default scene-state prompt)',
                      title: 'The instruction sent to the memory LLM for the scene-state pass. Leave blank for default.',
                      hint: 'Custom instructions for the scene tracker. Leave blank for the built-in prompt',
                      def: () => defStatePrompt },
                ]},
            ],
        },
        {
            id: 'pg_inj', title: 'Injection', acc: 'mp_mem_acc_inj',
            hint: 'What stored memory spends in each reply\'s prompt.',
            fields: [
                { id: 'mem_recent', type: 'number', label: 'Always inject newest N memories', min: 0, max: 50,
                  title: 'The newest N memories inject every reply regardless of trigger words.',
                  hint: 'Recent happenings stay in reach without needing a keyword — they age out as newer memories land, then behave like the rest (trigger-gated). Default: 3.' },
            ],
            sections: [
                { title: 'Budgets', hint: 'Token caps on each block of memory text added to a reply\'s prompt — the totals at the bottom are the worst case and the average per turn.', fields: [{
                    id: '_budgets', type: 'custom',
                    html: () => `<div id="budgets">` +
                        `<div class="row"><span class="lbl" title="Max tokens of memory content injected into each generation prompt.">Memory injection budget</span><span class="hint">Max memory text added to each reply's prompt — beyond this, newer memories are left out (oldest are kept). Injects every Nth reply (see refresh rate). Default: 800.</span><input type="number" id="ep_memprof_f_mem_budget" min="50" max="4000"></div>` +
                        `<div class="row"><span class="lbl" title="Token cap for canon (always-true world facts) in prompts.">Canon injection budget</span><span class="hint">Canon memories (no trigger keywords) inject every turn at full value — immune to the refresh rate. Default: 800.</span><input type="number" id="ep_memprof_f_mem_canon_budget" min="0" max="4000"></div>` +
                        `<div class="row"><span class="lbl" title="Token cap for open-threads context in prompts.">Thread injection budget</span><span class="hint">Cap on open story-thread context — only spent while threads are open, every turn. Default: 700.</span><input type="number" id="ep_memprof_f_mem_arc_budget" min="0" max="4000"></div>` +
                        `<div class="row" data-enable="ep_memprof_f_mem_state"><span class="lbl" title="Token cap for the Scene block in prompts.">Scene injection budget</span><span class="hint">Cap on the live scene-state snapshot — injects every turn while tracking is on. Default: 400.</span><input type="number" id="ep_memprof_f_mem_state_budget" min="0" max="4000"></div>` +
                        `<div class="row btotal"><span class="lbl">Peak per turn</span><span class="hint">Sum of the enabled budgets — the most memory text a single reply can add, all spent inside the replying connection's context size.</span><output id="ep_bt_total"></output></div>` +
                        `<div class="row"><span class="lbl">Average per turn</span><span class="hint">The memory block only injects every Nth reply (its refresh rate) — canon, threads and scene inject every turn.</span><output id="ep_bt_avg"></output></div></div>`,
                    write: v => { for (const [id, d] of [['mem_budget', 800], ['mem_canon_budget', 800], ['mem_arc_budget', 700], ['mem_state_budget', 400]]) $(`ep_memprof_f_${id}`).value = v[id] ?? d; },
                    read: v => { for (const id of ['mem_budget', 'mem_canon_budget', 'mem_arc_budget', 'mem_state_budget']) v[id] = $(`ep_memprof_f_${id}`).value; },
                }]},
                { title: 'Injection settings', hint: 'How the memory block reaches the prompt.', fields: [
                    { id: 'mem_unified', type: 'check', label: 'Unified injection',
                      hint: 'On: memories reach the AI as one "Memories:" block. Off: split into "what happened here" (shared) and "what this character remembers" (personal).' },
                    { id: 'mem_refresh', type: 'number', label: 'Injection refresh every N AI messages', min: 1, max: 50,
                      title: 'How often the injected memory block is rebuilt. 1 = every generation.',
                      hint: 'Only add memories to the prompt every Nth reply — saves tokens on the replies in between. 1 = every reply (default).' },
                ]},
                { title: 'Canon', hint: 'Memories with no trigger keywords are canon — injected every turn, immune to refresh decay. Only user memories can be canon; smart extraction always requires keywords.', fields: [] },
            ],
        },
        {
            id: 'pg_prune', title: 'Pruning & consolidation', acc: 'mp_mem_acc_prune',
            hint: 'Stored-memory housekeeping — how the room keeps its smart memories from piling up. When a cap is exceeded, retold events are merged into chains first (newest telling wins); retirement only touches what\'s still over.',
            sections: [
                { title: 'Caps', hint: 'How many live smart memories a room may hold — overflow retires oldest-first after consolidation.', fields: [
                    { id: 'mem_max', type: 'number', label: 'Max stored smart memories (total)', min: 0, max: 5000,
                      title: 'Cap on auto-extracted memories (total); oldest are retired.',
                      hint: 'Overall cap across all types — oldest are retired first. 0 = unlimited. Default: 50.' },
                    { id: '_capsh', type: 'custom', html: () => '<span class="hint">Caps per memory type — the oldest of that type retire first. 0 = no per-type limit (the total cap still applies). Default: 15 each.</span>' },
                    { id: 'mem_max_fact', type: 'number', label: 'Max per type — fact', min: 0, max: 500, hint: 'things that are true' },
                    { id: 'mem_max_event', type: 'number', label: 'Max per type — event', min: 0, max: 500, hint: 'things that happened' },
                    { id: 'mem_max_relationship', type: 'number', label: 'Max per type — relationship', min: 0, max: 500, hint: 'how characters feel about each other' },
                    { id: 'mem_max_preference', type: 'number', label: 'Max per type — preference', min: 0, max: 500, hint: 'likes and dislikes' },
                ]},
                { title: 'Dormancy', hint: 'A memory earns its slot by being injected — these settings retire the ones that stopped mattering.', fields: [
                    { id: 'mem_prune_messages', type: 'number', label: 'Prune dormant after N messages', min: 0, max: 5000,
                      title: 'Retire triggered smart memories whose keywords haven\'t brought them back into a prompt within the last N room messages.',
                      hint: 'A smart memory that hasn\'t fired within the last N messages retires itself. Canon (no keywords) is exempt. 0 = off (default 50).' },
                ]},
                { title: 'LLM sweep', hint: 'A periodic pass by the language model that merges duplicate memories — it catches paraphrased retellings the scripted overlap sweep can\'t see. The scripted sweep still runs whenever a cap is exceeded.', fields: [
                    { id: 'mem_sweep', type: 'check', label: 'Sweep with the LLM',
                      title: 'Every N extraction runs, the model reviews live memories and merges true duplicates.',
                      hint: 'The model reads the room\'s live memories and merges entries that say the same thing in different words. Hand-arranged chains are never touched.' },
                    { id: 'mem_sweep_every', type: 'number', label: 'Sweep every N extractions', min: 1, max: 500,
                      title: 'Run the LLM sweep every N extraction runs.',
                      hint: 'How often the model reviews stored memories for merges. 1 = every extraction run; higher = fewer calls. Default: 5.' },
                    { id: 'sweep_api_profiles_id_fk', type: 'select', label: 'Sweep profile (optional)', cls: 'w220',
                      title: 'Which API profile runs the sweep — falls back to the extraction profile when unset.',
                      hint: 'API connection for the sweep — a small/cheap model is usually plenty. Leave unset to reuse the extraction profile.',
                      options: () => connOpts(apiProfs, { none: '— same as extraction —', noneVal: '0' }) },
                    { id: 'mem_sweep_prompt', type: 'prompt', label: 'Sweep prompt template', ph: '(default sweep prompt)',
                      title: 'The instruction sent to the sweep LLM — how it judges duplicates. Leave blank for default.',
                      hint: 'Custom instructions for the dedupe sweep — replaces the built-in prompt entirely, including its thread-proposal rules. Leave blank for the built-in prompt',
                      def: () => defSweepPrompt,
                      append: 'Append to the built-in prompt — keeps the thread-proposal rules too' },
                ]},
            ],
        },
    ],
    footHtml: `<button class="del mt12" onclick="window.__ep_memprof_del()">Delete profile</button>`,
    ready: panel => panel.addEventListener('input', updBudgetTotal),
    load: async () => {
        const [{ profiles }, mps] = await Promise.all([get('profiles'), get('memprofiles')]);
        apiProfs = profiles || []; memProfiles = mps?.profiles || [];
        defPrompt = mps?.defaultPrompt || ''; defStatePrompt = mps?.defaultStatePrompt || '';
        defSweepPrompt = mps?.defaultSweepPrompt || ''; defClosePrompt = mps?.defaultClosePrompt || ''; defArcMembersPrompt = mps?.defaultArcMembersPrompt || '';
        return memProfiles;
    },
    labelOf: p => p.name,
    titleOf: p => 'Edit profile: ' + p.name,
    draftTitle: 'New profile',
    blankValues: () => ({ name: '', mem_readonly: 0, extraction_api_profiles_id_fk: 0, mem_gen_budget: 2000, mem_autotune: 0,
        mem_every: 10, mem_extraction_prompt: '', mem_context_threshold: 80, mem_response_length: 2000,
        mem_max_arcs: 10, mem_close_prompt: '', mem_arc_members_prompt: '',
        mem_state: 0, mem_state_every: 1, mem_max_state: 30, mem_state_budget: 400, mem_state_prompt: '',
        mem_recent: 3, mem_budget: 800, mem_canon_budget: 800, mem_arc_budget: 700, mem_unified: 1, mem_refresh: 1,
        mem_max: 50, mem_max_fact: 15, mem_max_event: 15, mem_max_relationship: 15, mem_max_preference: 15,
        mem_prune_messages: 50, mem_sweep: 0, mem_sweep_every: 5, sweep_api_profiles_id_fk: 0, mem_sweep_prompt: '' }),
    values: p => {
        let app = []; try { app = JSON.parse(p.mem_prompt_append || '[]') || []; } catch { app = []; }
        const f = Object.fromEntries(PROMPT_FIELDS.map(x => [x, p[x] || '']));
        const a = Object.fromEntries(PROMPT_FIELDS.map(x => [x + '_app', app.includes(x)]));
        return {
            name: p.name, mem_readonly: !!p.mem_readonly,
            extraction_api_profiles_id_fk: p.extraction_api_profiles_id_fk || 0,
            mem_gen_budget: p.mem_unlimited ? 0 : (p.mem_gen_budget ?? 2000), mem_autotune: 0,
            mem_every: p.mem_every || 10,
            mem_context_threshold: p.mem_context_threshold || 80,
            mem_response_length: p.mem_response_length || 2000,
            mem_max_arcs: p.mem_max_arcs ?? 10,
            mem_state: !!p.mem_state, mem_state_every: p.mem_state_every || 1,
            mem_max_state: p.mem_max_state ?? 30, mem_state_budget: p.mem_state_budget ?? 400,
            mem_recent: p.mem_recent ?? 3,
            mem_unified: !!p.mem_unified, mem_refresh: p.mem_refresh || 1,
            mem_max: p.mem_max ?? 50,
            mem_max_fact: p.mem_max_fact ?? 15, mem_max_event: p.mem_max_event ?? 15,
            mem_max_relationship: p.mem_max_relationship ?? 15, mem_max_preference: p.mem_max_preference ?? 15,
            mem_prune_messages: p.mem_prune_messages ?? 50,
            mem_sweep: !!p.mem_sweep, mem_sweep_every: p.mem_sweep_every || 5,
            sweep_api_profiles_id_fk: p.sweep_api_profiles_id_fk || 0,
            ...f, ...a,
        };
    },
    afterFill: () => { updCeils(); updBudgetTotal(); },
    save: (id, v) => {
        const base = id ? memProfiles.find(x => x.mem_profiles_id_pk === id) : null;
        const gb = Number(v.mem_gen_budget) || 0, unl = gb <= 0;
        const b = {
            name: v.name.trim() || base?.name || 'Profile',
            extractionPrompt: v.mem_extraction_prompt, contextThreshold: num(v.mem_context_threshold, 80),
            responseLength: num(v.mem_response_length, 2000), profileId: Number(v.extraction_api_profiles_id_fk) || 0,
            genBudget: unl ? 0 : (gb || 2000), unlimited: unl ? 1 : 0,
            unified: v.mem_unified ? 1 : 0, autotune: 0, refresh: num(v.mem_refresh, 1, 1),
            activity: base?.mem_activity ? 1 : 0,
            actExtract: base?.mem_act_extract || 'summary', actState: base?.mem_act_state || 'summary',
            actSweep: base?.mem_act_sweep || 'summary', actAudit: base?.mem_act_audit || 'summary',
            actArc: base?.mem_act_arc || 'off',
            every: num(v.mem_every, 10), budget: num(v.mem_budget, 800), max: num(v.mem_max, 50),
            maxFact: num(v.mem_max_fact, 15), maxEvent: num(v.mem_max_event, 15),
            maxRel: num(v.mem_max_relationship, 15), maxPref: num(v.mem_max_preference, 15),
            canonBudget: num(v.mem_canon_budget, 800), maxArcs: num(v.mem_max_arcs, 10), arcBudget: num(v.mem_arc_budget, 700),
            arcProfileId: base?.arc_api_profiles_id_fk || 0,
            state: v.mem_state ? 1 : 0, stateEvery: num(v.mem_state_every, 1, 1), maxState: num(v.mem_max_state, 30),
            stateBudget: num(v.mem_state_budget, 400), statePrompt: v.mem_state_prompt,
            readonly: v.mem_readonly ? 1 : 0, pruneMessages: num(v.mem_prune_messages, 50),
            sweep: v.mem_sweep ? 1 : 0, sweepEvery: num(v.mem_sweep_every, 5, 1),
            sweepProfileId: Number(v.sweep_api_profiles_id_fk) || 0, sweepPrompt: v.mem_sweep_prompt,
            closePrompt: v.mem_close_prompt, arcMembersPrompt: v.mem_arc_members_prompt,
            recent: num(v.mem_recent, 3),
            promptAppend: PROMPT_FIELDS.filter(x => v[x + '_app'] && v[x].trim()),
        };
        return id ? api('memprofiles/update', { id, ...b }) : api('memprofiles', b);
    },
    del: p => api('memprofiles/delete', { id: p.mem_profiles_id_pk }),
    delConfirm: () => 'Delete this memory profile? Chats following it switch to another profile.',
    canDelete: () => true,
});
