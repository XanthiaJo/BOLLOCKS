// Agents page (#500) — the process view for acp_command cards. Character
// fields (persona, prompts, world bindings) do nothing for an agent, so
// they stay on the Characters page; this surface carries what an agent
// actually is: its spawn line, its workspace, its permission mode, and
// its live sessions (wake/stop, pending permissions, last activity).
// Layout mirrors characters.html — head select + single editor panel.
let agents = [], me = '';

initHead($('pagehead'), {
    title: 'Agents',
    select: { id: 'agentsel', onchange: 'pickAgent(Number(this.value))' },
    actions: [
        { id: 'agentdel', label: 'Delete', cls: 'del', hidden: true, onclick: 'delAgent()' }],
    newBtn: { label: '+ New agent', onclick: 'newAgent()' },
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

const selId = () => Number($('ed_id').value) || 0;
const selAgent = () => agents.find(a => a.id === selId());

async function load() {
    // ?id=<card> deep-link — consume once so later reloads keep the pick.
    const qid = new URLSearchParams(location.search).get('id');
    if (qid) { localStorage.mp_agent = qid; history.replaceState(null, '', location.pathname); }
    const [{ agents: ag }, who] = await Promise.all([get('agents'), get('me')]);
    me = who.handle; agents = ag || [];
    const want = Number(localStorage.mp_agent) || selId();
    fillSel('agentsel', agents.map(a => ({ id: a.id, name: a.name })), want, '— pick an agent —');
    const a = agents.find(x => x.id === want);
    a ? edit(a) : clearEd();
    $('anone').hidden = agents.length || !$('aform').hidden;
    $('agentdel').hidden = !(a && a.owner === me);
}

function pickAgent(id) {
    if (!id) { localStorage.mp_agent = 0; return newAgent(); }
    const a = agents.find(x => x.id === id); if (!a) return;
    localStorage.mp_agent = id;
    edit(a);
}

function edit(a) {
    $('ed_id').value = a.id;
    $('edtitle').textContent = a.name;
    $('ed_av').src = a.avatar ? `/api/avatar?id=${a.id}&t=${Date.now()}` : '';
    $('ed_charlink').href = `/characters.html?id=${a.id}`;
    $('ed_name').value = a.name;
    $('ed_cmd').value = a.acp_command || '';
    $('ed_cwd').value = a.acp_cwd || '';
    $('ed_perms').value = a.acp_perms === 'ask' ? 'ask' : 'auto';
    $('ed_desc_wrap').hidden = !a.description;
    $('ed_desc').textContent = a.description || '';
    $('lv_sessions').innerHTML = a.sessions.length ? a.sessions.map(s => sessRow(a, s)).join('') : '<span class="hint">no sessions</span>';
    $('lv_rooms').innerHTML = roomChips(a);
    $('live').hidden = false;
    $('aform').hidden = true;
    $('anone').hidden = true;
    $('editor').hidden = false;
    clearDirty();
}

function clearEd() {
    $('ed_id').value = '';
    $('editor').hidden = true;
    $('live').hidden = true;
    $('agentdel').hidden = true;
}

// Cancel convention: editing → reset fields to the loaded agent.
function cancelEd() { const a = selAgent(); a ? edit(a) : clearEd(); }

function newAgent() {
    clearEd();
    $('anone').hidden = true;
    $('aform').hidden = false;
    $('af_name').focus();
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
    if (r.id) localStorage.mp_agent = r.id;
    load();
}

async function saveAgent() {
    const id = selId(); if (!id) return;
    const r = await api('cards/update', {
        id, name: $('ed_name').value.trim(), acp_command: $('ed_cmd').value.trim(),
        acp_cwd: $('ed_cwd').value.trim(), acp_perms: $('ed_perms').value,
    });
    if (r.error) return alert(r.error);
    localStorage.mp_agent = id;
    load();
}

async function delAgent() {
    const a = selAgent(); if (!a) return;
    if (!confirm(`Delete agent ${a.name}? Its character card goes too.`)) return;
    const r = await api('cards/delete', { id: a.id });
    if (r.error) return alert(r.error);
    localStorage.mp_agent = 0;
    load();
}

const wakeSess = async (cardId, room) => { const r = await api('agents/session', { cardId, room, action: 'wake' }); if (r.error) alert(r.error); load(); };
const stopSess = async (cardId, room) => { const r = await api('agents/session', { cardId, room, action: 'stop' }); if (r.error) alert(r.error); load(); };

load();
