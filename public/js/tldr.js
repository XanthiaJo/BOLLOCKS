// --- Catch-up recaps (TLDR) settings: pick a room, edit its recap ---
// Rooms aren't created here — the picker chooses, the editor upserts.
let tldrSubs = {}, tldrProfiles = [];
const ceilOf = id => { const p = tldrProfiles.find(x => x.id === id); return p ? (p.max_response || 'unlimited') : '—'; };
window.ceilTxt = el => { const c = $('ep_tl_ceil'); if (c) c.textContent = ` (ceiling: ${ceilOf(Number(el.value))})`; };

initEditorPage({
    key: 'tldrroom', title: 'Catch-up recaps', nav: mpSettingsTabs(),
    placeholder: '— pick a room —',
    draft: false, emptyTitle: 'Room', empty: '<span class="hint">Pick a room in the bar above.</span>',
    intro: 'Catch-up recaps summarize what you missed when you open a chat — everything since you last spoke, told as a "Catch-up for you" system line. Each recap runs on a cheap connection of yours, picked per room.',
    groups: [{
        title: 'Recap', open: true, fields: [
            { id: 'profileId', type: 'select', label: 'Connection',
              title: 'The connection the recap runs on — must be one of yours.',
              hint: 'Pick the cheap profile this room\'s recaps run on, or "no recap" to pause them.',
              options: () => connOpts(tldrProfiles, { none: '— no recap —' }),
              onchange: 'ceilTxt(this)' },
            { id: 'len', type: 'select', label: 'Recap length',
              title: 'One line, short, a compact paragraph, or bullet points.',
              hint: 'How much the recap says — the prose shape, not the token cap.',
              options: [{ v: 'brief', label: 'One line' }, { v: 'short', label: 'Short' }, { v: 'detailed', label: 'Detailed' }, { v: 'bullets', label: 'Bullet points' }] },
            { id: 'maxTokens', type: 'number', label: 'Max tokens', min: 0, step: 50,
              title: 'Max tokens the recap may use.',
              hintHtml: '<span class="hint">0 = no cap here — the picked connection\'s Max response length still applies. Local models often need the room.<span class="ceil" id="ep_tl_ceil"></span></span>' },
            { id: 'minMsgs', type: 'number', label: 'Min missed lines', min: 1, step: 1,
              title: 'Missed lines needed before a recap fires.',
              hint: 'Skip the recap when you only missed a few — you can just read those. Default 6.' },
        ]
    }],
    load: async () => {
        const d = await get('tldr');
        tldrSubs = Object.fromEntries((d?.subs || []).map(x => [x.room, x]));
        tldrProfiles = (await get('profiles'))?.profiles || [];
        return d?.rooms || [];
    },
    labelOf: r => r.name,
    titleOf: r => r.name,
    values: r => { const s = tldrSubs[r.id]; return s ? { profileId: s.profileId ?? '', len: s.len || 'brief', maxTokens: s.maxTokens || 0, minMsgs: s.minMsgs ?? 6 } : { profileId: '', len: 'brief', maxTokens: 0, minMsgs: 6 }; },
    afterFill: () => ceilTxt($('ep_tldrroom_f_profileId')),
    save: (id, v) => api('tldr', { room: id, profileId: Number(v.profileId) || null, len: v.len, maxTokens: Math.max(0, Number(v.maxTokens)) || 0, minMsgs: Math.max(1, Number(v.minMsgs)) || 6 }),
    del: r => api('tldr/delete', { room: r.id }),
    delLabel: 'Off',
    canDelete: r => !!tldrSubs[r.id],
});
