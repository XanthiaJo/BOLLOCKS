// --- Characters: pick a card, edit it. Creation runs the guided wizard;
// the editor's guided/raw toggles reshape Personality + Example dialogue
// (the raw textareas stay the source of truth). Foreign cards view-only.
let me = '', allCards = [], profs = [];
let edGP = null, edGM = null, edPMode = 'guided', edMMode = 'rows';

// Re-apply read-only to freshly built guided controls — a rebuilt view
// makes new enabled nodes that the one-time disable pass never saw.
const roApply = () => { if (edRO()) document.querySelectorAll('#g_personality input,#g_personality textarea,#g_personality button,#g_mesex input,#g_mesex textarea,#g_mesex button').forEach(el => el.disabled = true); };
const edRO = () => { const c = window.__ep_char_cur().item; return c && c.owner !== me; };

window.setPMode = (mode, init) => {
    if (!init && mode === edPMode) return;
    if (mode === 'guided') {
        if (!init) edGP = gpParse($('ed_personality').value);
        buildPersonalityUI($('g_personality'), edGP);
        $('g_personality').hidden = false; $('ed_personality').hidden = true;
    } else {
        if (!init) $('ed_personality').value = gpCompile(edGP);
        $('g_personality').hidden = true; $('ed_personality').hidden = false;
    }
    edPMode = mode;
    $('p_guided').className = mode === 'guided' ? 'on' : '';
    $('p_raw').className = mode === 'raw' ? 'on' : '';
    roApply();
};
window.setMMode = (mode, init) => {
    if (!init && mode === edMMode) return;
    if (mode === 'rows') {
        if (!init) edGM = gmParse($('ed_mesex').value);
        buildRowsUI($('g_mesex'), edGM);
        $('g_mesex').hidden = false; $('ed_mesex').hidden = true;
    } else {
        if (!init) $('ed_mesex').value = gmCompile(edGM);
        $('g_mesex').hidden = true; $('ed_mesex').hidden = false;
    }
    edMMode = mode;
    $('m_rows').className = mode === 'rows' ? 'on' : '';
    $('m_raw').className = mode === 'raw' ? 'on' : '';
    roApply();
};
// (Re)build both guided views from the textareas — called after any code
// writes field values (edit, clear, advanced-handoff from wizard).
function initGuided() {
    edGP = gpParse($('ed_personality').value);
    edGM = gmParse($('ed_mesex').value);
    setPMode(gpStructured($('ed_personality').value) ? 'guided' : 'raw', true);
    setMMode(gmStructured($('ed_mesex').value) ? 'rows' : 'raw', true);
}

async function loadRefs(id) {
    $('refs').hidden = false;
    $('refs_body').innerHTML = '<div class="hint">loading…</div>';
    const r = await get('cards/refs?id=' + id);
    if (r.error) { $('refs_body').innerHTML = `<div class="hint">${esc(r.error)}</div>`; return; }
    const sec = (t, rows, none) => `<h4 class="mt14 mb4">${t}</h4>` + (rows || `<div class="hint">${none}</div>`);
    $('refs_body').innerHTML =
        sec('In rooms', r.rooms.length ? r.rooms.map(x => `<span class="mtag">${esc(x.name)}</span>`).join(' ') : null, 'not seated anywhere you can see') +
        sec('Memories', r.memories.length ? r.memories.map(m => `<div class="ref"><div class="comment">${esc(m.content)}</div><div class="keys"><span class="mtag m${esc(m.type || 'fact')}">${esc(m.type || 'fact')}</span>${m.origin === 'smart' ? ' <span class="mtag">smart</span>' : ''}${m.scoped ? ' <span class="mtag" title="Pinned to this character">pinned</span>' : ''}${!m.triggers && m.type !== 'state' ? ' <span class="mtag" title="Always injected">canon</span>' : ''} ${m.triggers ? esc(m.triggers) : ''}</div><div class="meta">#${m.id} · ${esc(m.room)}</div></div>`).join('') : null, 'none') +
        sec('Lorebook entries', r.entries.length ? r.entries.map(e => `<div class="ref"><div class="comment">${esc(e.comment || '(untitled)')}</div><div class="keys">${e.constant ? '<span class="mtag">constant</span> ' : ''}${e.keys.map(esc).join(', ') || '<span class="hint">no keys</span>'}</div><div class="meta">${esc(e.book)} · ${esc((e.content || '').slice(0, 140))}${e.content && e.content.length > 140 ? '…' : ''}</div></div>`).join('') : null, 'none') +
        sec('Story threads', r.arcs.length ? r.arcs.map(a => `<div class="ref"><div class="comment">${esc(a.title)}</div><div class="meta">${esc(a.status)} · ${esc(a.room)}</div></div>`).join('') : null, 'none');
}

