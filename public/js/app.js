let token = localStorage.mp_token || '';
let me = '';
// ?room=N deep-links (Android notification taps, shareable links) —
// consume the param so a later reload doesn't pin the room.
const roomParam = new URLSearchParams(location.search).get('room');
if (roomParam) history.replaceState(null, '', location.pathname);
let room = Number(roomParam || localStorage.mp_room || 0);
if (roomParam && room) localStorage.mp_room = room;
let es = null;
// SSE liveness: the server sends a real hb event every 20s; esLastSeen is
// the last time ANY stream event arrived. A suspended app can keep a dead
// socket reporting OPEN (Android WebView, sleeping laptops) — the watchdog
// below reconnects after ~75s of silence.
let esLastSeen = 0, streamOpened = false;
let roomIsOwner = false;
let allUsers = [], allCards = [], memberCur = new Set(), roomMembers = [], roomHasAgent = false;

const AS = '';
const $ = id => document.getElementById(id);

// Chat info — Members / Options on row 1, Interface / System / Log on
// row 2, appended under the room list in the left sidebar.
// initSidebar renders h3+div per section inside a toggle wrap; the control
// markup lives here and is injected so ids ($('trigsel') etc.) resolve
// before start() → loadRoom() reads them.
initSidebar({
    tabs: [
        [
            { label: 'Members', on: true, onclick: 'chatTab(0)' },
            { label: 'Options', onclick: 'chatTab(1)' },
        ],
        [
            { label: 'Interface', onclick: 'chatTab(2)' },
            { label: 'System', onclick: 'chatTab(3)' },
            { label: 'Log', id: 'logtab', onclick: 'chatTab(4)' },
        ],
    ],
    sections: [
        { title: 'In this chat', id: 'members', wrap: 'w_mem' },
        { title: 'AI trigger', id: 'trigbox', wrap: 'w_trig' },
        { title: 'Chat settings', id: 'optbox', wrap: 'w_opt', settings: true },
        { title: 'This device', id: 'devbox', wrap: 'w_dev', settings: true },
        { title: 'Last saved memory', id: 'lastmem', wrap: 'w_lastmem' },
        { title: 'Prompt use', id: 'toks', wrap: 'w_toks' },
        { title: 'Prompt log', id: 'plog', wrap: 'w_plog' },
        { title: 'System lines (this device)', id: 'sysvis', wrap: 'w_sysvis', settings: true },
    ],
});
// Sys-line visibility — System-tab checkboxes hide whole system-message
// categories in this browser only (mp_sysshow; absent key = shown). msgEl
// tags each sys li data-stype; hidden categories get .syshide (display:none).
// 'mem' is the master for the mem_* subtypes: while it is off every mem_*
// line hides and its checkbox renders disabled but keeps its stored
// position; while on, each mem_* governs its own pass's lines (unset =
// shown). Toggling a mem_* on turns the master on too.
const SYS_TYPES = [
    ['dice', 'Dice rolls & rulings'], ['tool', 'Tool echoes'], ['thinking', 'AI thinking'],
    ['mem', 'Memory activity'],
    ['mem_extract', 'extraction', 'cbsub'], ['mem_state', 'state', 'cbsub'],
    ['mem_audit', 'audit', 'cbsub'], ['mem_sweep', 'sweep', 'cbsub'], ['mem_arc', 'arcs', 'cbsub'],
    ['tldr', 'Catch-up recaps'], ['image', 'Image captions'], ['sys', 'Other system lines']];
