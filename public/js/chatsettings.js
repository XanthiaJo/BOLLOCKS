// --- Idle chat page: presets a room follows for spontaneous speech ---
let chatProfiles = [];

initEditorPage({
    key: 'chatprof', pk: 'chat_profiles_id_pk',
    title: 'Idle chat', nav: mpSettingsTabs(),
    placeholder: '— pick a profile —', newLabel: '+ New profile',
    fields: [{ id: 'name', label: 'Profile name', cls: 'w240' }],
    groups: [
        {
            id: 'pg_spont', title: 'Spontaneous speech', acc: 'mp_chat_acc_spont',
            hint: 'AI members speak up on their own after a lull — no human prompt needed (#231). A chat that follows this profile gets it; unlink the profile to switch it off.',
            sections: [
                { title: 'Cadence', hint: 'How long the room must be quiet before anyone may volunteer a line.', fields: [
                    { id: 'chat_after', type: 'duration', label: 'Speak up after',
                      title: 'How long a room must be quiet before it becomes eligible for a spontaneous message.',
                      hint: 'A quiet room waits this long before the dice roll. Default: 5 minutes.' },
                    { id: 'chat_jitter', type: 'duration', label: 'Random jitter',
                      title: 'Random extra time added to each roll so it doesn\'t fire like a metronome.',
                      hint: 'Up to this much extra time is added each time — banter shouldn\'t arrive on a schedule. Default: 2 minutes.' },
                ]},
                { title: 'Guards', hint: 'What stops the AIs talking to each other forever.', fields: [
                    { id: 'chat_max_chain', type: 'number', label: 'Max AI chain', min: 1, max: 50, cls: 'iw80',
                      title: 'Max consecutive AI messages with no human line between them.',
                      hint: 'After this many AI messages without a human word, spontaneous speech pauses until someone human speaks. Default: 3.' },
                ]},
            ],
        },
        {
            id: 'pg_tbi', title: 'To be implemented', acc: 'mp_chat_acc_tbi',
            hint: 'Planned features — these controls are placeholders and don\'t save yet.',
            sections: [
                { title: 'Quiet hours', fields: [{ id: '_qh', type: 'custom', html: () =>
                    `<div class="ph"><div class="row"><span class="lbl" title="Start of the daily window where spontaneous speech is paused.">Quiet from</span><input value="23:00" disabled class="w80"></div>` +
                    `<div class="row"><span class="lbl" title="End of the daily quiet window.">Quiet until</span><input value="07:00" disabled class="w80"></div></div>` }]},
                { title: 'Banter', fields: [{ id: '_ban', type: 'custom', html: () =>
                    `<div class="ph"><label class="cb"><input type="checkbox" disabled> Prefer replying to another AI's last line</label>` +
                    `<label class="cb"><input type="checkbox" disabled> Allow topic changes when the room goes stale</label></div>` }]},
            ],
        },
    ],
    load: async () => { chatProfiles = (await get('chatprofiles'))?.profiles || []; return chatProfiles; },
    labelOf: p => p.name,
    titleOf: p => 'Edit profile: ' + p.name,
    draftTitle: 'New profile',
    blankValues: () => ({ name: '', chat_after: 300, chat_jitter: 120, chat_max_chain: 3 }),
    values: p => ({ name: p.name, chat_after: p.chat_after ?? 300, chat_jitter: p.chat_jitter ?? 120, chat_max_chain: p.chat_max_chain ?? 3 }),
    save: (id, v) => {
        const b = { name: v.name.trim() || 'Profile', after: Math.max(1, v.chat_after || 300), jitter: v.chat_jitter, maxChain: Math.max(1, v.chat_max_chain || 3) };
        return id ? api('chatprofiles/update', { id, ...b }) : api('chatprofiles', b);
    },
    del: p => api('chatprofiles/delete', { id: p.chat_profiles_id_pk }),
    delConfirm: () => 'Delete this chat profile? Chats following it switch to another profile.',
    canDelete: () => true,
});