window.togglePersona = () => { const { item, reload } = window.__ep_char_cur(); if (item) api('persona', { cardId: item.is_persona ? 'null' : item.id }).then(reload); };

window.importCard = async input => {
    const f = input.files[0]; input.value = '';
    if (!f) return;
    let r;
    if (f.name.endsWith('.json')) r = await api('cards/import', { card: await f.text() });
    else { const b64 = await fileToB64(f); r = await api('cards/import', { png_b64: b64 }); }
    if (r.error) return alert(r.error);
    alert('imported ' + r.name); window.__ep_char_cur().reload();
};

initEditorPage({
    key: 'char', title: 'Characters',
    placeholder: '— pick a character —', newLabel: '+ New character',
    draftTitle: 'New character',
    draft: () => openWizard(),
    me: async () => me = (await get('me')).handle,
    groups: [
        { title: 'Basics', fields: [
            { id: 'avatar', type: 'avatar' },
            { id: 'name', label: 'Name' },
            { id: 'nicknames', label: 'Nicknames',
              hintHtml: '<span class="hint">comma separated; other names they answer to — mentioning one can trigger them in \'named\' rooms</span>' },
            { id: 'api_profiles_id_fk', type: 'select', label: 'API profile',
              hint: 'uses default unless changed',
              options: () => connOpts(profs, { none: 'default' }) },
            { id: '_imp', type: 'custom',
              html: () => `<div class="mt14"><button class="imp" onclick="document.getElementById('imp').click()">Import card…</button><input type="file" id="imp" accept=".png,.json" hidden onchange="importCard(this)"></div>` },
        ]},
        { title: 'Description', fields: [
            { id: 'description', type: 'textarea', cls: 'ta-3xl' },
        ]},
        { title: 'Personality', fields: [
            { id: 'personality', type: 'custom',
              html: () => `<div class="gmode"><button type="button" id="p_guided" class="on" onclick="setPMode('guided')">Guided</button><button type="button" id="p_raw" onclick="setPMode('raw')">Raw text</button></div><div id="g_personality"></div><textarea class="ta-2xl" id="ed_personality" hidden></textarea>`,
              write: v => { $('ed_personality').value = v.personality || ''; },
              read: v => { v.personality = edPMode === 'guided' ? gpCompile(edGP) : $('ed_personality').value; } },
        ]},
        { title: 'Scenario', fields: [
            { id: 'scenario', type: 'textarea', cls: 'ta-xl' },
        ]},
        { title: 'First message (greeting)', fields: [
            { id: 'first_message', type: 'textarea', cls: 'ta-2xl' },
        ]},
        { title: 'Example dialogue', fields: [
            { id: 'mes_example', type: 'custom',
              html: () => `<div class="gmode"><button type="button" id="m_rows" class="on" onclick="setMMode('rows')">Rows</button><button type="button" id="m_raw" onclick="setMMode('raw')">Raw text</button></div><div id="g_mesex"></div><div class="hint" id="mesex_hint">Speaker can be {{char}} (this character), {{user}} (the human), or a name.</div><textarea class="ta-2xl" id="ed_mesex" hidden></textarea>`,
              write: v => { $('ed_mesex').value = v.mes_example || ''; },
              read: v => { v.mes_example = edMMode === 'rows' ? gmCompile(edGM) : $('ed_mesex').value; } },
        ]},
        { title: 'Overrides', hint: 'optional', fields: [
            { id: 'system_prompt', label: 'System prompt', type: 'textarea', cls: 'ta-l' },
            { id: 'post_history_instructions', label: 'Post-history instructions', type: 'textarea', cls: 'ta-l' },
        ]},
        { title: 'Agent', hintHtml: '<span class="hint">optional — ACP. Agent cards are managed on the <a href="/agents.html">Agents</a> page — command, working directory, permissions, sessions.</span>', fields: [] },
    ],
    actions: [{ id: 'charpersona', label: '★', cls: 'sec', hidden: true, onclick: 'togglePersona()' }],
    syncActions: (a, meH) => {
        const mine = a && a.owner === meH;
        $('charpersona').hidden = !mine;
        if (mine) { $('charpersona').className = a.is_persona ? 'act' : 'sec'; $('charpersona').textContent = a.is_persona ? '★ Persona' : '★'; }
    },
    load: async () => {
        const [{ cards }, pr] = await Promise.all([get('cards'), get('profiles')]);
        profs = pr?.profiles || [];
        allCards = cards || [];
        return allCards;
    },
    labelOf: c => c.name + (c.is_persona ? ' ★' : ''),
    titleOf: c => (c.owner === me ? 'Edit ' : '') + c.name + (c.owner === me ? '' : ` (${c.owner})`),
    viewOnly: c => c.owner !== me,
    canDelete: (c, meH) => c.owner === meH,
    onEdit: () => { $('wizard').hidden = true; },
    values: c => ({
        avatar: c.avatar ? '/api/avatar?id=' + c.id + '&t=' + Date.now() : '',
        name: c.name,
        nicknames: JSON.parse(c.nicknames || '[]').join(', '),
        api_profiles_id_fk: c.owner === me ? (c.api_profiles_id_fk || '') : '',
        description: c.description, personality: c.personality || '',
        scenario: c.scenario || '', first_message: c.first_message || '',
        mes_example: c.mes_example || '', system_prompt: c.system_prompt || '',
        post_history_instructions: c.post_history_instructions || '',
    }),
    afterFill: a => { if (a) { loadRefs(a.id); initGuided(); } },
    // Mode pills stay live in view — they switch presentation, not edit.
    // Runs after the edlock pass, which would otherwise disable them.
    afterLock: () => {
        ['p_guided', 'p_raw', 'm_rows', 'm_raw'].forEach(i => { $(i).disabled = false; $(i).removeAttribute('data-edlock'); });
        roApply();
    },
    validate: v => v.name.trim() ? null : 'needs a name',
    save: (id, v) => {
        const b = { name: v.name.trim(), description: v.description, personality: v.personality,
            scenario: v.scenario, first_message: v.first_message, mes_example: v.mes_example,
            system_prompt: v.system_prompt, post_history_instructions: v.post_history_instructions,
            nicknames: v.nicknames, creator: me, profileId: Number(v.api_profiles_id_fk) || null };
        return id ? api('cards/update', { id, ...b }) : api('cards', b);
    },
    del: c => api('cards/delete', { id: c.id }),
    delConfirm: () => 'Delete this character?',
});