const sysShow = JSON.parse(localStorage.mp_sysshow || '{}');
const sysHidden = k => (k.startsWith('mem_') && sysShow.mem === false) || sysShow[k] === false;
function setSysMsg(k, on) {
    sysShow[k] = on;
    if (on && k.startsWith('mem_')) sysShow.mem = true; // a subtype on implies the master on
    localStorage.mp_sysshow = JSON.stringify(sysShow);
    // Re-evaluate every sys line through sysHidden — the mem master and its
    // subtypes move each other (master off hides + disables the subs; a sub
    // on implies master on).
    document.querySelectorAll('#msgs li[data-stype]').forEach(li => li.classList.toggle('syshide', sysHidden(li.dataset.stype)));
    renderSysVis();
}
$('trigbox').innerHTML = `<select id="trigsel" onchange="setTrig(this.value)" class="wfull">
    <option value="manual">Manual only</option>
    <option value="all">Reply to every message</option>
    <option value="named">Only when named</option>
    <option value="roundrobin">Round-robin</option>
</select>`;
const acpField = f => `<div data-acpoff>${epField(f)}</div>`;
$('optbox').innerHTML = `
    <div id="acphint" class="hint" hidden>Agent room — world, memory, sweep and prompt-size settings only feed prompt assembly, which agents don't use.</div>`
    + acpField({ id: 'worldsel', label: 'World', type: 'select', options: [], onchange: 'setWorld(this.value)' })
    + acpField({ id: 'mprofsel', label: 'Smart memory', type: 'select', options: [], onchange: 'setMProf(this.value)' })
    + acpField({ id: 'cprofsel', label: 'Chat profile', type: 'select', options: [], onchange: 'setCProf(this.value)' })
    + acpField({ id: 'ctxmax', label: 'Max prompt tokens', type: 'number', min: 0, step: 500, hint: '0 = unlimited — capped by the connection\'s context size; oldest history drops first', onchange: 'setCtx(this.value)' })
    + epField({ id: 'imgkeep', label: 'Keep chat images', type: 'number', min: 0, step: 5, hint: '0 = keep all — oldest past the cap are deleted for good', onchange: 'setImgKeep(this.value)' })
    + `<div class="lbl mt10">Chat background</div>
    <div class="frow">
        <input type="file" id="bgfile" accept="image/*" onchange="uploadBg(this)" class="grow fs80">
        <button onclick="clearBg()" class="wauto nomargin">✕</button>
    </div>`;
// Interface tab — everything below is per-device (localStorage-backed), same
// room settings unaffected.
$('devbox').innerHTML =
    epField({ id: 'themesel', label: 'Theme', note: 'per-device', type: 'select', options: Object.entries(THEMES).map(([v, label]) => ({ v, label })), val: localStorage.mp_theme || '', onchange: 'setTheme(this.value)' })
    + `<h4>Composer</h4>`
    + epField({ id: 'entersend', label: 'Enter key sends', type: 'check', onchange: "localStorage.mp_entersend=this.checked?'1':'0'" })
    + epField({ id: 'tool_emoji', label: 'Emoji picker', type: 'check', title: 'Desktop only — touch keyboards have their own emoji', onchange: "setTool('emoji',this.checked)" })
    + epField({ id: 'tool_tts', label: 'Read-aloud button', type: 'check', onchange: "setTool('tts',this.checked)" })
    + epField({ id: 'tool_mic', label: 'Mic button (when available)', type: 'check', onchange: "setTool('mic',this.checked)" })
    + epField({ id: 'tool_npc', label: 'NPC button', type: 'check', onchange: "setTool('npc',this.checked)" })
    + epField({ id: 'tool_img', label: 'Attach-image button', type: 'check', title: 'Attach a jpeg/png/webp to your message (≤4MB)', onchange: "setTool('img',this.checked)" })
    + epField({ id: 'tool_tool', label: 'Tool picker button', type: 'check', title: 'Schema-driven picker for tools bound on the Tools page', onchange: "setTool('tool',this.checked)" });
// Emit side — room-wide, writes the followed profile: each mem_* toggle row
// carries its pass's level select (mem_state covers two passes → two
// selects) and the mem master row the activity post switch. Rendered
// hidden; syncMemAct (roomopt.js) shows + fills them for the room owner.
const MEM_EMIT = {
    mem: ``,
    mem_extract: `<select id="ma_extract" class="emitsel" title="Room-wide — extraction pass: what it stored or refused" onchange="setMemAct('actExtract',this.value)"><option value="off">off</option><option value="summary">counts</option><option value="detail">ops list</option></select>`,
    mem_state: `<select id="ma_state" class="emitsel" title="Room-wide — scene-state refresh; 'changes' lists added/changed/dropped keys" onchange="setMemAct('actState',this.value)"><option value="off">off</option><option value="summary">counts</option><option value="diffs">changes</option><option value="detail">all</option></select>`,
    mem_audit: `<select id="ma_audit" class="emitsel" title="Room-wide — state audit corrections and retractions" onchange="setMemAct('actAudit',this.value)"><option value="off">off</option><option value="summary">counts</option><option value="detail">contents</option></select>`,
    mem_sweep: `<select id="ma_sweep" class="emitsel" title="Room-wide — LLM sweep merges" onchange="setMemAct('actSweep',this.value)"><option value="off">off</option><option value="summary">counts</option><option value="detail">contents</option></select>`,
    mem_arc: `<select id="ma_arc" class="emitsel" title="Room-wide — thread close-out folds" onchange="setMemAct('actArc',this.value)"><option value="off">off</option><option value="detail">outcomes</option></select>`,
};
function renderSysVis() {
    $('sysvis').innerHTML = `<div class="lbl">Show system lines</div><span class="hint">left — hidden in this browser only; right — what the room's profile posts for everyone</span>
        ${SYS_TYPES.map(([k, lbl, cls]) => `<div class="cbline${cls ? ` ${cls}` : ''}"><label class="cb"><input type="checkbox"${sysShow[k] === false ? '' : ' checked'}${k.startsWith('mem_') && sysShow.mem === false ? ' disabled' : ''} onchange="setSysMsg('${k}',this.checked)"> ${lbl}</label>${MEM_EMIT[k] ? `<span class="emit" hidden>${MEM_EMIT[k]}</span>` : ''}</div>`).join('')}`;
    syncMemAct?.();
}
renderSysVis();
$('toks').innerHTML = '<small>generate to see</small>';

