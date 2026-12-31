// Agents page (#500) — acp_command cards via the shared editor-page
// skeleton (initEditorPage in layout.js): head select, panel anatomy,
// pick state, view/edit lifecycle and Save/Cancel/Delete are all
// template-owned — this file only declares what differs.
initEditorPage({
    key: 'agent',
    title: 'Agents',
    placeholder: '— pick an agent —',
    newLabel: '+ New agent',
    draftTitle: 'New agent',
    groups: [
        { title: 'Basics', hint: 'How the room sees it.', fields: [
            { id: 'avatar', label: 'Picture', hint: 'Its face in chat.', type: 'avatar' },
            { id: 'name', label: 'Name', hint: 'Its transcript handle ("Name: text") and trigger name.' },
            { id: 'desc', label: 'Description', hint: 'Shown in member lists and card views.', type: 'textarea' },
            { id: 'personality', label: 'Personality', type: 'textarea' },
        ]},
        { title: 'Connection', hint: 'How the server reaches the agent\'s process.', fields: [
            { id: 'cmd', label: 'Command', hint: 'Spawned through sh -c on the server — devin acp, ssh tablet devin acp, nc host 7777.', ph: 'devin acp' },
            { id: 'cwd', label: 'Working directory', hint: 'The agent\'s workspace on ITS host — remote commands only need it to exist there.', ph: '/work' },
            { id: 'perms', label: 'Permissions', hint: 'When the agent asks to run or write something.', type: 'select', options: [
                { v: 'ask', label: 'Ask in chat — /allow or /deny' },
                { v: 'auto', label: 'Auto-approve everything', sel: true },
            ]},
        ]},
    ],
    load: async () => (await get('agents')).agents || [],
    me: async () => (await get('me')).handle,
    labelOf: a => a.name,
    titleOf: a => a.name,
    values: a => ({
        name: a.name, desc: a.description || '', personality: a.personality || '',
        cmd: a.acp_command || '', cwd: a.acp_cwd || '', perms: a.acp_perms === 'ask' ? 'ask' : 'auto',
        avatar: a.avatar ? `/api/avatar?id=${a.id}&t=${Date.now()}` : '',
    }),
    validate: v => (v.name?.trim() && v.cmd?.trim()) ? null : 'name and command are required',
    save: (id, v) => {
        const body = {
            name: v.name.trim(), description: v.desc.trim(), personality: v.personality.trim(),
            acp_command: v.cmd.trim(), acp_cwd: v.cwd.trim(), acp_perms: v.perms,
        };
        return id ? api('cards/update', { id, ...body }) : api('cards', body);
    },
    delConfirm: a => `Delete agent ${a.name}? Its character card goes too.`,
    canDelete: (a, me) => a.owner === me,
    del: a => api('cards/delete', { id: a.id }),
});