/* Creation wizard — a guided step-through for new cards. "New character"
   (and the empty picker slot) open this; the editor stays the editing
   path and the escape hatch via wzAdvanced(). */
const WZ_STEPS = ['Basics', 'Character', 'Personality', 'Voice', 'Review'];
let wz = null;
window.openWizard = () => {
    wz = { step: 0, name: '', nicks: '', profileId: '', desc: '', scenario: '', first: '', pendingAv: '', gp: gpParse(''), gm: gmParse('') };
    $(`ep_char_editor`).hidden = true; $('refs').hidden = true;
    $('wizard').hidden = false;
    wzRender();
};
window.wzCancel = () => { $('wizard').hidden = true; wz = null; clearDirty(); };
window.wzStep = d => {
    if (d > 0 && wz.step === 0 && !wz.name.trim()) return alert('needs a name');
    if (d > 0 && wz.step === WZ_STEPS.length - 1) return wzFinish();
    wz.step += d; wzRender();
};
window.wzPickAv = () => window.mpAvatarPick((b64, url) => { wz.pendingAv = b64; $('wz_av').src = url; $('wz_av').classList.remove('voff'); });
window.wzRev = m => { wz.rev = m; wzRender(); };
function wzRender() {
    $('wzsteps').innerHTML = '';
    WZ_STEPS.forEach((t, i) => {
        const s = document.createElement('span');
        s.className = i === wz.step ? 'on' : i < wz.step ? 'done' : '';
        s.textContent = `${i + 1} ${t}`;
        s.onclick = () => {
            if (i > wz.step && wz.step === 0 && !wz.name.trim()) return alert('needs a name');
            wz.step = i; wzRender();
        };
        $('wzsteps').append(s);
    });
    $('wzback').classList.toggle('voff', !wz.step);
    $('wznextbtn').textContent = wz.step === WZ_STEPS.length - 1 ? 'Create character' : 'Next';
    const b = $('wzbody');
    if (wz.step === 0) {
        b.innerHTML = `
      <div class="frow mb6">
        <img id="wz_av" src="" class="aimg w120 voff">
        <div><div class="cap mt0">Picture <small>— optional</small></div>
        <button onclick="wzPickAv()">Choose image</button></div>
      </div>
      <label class="cap">Name</label><input id="wz_name" value="${esc(wz.name)}">
      <label class="cap">Nicknames <small>— comma separated; other names they answer to — mentioning one can trigger them in 'named' rooms</small></label><input id="wz_nicks" value="${esc(wz.nicks)}">
      <label class="cap">API profile <small>— uses default unless changed</small></label>
      <select id="wz_profile" class="wfull">${connOpts(profs, { none: 'default' })}</select>
      <div class="hint mt10">Have a SillyTavern card already? <button class="sec" onclick="document.getElementById('imp').click()">Import it instead</button></div>`;
        if (wz.pendingAv) { $('wz_av').src = 'data:image/png;base64,' + wz.pendingAv; $('wz_av').classList.remove('voff'); }
        $('wz_profile').value = wz.profileId;
        $('wz_name').oninput = e => wz.name = e.target.value;
        $('wz_nicks').oninput = e => wz.nicks = e.target.value;
        $('wz_profile').onchange = e => wz.profileId = e.target.value;
        $('wz_name').focus({ preventScroll: true });
    } else if (wz.step === 1) {
        b.innerHTML = `
      <label class="cap">Description — who they are, how they look, their place in the world</label>
      <textarea id="wz_desc" class="ta-xl">${esc(wz.desc)}</textarea>
      <label class="cap">Scenario <small>— optional; the situation the chat starts in</small></label>
      <textarea id="wz_scen" class="ta-m">${esc(wz.scenario)}</textarea>`;
        $('wz_desc').oninput = e => wz.desc = e.target.value;
        $('wz_scen').oninput = e => wz.scenario = e.target.value;
    } else if (wz.step === 2) {
        b.innerHTML = '<div id="wz_gp"></div>';
        buildPersonalityUI($('wz_gp'), wz.gp);
    } else if (wz.step === 3) {
        b.innerHTML = `
      <label class="cap">First message — what they say when the chat opens</label>
      <textarea id="wz_first" class="ta-xl">${esc(wz.first)}</textarea>
      <label class="cap db mt10">Example dialogue — short exchanges that show their voice</label>
      <div id="wz_gm"></div>
      <div class="hint">Speaker can be {{char}} (this character), {{user}} (the human), or a name.</div>`;
        $('wz_first').oninput = e => wz.first = e.target.value;
        buildRowsUI($('wz_gm'), wz.gm);
    } else {
        const mode = wz.rev || 'review';
        const tog = `<div class="gmode"><button type="button" class="${mode === 'review' ? 'on' : ''}" onclick="wzRev('review')">Review</button><button type="button" class="${mode === 'prompt' ? 'on' : ''}" onclick="wzRev('prompt')">Prompt</button></div>`;
        if (mode === 'prompt') {
            // Mirrors generate.js block assembly — verbatim text per field,
            // empties skipped, in prompt order. first_message isn't in the
            // system prompt (it posts as the opening line), so it's excluded.
            const blocks = [['Description', wz.desc], ['Personality', gpCompile(wz.gp)], ['Scenario', wz.scenario], ['Example dialogue', gmCompile(wz.gm)]]
                .filter(([, v]) => v.trim()).map(([k, v]) => k + ':\n' + v.trim()).join('\n\n');
            b.innerHTML = tog
                + `<pre class="wzprev">${esc(blocks) || '— nothing to send yet —'}</pre>`
                + `<div class="hint">This exact text lands in every reply prompt; {{char}}/{{user}} get substituted at generation. The first message isn't in the prompt — it posts as the opening chat line.</div>`;
        } else {
            const cap = s => s[0].toUpperCase() + s.slice(1);
            const axes = wz.gp.axes.map(ax =>
                `<div class="wzax frow between txd"><span>${cap(ax.l)} ↔ ${cap(ax.r)}</span><span>${traitDesc(ax, ax.v) || '—'}</span></div>`).join('');
            const list = (cap, items) => items && items.length ? `<label class="cap">${cap}</label><div class="mb8">${items.map(esc).join(', ')}</div>` : '';
            const dlg = wz.gm.rows.map(r => r.t === 'brk'
                ? `<div class="tac txf fs85 mt6 mb6">· · · new example · · ·</div>`
                : `<div class="wzline"><b>${esc(r.speaker || '{{char}}')}:</b> ${esc(r.text)}</div>`).join('');
            b.innerHTML = tog + `
        <h4 class="mt6">${esc(wz.name.trim() || '(unnamed)')}</h4>
        <div class="hint">${wz.desc.trim() ? esc(wz.desc.trim()) : 'no description'}</div>
        ${wz.scenario.trim() ? `<label class="cap">Scenario</label><div class="mb8">${esc(wz.scenario.trim())}</div>` : ''}
        <label class="cap">Traits — your slider positions</label>
        <div class="fs85 mb4">${axes}</div>
        ${list('Likes', wz.gp.likes)}${list('Dislikes', wz.gp.dislikes)}${list('Hobbies', wz.gp.hobbies)}${list('Speech quirks', wz.gp.quirks)}
        ${wz.gp.favColour.trim() ? `<label class="cap">Favourite colour</label><div class="mb8">${esc(wz.gp.favColour.trim())}</div>` : ''}
        ${wz.gp.notes.trim() ? `<label class="cap">Extra notes</label><div class="mb8">${esc(wz.gp.notes.trim())}</div>` : ''}
        ${wz.first.trim() ? `<label class="cap">First message</label><pre class="wzprev">${esc(wz.first.trim())}</pre>` : ''}
        ${dlg ? `<label class="cap">Example dialogue</label><div class="wzdlg">${dlg}</div>` : ''}
        ${wz.gm.tail.trim() ? `<label class="cap">Unparsed lines — kept as-is</label><pre class="wzprev">${esc(wz.gm.tail.trim())}</pre>` : ''}`;
        }
    }
}
// Escape hatch — carry everything entered so far into the raw editor.
window.wzAdvanced = () => {
    const w = wz; wzCancel();
    window.__ep_char_raw();
    edSetEditing($('ep_char_editor'), true);
    $('ep_char_f_name').value = w.name; $('ep_char_f_nicknames').value = w.nicks; $('ep_char_f_api_profiles_id_fk').value = w.profileId;
    $('ep_char_f_description').value = w.desc; $('ep_char_f_scenario').value = w.scenario; $('ep_char_f_first_message').value = w.first;
    $('ed_personality').value = gpCompile(w.gp); $('ed_mesex').value = gmCompile(w.gm);
    if (w.pendingAv) window.__ep_char_avstage('avatar', w.pendingAv);
    $('refs').hidden = true;
    initGuided();
    ['p_guided', 'p_raw', 'm_rows', 'm_raw'].forEach(i => { $(i).disabled = false; $(i).removeAttribute('data-edlock'); });
};
async function wzFinish() {
    const b = { name: wz.name.trim(), description: wz.desc, personality: gpCompile(wz.gp), scenario: wz.scenario, first_message: wz.first, mes_example: gmCompile(wz.gm), nicknames: wz.nicks, creator: me, profileId: Number(wz.profileId) || null };
    if (!b.name) return alert('needs a name');
    const r = await api('cards', b);
    if (r.error) return alert(r.error);
    if (wz.pendingAv && r.id) await api('cards/avatar', { id: r.id, png_b64: wz.pendingAv });
    $('wizard').hidden = true; wz = null;
    localStorage.mp_char = r.id;
    window.__ep_char_cur().reload();
}