// Tab switching toggles the wrap divs; the pick persists per device.
const CHAT_TAB_WRAPS = [['w_mem', 'w_trig'], ['w_opt'], ['w_dev'], ['w_sysvis'], ['w_lastmem', 'w_toks', 'w_plog']];
const LOG_TAB = 4;
let chatTabCur = 0;
function chatTab(i) {
    chatTabCur = i;
    document.querySelectorAll('#sidebar .tab').forEach((t, j) => t.classList.toggle('on', i === j));
    CHAT_TAB_WRAPS.flat().forEach(id => { const w = $(id); if (w) w.hidden = !CHAT_TAB_WRAPS[i].includes(id); });
    localStorage.mp_chatTab = i;
    if (i === LOG_TAB) loadPlog();
}
chatTab(Math.min(Number(localStorage.mp_chatTab) || 0, CHAT_TAB_WRAPS.length - 1));

// Composer tools — which buttons flank the input, toggled per device under
// Interface → Composer. mp_tools is a {emoji,mic,tts,npc:true/false} map;
// absent key = on. stt.js/tts.js may still .remove() a button entirely
// when the browser/backend can't support it.
const TOOL_BTNS = { emoji: 'emojibtn', mic: 'micbtn', tts: 'ttsbtn', npc: 'npcbtn', img: 'imgbtn', tool: 'toolbtn' };
const toolOn = k => JSON.parse(localStorage.mp_tools || '{}')[k] !== false;
function applyComposerTools() {
    for (const [k, id] of Object.entries(TOOL_BTNS)) {
        const el = $(id); if (el) el.hidden = !toolOn(k);
    }
}
function setTool(k, on) {
    const t = JSON.parse(localStorage.mp_tools || '{}'); t[k] = on;
    localStorage.mp_tools = JSON.stringify(t);
    applyComposerTools();
}
applyComposerTools();

