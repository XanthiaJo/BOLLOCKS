// Agents page (#500) — the process view for acp_command cards. Character
// fields (persona, prompts, world bindings) do nothing for an agent, so
// they stay on the Characters page; this surface carries what an agent
// actually is: its spawn line, its workspace, its permission mode, and
// its live sessions (wake/stop, pending permissions, last activity).
let agents = [];

initHead($('pagehead'), {
    title: 'Agents',
    newBtn: { label: '+ New agent', onclick: "newAgent()" },
});

const ago = t => !t ? 'never' :
    (d => d < 90 ? `${d}s ago` : d < 5400 ? `${Math.round(d / 60)}m ago` : d < 129600 ? `${Math.round(d / 3600)}h ago` : `${Math.round(d / 86400)}d ago`)
    (Math.max(0, (Date.now() - t) / 1000 | 0));

const sessState = s => s.dead ? `<span class="hint">dead${s.exitReason ? ` — ${esc(s.exitReason)}` : ''}</span>`
    : s.turnActive ? '<span class="badge">turn running</span>' : 'idle';

const sessRow = (a, s) =>
    `<div class="grow-line"><span class="sp">${esc(roomName(a, s.roomId))}</span>` +
    `<span>${sessState(s)} · active ${ago(s.lastActivity)}` +
    `${s.permsPending ? ` · <b>${s.permsPending} permission${s.permsPending > 1 ? 's' : ''} waiting</b>` : ''}` +
    `${s.agent ? ` · ${esc(s.agent.name || 'agent')}${s.agent.version ? ' ' + esc(s.agent.version) : ''}` : ''}</span>` +
    `<button class="sec" onclick="stopSess(${a.id},${s.roomId})">Stop</button></div>`;

const roomName = (a, rid) => a.rooms.find(r => r.id === rid)?.name || `room ${rid}`;

const roomChips = a => a.rooms.map(r => {
    const live = a.sessions.some(s => s.roomId === r.id && !s.dead);
    return `<span class="grow-line"><span class="sp">${esc(r.name)}</span>` +
        (live ? '<span class="hint">session live</span>' : `<button class="sec" onclick="wakeSess(${a.id},${r.id})">Wake</button>`) + `</span>`;
}).join('') || '<span class="hint">not seated in any room — seat it from the room Members panel</span>';

function agentPanel(a) {
    const live = a.sessions.filter(s => !s.dead);
    const badge = live.some(s => s.turnActive) ? 'running'
        : live.length ? 'idle' : '';
    return `<div class="acc"><div class="acc-h"><div class="acc-t">` +
        `${a.avatar ? `<img class="aimg a-sm" src="/api/avatar?id=${a.id}" onerror="this.remove()"> ` : ''}${esc(a.name)}` +
        `${a.owner ? ` <span class="hint">${esc(a.owner)}</span>` : ''}${badge ? ` <span class="badge">${badge}</span>` : ''}` +
        `</div><span class="arrow">▸</span></div><div class="acc-b">` +
        `<div class="cap">Agent command</div><input id="ac_cmd_${a.id}" value="${esc(a.acp_command)}">` +
        `<div class="cap mt6">Working directory</div><input id="ac_cwd_${a.id}" value="${esc(a.acp_cwd || '')}" placeholder="server's cwd">` +
        `<div class="cap mt6">Permissions</div><select id="ac_perms_${a.id}" class="wfull">` +
        `<option value="ask"${a.acp_perms === 'ask' ? ' selected' : ''}>Ask in chat — /allow or /deny</option>` +
        `<option value="auto"${a.acp_perms !== 'ask' ? ' selected' : ''}>Auto-approve everything</option></select>` +
        (a.description ? `<div class="cap mt6">Description</div><div class="m mb6">${esc(a.description)}</div>` : '') +
        `<div class="cap mt6">Sessions</div>` +
        (a.sessions.length ? a.sessions.map(s => sessRow(a, s)).join('') : '<span class="hint">no sessions</span>') +
        `<div class="cap mt6">Rooms</div>` + roomChips(a) +
        `<div class="frow mt10"><button onclick="saveAgent(${a.id})">Save</button>` +
        `<a class="sec btn-a" href="/characters.html?id=${a.id}">Edit character fields</a>` +
        `<button class="del" onclick="delAgent(${a.id})">Delete</button></div>` +
        `</div></div>`;
}

async function load() {
    const r = await get('agents');
    agents = r.agents || [];
    $('alist').innerHTML = agents.length ? agents.map(agentPanel).join('')
        : '<div class="panel"><span class="hint">No agents yet — create one to drive a live ACP process in your rooms.</span></div>';
    document.querySelectorAll('#alist .acc-h').forEach(h => h.onclick = () => {
        h.classList.toggle('open'); h.nextElementSibling?.classList.toggle('open');
    });
}

async function createAgent() {
    const name = $('af_name').value.trim(), command = $('af_cmd').value.trim();
    if (!name || !command) return alert('name and command are required');
    const r = await api('cards', {
        name, acp_command: command, acp_cwd: $('af_cwd').value.trim(),
        acp_perms: $('af_perms').value, description: '',
    });
    if (r.error) return alert(r.error);
    $('aform').hidden = true; $('af_name').value = ''; $('af_cmd').value = '';
    load();
}

async function saveAgent(id) {
    const r = await api('cards/update', {
        id, acp_command: $(`ac_cmd_${id}`).value.trim(),
        acp_cwd: $(`ac_cwd_${id}`).value.trim(), acp_perms: $(`ac_perms_${id}`).value,
    });
    if (r.error) return alert(r.error);
    load();
}

async function delAgent(id) {
    const a = agents.find(x => x.id === id);
    if (!confirm(`Delete agent ${a?.name || id}? Its character card goes too.`)) return;
    const r = await api('cards/delete', { id });
    if (r.error) return alert(r.error);
    load();
}

const wakeSess = async (cardId, room) => { const r = await api('agents/session', { cardId, room, action: 'wake' }); if (r.error) alert(r.error); load(); };
const stopSess = async (cardId, room) => { const r = await api('agents/session', { cardId, room, action: 'stop' }); if (r.error) alert(r.error); load(); };
const newAgent = () => { $('aform').hidden = !$('aform').hidden; };

load();