// loadRoom is the hub: one parallel burst refetches the view + chrome and
// (re)opens the SSE stream. Feature files (msglist/composer/debug/roomopt)
// own their own state; app.js owns the shared globals they read.
async function loadRoom() {
    typing.clear();
    if (selOn) selToggle(); // a new room's rows shouldn't inherit the old selection
    renderTyping();
    // No chat picked — the header select is the way in; keep the sidebar's
    // chat-info tabs rendered but leave the message area empty.
    if (!room) {
        const { rooms } = await get('rooms');
        renderRooms(rooms);
        $('msgs').innerHTML = '<li class="mes sys"><div class="who"></div><div class="body"><span class="t">Pick a chat above to start.</span></div></li>';
        document.title = 'BOLLOCKS · Chat';
        return;
    }
    // One parallel burst: the room view (paged history), the rooms list
    // (self-heal + chrome + sidebar — saves the triple refetch), and the
    // member pickers' data.
    const [r, roomsRes, { users }, { cards }] = await Promise.all([
        get(`room?id=${room}`), get('rooms'), get('users'), get('cards'),
    ]);
    const rr = roomsRes.rooms;
    // Self-heal a stale room id (e.g. room 1 when only room 2 exists).
    if (r.error) {
        if (Array.isArray(rr) && rr.length) { room = rr[0].id; localStorage.mp_room = room; imgClear(); return loadRoom(); }
        return;
    }
    newBelow = 0; {const b=$('newmsgs');if(b)b.hidden=true;}
    notLatest = false; // chat-search history window resets to the live tail
    $('msgs').innerHTML = '';
    (r.messages || []).forEach(addMsg);
    hasMore = !!r.hasMore; updateMoreBtn();
    // A refire while hidden (SSE error retry, zombie watchdog) mustn't
    // read the room on the user's behalf — seen only counts when the
    // room is actually on screen.
    if (!document.hidden) mpMarkSeen(room, r.messages?.at(-1)?.id);
    // Members split into AI / People groups — headers only when both exist.
    const memRow = m => `<div class="member">` +
        `<a href="/${m.acp ? 'agents' : 'characters'}.html?id=${m.cards_id_fk || m.persona_id}"><img class="av" src="/api/avatar?id=${m.cards_id_fk || m.persona_id || 0}" onerror="this.hidden=true"></a>` +
        (m.kind === 'ai' && m.cards_id_fk
            ? `<span class="mname">${m.card_name}${m.acp ? ' <span class="hint">agent</span>' : ''}</span>` +
              (m.acp ? '' :
              `<input type="range" class="talk" data-mine="${m.mine ? 1 : 0}" min="0" max="100" value="${m.talkativeness ?? 50}" title="talkativeness" oninput="this.nextElementSibling.textContent=this.value+'%'" onchange="setTalk(${m.cards_id_fk},this.value)">` +
              `<span class="tv">${m.talkativeness ?? 50}%</span>`) +
              `<button class="frem" title="Remove" onclick="remMember(${m.cards_id_fk},null,this)">✕</button>`
            : `<span>${m.card_name || m.persona_name || m.handle || '?'} <small>${m.kind}</small></span>` +
              `<button class="frem" title="Remove" onclick="remMember(null,${m.users_id_fk},this)">✕</button>`) +
        `</div>`;
    const mems = r.members || [], ais = mems.filter(m => m.kind === 'ai'), people = mems.filter(m => m.kind !== 'ai');
    const grp = (label, list) => (ais.length && people.length ? `<div class="cap">${label}</div>` : '') + list.map(memRow).join('');
    $('members').innerHTML = grp('AI', ais) + grp('People', people) +
        `<div class="member mt6"><select id="addpick" class="grow fs85"></select>` +
        `<button class="fgen" title="Add" onclick="addMember()">+</button></div>`;
    renderLastMem(r.lastMem);
    roomMembers = r.members || [];
    roomHasAgent = roomMembers.some(m => m.acp);
    document.querySelectorAll('#optbox [data-acpoff]').forEach(el => el.hidden = roomHasAgent);
    const ah = $('acphint'); if (ah) ah.hidden = !roomHasAgent;
    // Log tab is all prompt machinery — off in agent rooms until agent
    // sessions have something worth logging there.
    const lt = $('logtab');
    lt.disabled = roomHasAgent;
    lt.title = roomHasAgent ? 'Agent rooms build no prompt — nothing to log' : '';
    if (roomHasAgent && chatTabCur === LOG_TAB) chatTab(0);
    $('npcmenu').hidden = true;
    memberCur = new Set((r.members || []).flatMap(m => [m.cards_id_fk ? 'c' + m.cards_id_fk : null, m.users_id_fk ? 'u' + m.users_id_fk : null]).filter(Boolean));
    allUsers = users || []; allCards = cards || [];
    fillAddPick();
    if (es) es.close();
    streamOpened = false; esLastSeen = Date.now();
    es = new EventSource(`/api/stream?room=${room}&token=${token}`);
    es.onopen = () => {
        esLastSeen = Date.now();
        // A re-opened stream only delivers NEW events — messages posted
        // while it was down would stay missing until a manual reload.
        // Refetch the newest page; addMsg dedupes by data-mid.
        if (streamOpened) get(`messages?room=${room}`).then(r => (r?.messages || []).forEach(addMsg));
        streamOpened = true;
    };
    es.onmessage = e => {
        esLastSeen = Date.now();
        const d = JSON.parse(e.data);
        if (d.type === 'message' && d.message.rooms_id_fk === room) {
            addMsg(d.message);
            if (!document.hidden) mpMarkSeen(room, d.message.id);
            ttsAuto(d.message);
            if (typing.delete(d.message.name)) renderTyping(); // their reply arrived
            get(`lastmem?room=${room}`).then(renderLastMem);
            renderToks();
            loadPlog();
        }
        if (d.type === 'typing') noteTyping(d);
        if (d.type === 'update' && d.message.rooms_id_fk === room) updMsg(d.message);
        if (d.type === 'delete') {
            if (d.after) document.querySelectorAll('li[data-mid]').forEach(li => { if (+li.dataset.mid >= d.after) li.remove(); });
            else document.querySelector(`li[data-mid="${d.id}"]`)?.remove();
            // Variant sys payloads have no row id — orphans die with their reply.
            document.querySelectorAll('li[data-vsysfor]').forEach(v => {
                if (!document.querySelector(`li[data-mid="${v.dataset.vsysfor}"]`)) v.remove();
            });
        }
        if (d.type === 'mem') {
            if (sysShow.mem !== false) mpFlashSaved(d.phase === 'done' ? (d.count ? `${d.count} new memories` : 'Memories updated') : 'Extracting memories…');
            if (d.phase === 'done') { get(`lastmem?room=${room}`).then(renderLastMem); loadPlog(); }
        }
    };
    // Network drops auto-retry, but an HTTP error response leaves the source
    // CLOSED forever — reopen it or live updates silently stop until refresh.
    es.onerror = () => { if (es.readyState === EventSource.CLOSED) setTimeout(loadRoom, 3000); };
    renderRooms(rr);
    renderWorld();
    renderToks();
    loadPlog();
    // Room chrome (title, owner controls, bg) comes from the rooms list
    // already fetched above — no third round trip.
    const rmeta = (rr || []).find(x => x.id === room);
    document.title = `BOLLOCKS · ${rmeta?.name || `room ${room}`}`;
    $('chatname').textContent = rmeta?.name || `room ${room}`;
    roomIsOwner = !!rmeta?.is_owner;
    applyOwnerUI();
    if (rmeta) { $('trigsel').value = rmeta.ai_trigger || 'manual'; $('ctxmax').value = rmeta.max_context || 0; $('imgkeep').value = rmeta.img_keep || 0; renderMProf(rmeta); renderCProf(rmeta); }
    $('chat').style.setProperty('--bg', rmeta?.bg ? `url(/api/roombg?id=${room})` : 'none');
}

async function renderRooms(rooms) {
    if (!rooms) ({ rooms } = await get('rooms'));
    const sel = $('roomsel');
    const items = (rooms || []).map(r => ({ id: r.id, name: `${(r.members || 0) > 2 ? '👥' : '👤'} ${r.name}` }));
    // _names feeds mpPaintUnread — option labels get a "(n)" unread suffix.
    sel._names = Object.fromEntries(items.map(i => [i.id, i.name]));
    fillSel('roomsel', items, room, '— pick a chat —');
    const meta = (rooms || []).find(r => r.id === room);
    const acts = $('roomacts'); if (acts) acts.hidden = !meta?.is_owner;
    // The room name is the crumb's current segment — its dropdown lists
    // every chat (plus + New chat), same entries the picker offers.
    $('pgcrumb').innerHTML = mpCrumbHtml(mpCrumbs(), {
        cur: meta?.name || (room ? `room ${room}` : 'Chat'), curId: 'chatname',
        tabs: items.map(i => ({ label: i.name, onclick: `pick(${i.id})`, on: i.id === room }))
            .concat([{ label: '+ New chat', onclick: 'newRoom()' }]),
    });
    mpPaintUnread();
}
function roomSel(s) {
    const id = Number(s.value);
    if (id) pick(id); else s.value = String(room); // chat can't be roomless — snap back
}
function applyOwnerUI() {
    for (const id of ['trigsel', 'worldsel', 'mprofsel', 'cprofsel', 'ctxmax', 'imgkeep', 'bgfile']) {
        const el = $(id); if (el) el.disabled = !roomIsOwner;
    }
    document.querySelectorAll('#members .talk').forEach(el => el.disabled = !(roomIsOwner || el.dataset.mine === '1'));
    fillAddPick();
}
function fillAddPick() {
    const sel = $('addpick'); if (!sel) return;
    // Non-owners may only seat their own characters; seating other users is owner-only.
    const users = roomIsOwner ? allUsers : [];
    let cards = roomIsOwner ? allCards : allCards.filter(c => c.owner === me);
    // Agent rooms are 1:1 — an agent seats into a room with no other AI,
    // and no AI joins a room that already has one (the server enforces too).
    const roomHasAi = roomMembers.some(m => m.kind === 'ai');
    cards = cards.filter(c => !(roomHasAgent || (roomHasAi && (c.acp_command || '').trim())));
    sel.innerHTML =
        users.filter(x => !memberCur.has('u' + x.id)).map(x => `<option value="u${x.id}">${x.handle}</option>`).join('') +
        cards.filter(x => !memberCur.has('c' + x.id)).map(x => `<option value="c${x.id}">${x.name} (${(x.acp_command || '').trim() ? 'agent' : 'ai'})</option>`).join('') || '<option>— everyone\'s in —</option>';
}
function pick(id) { room = id; localStorage.mp_room = id; imgClear(); loadRoom(); }
// Coming back to the tab counts as having seen the room's tail — without
// this, messages that streamed in while hidden stay unread forever.
// It's also the zombie-socket check: after a suspend the stream may
// report OPEN while dead (missed heartbeats) or never have reconnected —
// reload the room rather than sit silently stale.
document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    mpMarkSeen(room, Number(document.querySelector('#msgs li:last-child')?.dataset.mid));
    if (es && (es.readyState !== EventSource.OPEN || Date.now() - esLastSeen > 45e3)) loadRoom();
});
// Zombie-socket watchdog: OPEN + silent through ~4 heartbeats = dead.
setInterval(() => {
    if (!document.hidden && es?.readyState === EventSource.OPEN && Date.now() - esLastSeen > 75e3) loadRoom();
}, 30000);
async function renameRoom(id) {
    const n = await mpPrompt('Rename chat', { label: 'Name' });
    if (!n) return;
    await api('rooms/update', { id, name: n });
    loadRoom();
}
async function delRoom(id) {
    if (!await mpConfirm('Delete this chat and all its messages?', { danger: true, ok: 'Delete' })) return;
    await api('rooms/delete', { id });
    if (room === id) { room = 0; localStorage.mp_room = 0; }
    loadRoom();
}

async function addMember() {
    const v = $('addpick').value;
    if (!v) return;
    const [kind, id] = [v[0], Number(v.slice(1))];
    const r = await api('members', kind === 'c' ? { room, cardId: id } : { room, userId: id });
    if (r.error) mpAlert(r.error);
    loadRoom();
}
async function remMember(cardId, userId, btn) {
    btn.disabled = true;
    await api('members/remove', { room, cardId, userId });
    loadRoom();
}
async function newRoom() {
    const name = await mpPrompt('New chat', { label: 'Name', ph: 'Chat name' });
    if (!name?.trim()) return;
    const r = await api('rooms', { name: name.trim() });
    if (r.id) pick(r.id);
}

let persona = null;
let meId = 0;
function renderLastMem(m) {
    $('lastmem').innerHTML = m ? `<div class="txm">${esc(m.text)}</div>` : '<div class="txn">none yet</div>';
}
async function start() {
    // The chat header uses the shared crumb row on the page backdrop —
    // renderRooms rebuilds it once the room list lands: the room name is
    // the current segment (chatname) and drops the chat switcher.
    $('pgcrumb').innerHTML = mpCrumbHtml(mpCrumbs(), { cur: 'Chat', curId: 'chatname', curSwitch: false });
    $('entersend').checked = localStorage.mp_entersend === undefined
        ? !matchMedia('(pointer:coarse)').matches
        : localStorage.mp_entersend === '1';
    for (const k of Object.keys(TOOL_BTNS)) { const c = $('tool_' + k); if (c) c.checked = toolOn(k); }
    $('msgs').addEventListener('scroll', () => {
        const el = $('msgs');
        if (el.scrollTop < 40) loadOlder();
        if (newBelow && el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
            newBelow = 0;
            {const b=$('newmsgs');if(b)b.hidden=true;}
        }
    });
    $('in').addEventListener('input', cmdFilter);
    $('in').addEventListener('blur', () => { $('cmdmenu').hidden = true; });
    $('in').addEventListener('input', () => {
        const now = Date.now();
        if ($('in').value.trim() && now - lastTypePing > 2000) {
            lastTypePing = now;
            api('typing', { room, cardId: persona?.id || null }).catch(() => {});
        }
    });
    const [m, { rooms }] = await Promise.all([get('me'), get('rooms')]);
    me = m.handle || 'you';
    meId = m.id || 0;
    persona = m.persona || null;
    // A saved id that no longer exists falls back to the first room; no
    // saved id at all stays on the pick-a-chat placeholder.
    if (room && rooms && rooms.length && !rooms.some(r => r.id === room)) {
        room = rooms[0].id;
        localStorage.mp_room = room;
    }
    await loadRoom();
}

start();
