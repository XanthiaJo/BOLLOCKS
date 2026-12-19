let token = localStorage.mp_token || '';
let me = '';
let room = Number(localStorage.mp_room || 1);
let es = null;
let roomIsOwner = false;
let allUsers = [], allCards = [], memberCur = new Set(), roomMembers = [];

const AS = '';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const api = (p, b, method = 'POST') => fetch(`/api/${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(method === 'POST' ? { body: JSON.stringify(b || {}) } : {}),
}).then(r => r.status === 401 ? location = '/login.html' : r.json());
const get = p => api(p, null, 'GET');

// Right sidebar — shared skeleton with Members / Options / Debug tabs.
// initSidebar renders h3+div per section inside a toggle wrap; the control
// markup lives here and is injected so ids ($('trigsel') etc.) resolve
// before start() → loadRoom() reads them.
initSidebar({
    tabs: [
        { label: 'Members', on: true, onclick: 'chatTab(0)' },
        { label: 'Options', onclick: 'chatTab(1)' },
        { label: 'Debug', onclick: 'chatTab(2)' },
    ],
    sections: [
        { title: 'In this chat', id: 'members', wrap: 'w_mem' },
        { title: 'AI trigger', id: 'trigbox', wrap: 'w_trig' },
        { title: 'Chat settings', id: 'optbox', wrap: 'w_opt' },
        { title: 'Last saved memory', id: 'lastmem', wrap: 'w_lastmem' },
        { title: 'Prompt use', id: 'toks', wrap: 'w_toks' },
        { title: 'Prompt log', id: 'plog', wrap: 'w_plog' },
    ],
});
$('trigbox').innerHTML = `<select id="trigsel" onchange="setTrig(this.value)" style="width:100%">
    <option value="manual">Manual only</option>
    <option value="all">Reply to every message</option>
    <option value="named">Only when named</option>
    <option value="roundrobin">Round-robin</option>
</select>`;
$('optbox').innerHTML = `
    <div class="cap">World</div>
    <select id="worldsel" onchange="setWorld(this.value)" style="width:100%"></select>
    <div class="cap">Smart memory</div>
    <select id="mprofsel" onchange="setMProf(this.value)" style="width:100%"></select>
    <div style="font-size:.8em;color:var(--dim);margin-top:8px" title="Cap on total prompt size — oldest history is dropped when exceeded">Max prompt tokens (0 = unlimited)</div>
    <input type="number" id="ctxmax" min="0" step="500" onchange="setCtx(this.value)" style="width:100%">
    <div class="cap">Chat background</div>
    <div style="display:flex;gap:6px">
        <input type="file" id="bgfile" accept="image/*" onchange="uploadBg(this)" style="flex:1;font-size:.8em;min-width:0">
        <button onclick="clearBg()" style="width:auto;margin:0">✕</button>
    </div>
    <div class="cap">Composer</div>
    <label class="cb"><input type="checkbox" id="entersend" onchange="localStorage.mp_entersend=this.checked?'1':'0'"> Enter key sends</label>
    <label class="cb"><input type="checkbox" id="tool_emoji" onchange="setTool('emoji',this.checked)" title="Desktop only — touch keyboards have their own emoji"> Emoji picker</label>
    <label class="cb"><input type="checkbox" id="tool_tts" onchange="setTool('tts',this.checked)"> Read-aloud button</label>
    <label class="cb"><input type="checkbox" id="tool_mic" onchange="setTool('mic',this.checked)"> Mic button (when available)</label>
    <label class="cb"><input type="checkbox" id="tool_npc" onchange="setTool('npc',this.checked)"> NPC button</label>`;
$('toks').innerHTML = '<small>generate to see</small>';

// Tab switching toggles the wrap divs; the pick persists per device.
const CHAT_TAB_WRAPS = [['w_mem', 'w_trig'], ['w_opt'], ['w_lastmem', 'w_toks', 'w_plog']];
let chatTabCur = 0;
function chatTab(i) {
    chatTabCur = i;
    document.querySelectorAll('#rsidebar .tab').forEach((t, j) => t.classList.toggle('on', i === j));
    CHAT_TAB_WRAPS.flat().forEach(id => { const w = $(id); if (w) w.style.display = CHAT_TAB_WRAPS[i].includes(id) ? '' : 'none'; });
    localStorage.mp_chatTab = i;
    if (i === 2) loadPlog();
}
chatTab(Math.min(Number(localStorage.mp_chatTab) || 0, CHAT_TAB_WRAPS.length - 1));

// Composer tools — which buttons flank the input, toggled per device under
// Options → Composer. mp_tools is a {emoji,mic,tts,npc:true/false} map;
// absent key = on. stt.js/tts.js may still .remove() a button entirely
// when the browser/backend can't support it.
const TOOL_BTNS = { emoji: 'emojibtn', mic: 'micbtn', tts: 'ttsbtn', npc: 'npcbtn' };
const toolOn = k => JSON.parse(localStorage.mp_tools || '{}')[k] !== false;
function applyComposerTools() {
    for (const [k, id] of Object.entries(TOOL_BTNS)) {
        const el = $(id); if (el) el.style.display = toolOn(k) ? '' : 'none';
    }
}
function setTool(k, on) {
    const t = JSON.parse(localStorage.mp_tools || '{}'); t[k] = on;
    localStorage.mp_tools = JSON.stringify(t);
    applyComposerTools();
}
applyComposerTools();

// Emoji picker — 😀 toggles a grid popover above the composer (desktop
// only; the button is display:none under the mobile breakpoint). Clicks
// insert at the caret and feed a localStorage recents row.
const EMOJI_CATS = [
    ['Smileys', '😀 😃 😄 😁 😆 😅 😂 🤣 ☺️ 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🤩 🥳 😏 😒 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 🤑 🤠'],
    ['Gestures', '👋 🤚 🖐 ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 🖕 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 💪'],
    ['People', '🧑 👩 👨 🧒 👧 👦 👶 🧓 👵 👴 🧑‍🦰 🧑‍🦱 🧑‍🦳 🧑‍🦲 🧙 🧛 🧟 🧞 🧜 🧚 👼 🤰 🤱 👮 💂 🕵 👷 🤴 👸 👳 👲 🧕 🤵 👰 🙇 💁 🙋 🧏 🤦 🤷 💆 💇 🚶 🧍 🧎 🏃 💃 🕺 🕴 👯 🧖 🧗 🤺 🏇 ⛷ 🏂 🏌 🏄 🚣 🏊 ⛹ 🏋 🚴 🚵 🤸 🤼 🤽 🤾 🤹 🧘 🛀 🛌'],
    ['Hearts', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ☮️ ✝️ ☪️ 🕉 ☸️ ✡️ 🔯 🕎 ☯️ ☦️'],
    ['Animals', '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐒 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🐛 🦋 🐌 🐞 🐜 🐢 🐍 🦎 🦂 🦀 🐙 🦑 🐠 🐟 🐬 🐳 🦈 🐊 🐅 🐆 🦓 🦍 🐘 🦛 🐪 🐫 🦒 🦘 🐂 🐄 🐎 🐖 🐏 🐑 🦙 🐐 🦌 🐕 🐩 🐈 🐓 🦃 🦚 🦜 🦢 🕊 🐇 🦝 🦨 🦡 🦦 🦥 🐁 🐀 🦔 🐾 🐉 🐲'],
    ['Food', '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🥬 🥒 🌶 🫑 🌽 🥕 🧄 🧅 🥔 🍠 🥐 🥯 🍞 🥖 🥨 🧀 🥚 🍳 🥞 🧇 🥓 🥩 🍗 🍖 🌭 🍔 🍟 🍕 🥪 🥙 🧆 🌮 🌯 🥗 🥘 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 🍘 🍥 🥠 🥮 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 ☕ 🍵 🧃 🥤 🧋 🍺 🍻 🥂 🍷 🥃 🍸 🍹 🧉 🍾'],
    ['Fun', '⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🪀 🏓 🏸 🏒 🏑 🥍 🏏 🪃 🥅 ⛳ 🪁 🏹 🎣 🤿 🥊 🥋 🎽 🛹 🛼 🛷 ⛸ 🥌 🎿 🏆 🥇 🥈 🥉 🏅 🎖 🏵 🎗 🎫 🎟 🎪 🤹 🎭 🩰 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🎷 🎺 🎸 🪕 🎻 🎲 ♟ 🎯 🎳 🎮 🎰 🧩'],
    ['Places', '🚗 🚕 🚙 🚌 🚎 🏎 🚓 🚑 🚒 🚐 🛻 🚚 🚛 🚜 🛴 🚲 🛵 🏍 🛺 🚨 🚔 🚍 🚘 🚖 🚡 🚠 🚃 🚋 🚞 🚝 🚄 🚅 🚈 🚂 🚆 🚇 🚊 🚉 ✈️ 🛫 🛬 🛩 💺 🛰 🚀 🛸 🚁 🛶 ⛵ 🚤 🛥 🛳 ⛴ 🚢 ⚓ 🚧 🚦 🚥 🗺 🗿 🗽 🗼 🏰 🏯 🏟 🎡 🎢 🎠 ⛲ ⛱ 🏖 🏝 🏜 🌋 ⛰ 🏔 🗻 🏕 ⛺ 🏠 🏡 🏘 🏚 🏗 🏭 🏢 🏬 🏣 🏤 🏥 🏦 🏨 🏪 🏫 🏩 💒 🏛 ⛪ 🕌 🛕 🕍 🕋 ⛩ 🌅 🌄 🌠 🎇 🎆 🌇 🌆 🏙 🌃 🌌 🌉'],
    ['Weather', '☀️ 🌤 ⛅ 🌥 ☁️ 🌦 🌧 ⛈ 🌩 🌨 ❄️ ☃️ ⛄ 🌬 💨 🌪 🌫 🌈 ☂️ ☔ 💧 💦 🌊 🔥 ⭐ 🌟 ✨ ⚡ ☄️ 💥 🌝 🌛 🌜 🌚 🌕 🌖 🌗 🌘 🌑 🌒 🌓 🌔 🌙 🌎 🌍 🌏 🪐 💫 🌞'],
    ['Objects', '⌚ 📱 💻 ⌨️ 🖥 🖨 🖱 🕹 💽 💾 💿 📀 📼 📷 📸 📹 🎥 📽 🎞 📞 ☎️ 📟 📠 📺 📻 🎙 🎚 🎛 🧭 ⏱ ⏲ ⏰ 🕰 ⌛ ⏳ 🔋 🔌 💡 🔦 🕯 🧯 💸 💵 💴 💶 💷 💰 💳 💎 ⚖️ 🧰 🔧 🔨 ⚒ 🛠 ⛏ 🔩 ⚙️ 🧱 ⛓ 🧲 🔫 💣 🧨 🪓 🔪 🗡 ⚔️ 🛡 🔮 📿 🧿 💈 ⚗️ 🔭 🔬 🕳 💊 💉 🩸 🧬 🦠 🧫 🧪 🌡 🧹 🧺 🧻 🚽 🚰 🚿 🛁 🧼 🪒 🧽 🧴 🛎 🔑 🗝 🚪 🪑 🛋 🛏 🧸 🖼 🛍 🛒 🎁 🎈 🎀 🎊 🎉 🏮 ✉️ 📩 📨 📧 💌 📥 📤 📦 🏷 📮 📜 📃 📄 📑 🧾 📊 📈 📉 🗒 🗓 📆 📅 🗑 📇 🗃 🗳 🗄 📋 📁 📂 🗂 🗞 📰 📓 📔 📒 📕 📗 📘 📙 📚 📖 🔖 🧷 🔗 📎 🖇 📐 📏 🧮 📌 📍 ✂️ 🖊 🖋 ✒️ 🖌 🖍 📝 ✏️ 🔍 🔎 🔏 🔐 🔒 🔓'],
    ['Symbols', '✅ ✔️ ❌ ❎ ➕ ➖ ➗ ✖️ 💯 🔞 ⭕ 🚫 ❗ ❓ ❕ ❔ ‼️ ⁉️ 💤 ♨️ 🚸 ⚠️ 🔰 ♻️ ✳️ ❇️ 🔱 🎵 🎶 ➰ ➿ 〽️ ✴️ 🈁 🈂️ 🈷️ 🈶 🈯 🉐 🈹 🈚 🈲 🉑 🈸 🈴 🈳 ㊗️ ㊙️ 🈺 🈵'],
];
function emojiMenu() {
    const el = $('emojimenu');
    if (!el.hidden) { el.hidden = true; return; }
    const cat = (n, list) => list.length ? `<div class="ecat">${n}</div><div class="eg">` +
        list.map(e => `<span class="e" onmousedown="pickEmoji('${e}');event.preventDefault()">${e}</span>`).join('') + '</div>' : '';
    el.innerHTML = cat('Recent', JSON.parse(localStorage.mp_emojix || '[]')) +
        EMOJI_CATS.map(([n, s]) => cat(n, s.split(' '))).join('');
    $('cmdmenu').hidden = true; $('npcmenu').hidden = true;
    el.hidden = false;
    setTimeout(() => document.addEventListener('mousedown', function h(e) {
        if (!el.contains(e.target) && e.target !== $('emojibtn')) { el.hidden = true; document.removeEventListener('mousedown', h); }
    }), 0);
}
function pickEmoji(e) {
    const t = $('in');
    t.focus();
    t.setRangeText(e, t.selectionStart, t.selectionEnd, 'end');
    t.dispatchEvent(new Event('input'));
    localStorage.mp_emojix = JSON.stringify([e, ...JSON.parse(localStorage.mp_emojix || '[]').filter(x => x !== e)].slice(0, 24));
}

// Prompt log — Debug-tab inspector for /api/promptlog (last-25 LLM calls:
// reply/extract/state/sweep). Rows toggle an inline request+response detail;
// expanded ids survive refresh so a live log doesn't collapse under you.
const plogOpen = new Set();
function togglePlog(id) {
    plogOpen.has(id) ? plogOpen.delete(id) : plogOpen.add(id);
    loadPlog();
}
async function loadPlog() {
    if (chatTabCur !== 2) return;
    const { logs } = await get(`promptlog?room=${room}&n=25`).catch(() => ({}));
    if (!Array.isArray(logs) || !logs.length) { $('plog').innerHTML = '<div class="hint">no LLM calls yet</div>'; return; }
    const cardName = id => roomMembers.find(m => m.cards_id_fk === id)?.card_name || (id ? `#${id}` : '—');
    $('plog').innerHTML = logs.map(l => {
        const d = l.created ? new Date(l.created.replace(' ', 'T') + 'Z') : null; // stored UTC
        const hm = d ? (d.toDateString() === new Date().toDateString() ? d.toTimeString().slice(0, 5)
            : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${d.toTimeString().slice(0, 5)}`) : '';
        const msgs = l.request?.messages || [];
        const toks = l.prompt_tokens != null || l.completion_tokens != null
            ? `${l.prompt_tokens ?? '—'}→${l.completion_tokens ?? '—'}t` : '';
        return `<div class="plog" onclick="togglePlog(${l.prompt_logs_id_pk})">` +
            `<div class="ph"><span class="kind">${esc(l.kind)}</span>${l.warn ? ` <span class="pwarn">⚠ ${esc(l.warn)}</span>` : ''} <b>${esc(cardName(l.cards_id_fk))}</b>` +
            `<span class="meta">${hm}${toks ? ' · ' + toks : ''}</span></div>` +
            `<div class="plb"${plogOpen.has(l.prompt_logs_id_pk) ? '' : ' hidden'}>` +
            `<div class="cap">response</div><pre>${esc(l.response || '(empty)')}</pre>` +
            `<div class="cap">request · ${msgs.length} messages${l.request?.model ? ' · ' + esc(l.request.model) : ''}</div>` +
            msgs.map(m => `<div class="role">${esc(m.role)}</div><pre>${esc(m.content)}</pre>`).join('') +
            `</div></div>`;
    }).join('');
}

// Minimal markdown for RP text: *i* **b** ***bi*** _i_ __b__ ~~s~~ `code` #..####
function md(src) {
    const esc = String(src ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return esc
        .replace(/^####\s*(.+)$/gm, '<h5>$1</h5>')
        .replace(/^###\s*(.+)$/gm, '<h4>$1</h4>')
        .replace(/^##\s*(.+)$/gm, '<h3>$1</h3>')
        .replace(/^#\s*(.+)$/gm, '<h2>$1</h2>')
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*\*([^*]+)\*\*\*/g, '<b><i>$1</i></b>')
        .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
        .replace(/\*([^*\n]+)\*/g, '<i>$1</i>')
        .replace(/__([^_]+)__/g, '<b>$1</b>')
        .replace(/_([^_\n]+)_/g, '<i>$1</i>')
        .replace(/~~([^~]+)~~/g, '<s>$1</s>');
}

let newBelow = 0;
function bumpNew() {
    const b = $('newmsgs'); if (!b) return;
    newBelow++;
    b.textContent = `↓ ${newBelow} new`;
    b.classList.add('on');
}
function jumpLatest() {
    newBelow = 0;
    $('newmsgs')?.classList.remove('on');
    $('msgs').scrollTop = 1e9;
}
function addMsg(m, stick) {
    if (document.querySelector(`li[data-mid="${m.id}"]`)) return; // already rendered (say() appends optimistically, SSE echoes it)
    const el = $('msgs');
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    const li = msgEl(m);
    el.append(li);
    if (stick || (stick === undefined && nearBottom)) el.scrollTop = 1e9;
    else bumpNew();
}
function msgEl(m) {
    const li = document.createElement('li');
    li.dataset.mid = m.id;
    li.dataset.txt = m.text;
    li.className = 'mes' + (m.kind === 'ai' ? ' ai' : m.kind === 'sys' ? ' sys' : '');
    li.innerHTML = `<div class="who">${m.cards_id_fk ? `<img class="mav" src="/api/avatar?id=${m.cards_id_fk}" onerror="this.remove()">` : ''}<span class="n"></span></div><div class="body"><span class="t"></span></div>` +
        (m.kind !== 'sys' ? `<button class="editm" title="Edit" onclick="editMsg(${m.id})">✎</button>` : '') +
        (m.kind === 'ai' ? `<span class="sw"><button title="Previous reply" onclick="swipeMsg(${m.id},-1)">‹</button><span class="swi"></span><button title="Next reply" onclick="swipeMsg(${m.id},1)">›</button></span>` : '') +
        `<button class="delm" title="Delete" onclick="delMsg(${m.id},this)">✕</button>` +
        (m.kind === 'ai' ? `<button class="spk" title="Read aloud" onclick="ttsSpeakEl(this)">🔊</button>` : '');
    li.querySelector('.n').textContent = m.name;
    if (m.send_date) {
        const d = new Date(m.send_date.replace(' ', 'T') + 'Z'); // stored UTC
        const hm = d.toTimeString().slice(0, 5);
        const w = document.createElement('span');
        w.className = 'when';
        w.textContent = d.toDateString() === new Date().toDateString() ? hm
            : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${hm}`;
        w.title = d.toLocaleString();
        li.querySelector('.who').append(w);
    }
    fillMsg(li, m);
    return li;
}
// Older history — /api/room ships the newest page only; scroll to the top
// (or the button) to pull the previous page. Scroll position is preserved
// so the same messages stay in view.
let hasMore = false, moreLoading = false;
function updateMoreBtn() {
    let b = $('morebtn');
    if (!hasMore) { b?.remove(); return; }
    if (!b) {
        b = document.createElement('li');
        b.id = 'morebtn';
        b.innerHTML = '<button class="sec">Load earlier messages…</button>';
        b.querySelector('button').onclick = loadOlder;
        $('msgs').prepend(b);
    }
}
async function loadOlder() {
    if (moreLoading || !hasMore) return;
    moreLoading = true;
    const el = $('msgs');
    const oldest = el.querySelector('li[data-mid]')?.dataset.mid;
    const prevH = el.scrollHeight;
    const r = await get(`messages?room=${room}&before=${oldest}`).catch(() => ({}));
    const anchor = el.querySelector('li[data-mid]');
    for (const m of r.messages || [])
        if (!el.querySelector(`li[data-mid="${m.id}"]`)) el.insertBefore(msgEl(m), anchor);
    hasMore = !!r.hasMore;
    moreLoading = false;
    updateMoreBtn();
    el.scrollTop += el.scrollHeight - prevH;
}
// Fill an existing <li> from a message row — shared by addMsg and the
// 'update' SSE event (edits + swipes re-render in place). Also closes an
// open inline editor and refreshes the swipe counter/arrows.
function fillMsg(li, m) {
    li.dataset.raw = m.text;
    li.dataset.txt = m.text; // TTS reads this
    const t = li.querySelector('.t');
    t.innerHTML = md(m.text);
    t.style.display = '';
    li.querySelectorAll('.edta,.edbar').forEach(x => x.remove());
    const n = Math.max(m.swipes ? JSON.parse(m.swipes).length : 0, 1);
    const idx = Math.min(m.swipe_idx || 0, n - 1);
    const swi = li.querySelector('.swi');
    if (swi) swi.textContent = `${idx + 1}/${n}`;
    const btns = li.querySelectorAll('.sw button');
    if (btns.length) { btns[0].disabled = idx === 0; btns[1].disabled = false; }
}
function updMsg(m) {
    const li = document.querySelector(`li[data-mid="${m.id}"]`);
    if (li) fillMsg(li, m);
}
function editMsg(id) {
    const li = document.querySelector(`li[data-mid="${id}"]`); if (!li) return;
    const t = li.querySelector('.t'); if (!t || li.querySelector('.edta')) return;
    const ta = document.createElement('textarea');
    ta.className = 'edta';
    ta.value = li.dataset.raw || '';
    ta.rows = Math.min(15, Math.max(3, ta.value.split('\n').length + 1));
    const bar = document.createElement('div');
    bar.className = 'edbar';
    bar.innerHTML = `<button onclick="saveMsg(${id})">Save</button><button class="sec" onclick="cancelEdit(${id})">Cancel</button>`;
    t.style.display = 'none';
    t.after(ta, bar);
    ta.focus();
}
function cancelEdit(id) {
    const li = document.querySelector(`li[data-mid="${id}"]`); if (!li) return;
    li.querySelectorAll('.edta,.edbar').forEach(x => x.remove());
    li.querySelector('.t').style.display = '';
}
async function saveMsg(id) {
    const ta = document.querySelector(`li[data-mid="${id}"] .edta`); if (!ta) return;
    const r = await api('messages/update', { id, text: ta.value });
    if (r.error) return alert(r.error);
    updMsg(r); // SSE 'update' refreshes the other clients
}
async function swipeMsg(id, dir) {
    const li = document.querySelector(`li[data-mid="${id}"]`);
    const btns = li?.querySelectorAll('.sw button');
    btns?.forEach(b => b.disabled = true);
    try {
        const r = await api('messages/swipe', { id, dir });
        if (r.error) { alert(r.error); btns?.forEach(b => b.disabled = false); return; }
        updMsg(r); // regenerations also show "<name> is typing…" via SSE
    } catch {
        btns?.forEach(b => b.disabled = false);
    }
}

async function loadRoom() {
    typing.clear();
    renderTyping();
    // One parallel burst: the room view (paged history), the rooms list
    // (self-heal + chrome + sidebar — saves the triple refetch), and the
    // member pickers' data.
    const [r, roomsRes, { users }, { cards }] = await Promise.all([
        get(`room?id=${room}`), get('rooms'), get('users'), get('cards'),
    ]);
    const rr = roomsRes.rooms;
    // Self-heal a stale room id (e.g. room 1 when only room 2 exists).
    if (r.error) {
        if (Array.isArray(rr) && rr.length) { room = rr[0].id; localStorage.mp_room = room; return loadRoom(); }
        return;
    }
    newBelow = 0; $('newmsgs')?.classList.remove('on');
    $('msgs').innerHTML = '';
    (r.messages || []).forEach(addMsg);
    hasMore = !!r.hasMore; updateMoreBtn();
    mpMarkSeen(room, r.messages?.at(-1)?.id);
    $('members').innerHTML = (r.members || [])
        .map(m => `<div class="member">` +
            `<img class="mav" src="/api/avatar?id=${m.cards_id_fk || m.persona_id || 0}" onerror="this.style.display='none'">` +
            (m.kind === 'ai' && m.cards_id_fk
                ? `<span class="mname">${m.card_name}</span>` +
                  `<input type="range" class="talk" data-mine="${m.mine ? 1 : 0}" min="0" max="100" value="${m.talkativeness ?? 50}" title="talkativeness" oninput="this.nextElementSibling.textContent=this.value+'%'" onchange="setTalk(${m.cards_id_fk},this.value)">` +
                  `<span class="tv">${m.talkativeness ?? 50}%</span>` +
                  `<button class="frem" title="Remove" onclick="remMember(${m.cards_id_fk},null,this)">✕</button>`
                : `<span>${m.card_name || m.persona_name || m.handle || '?'} <small>${m.kind}</small></span>` +
                  `<button class="frem" title="Remove" onclick="remMember(null,${m.users_id_fk},this)">✕</button>`) +
            `</div>`)
        .join('') + `<div class="member" style="margin-top:6px"><select id="addpick" style="flex:1;font-size:.85em"></select>` +
            `<button class="fgen" title="Add" onclick="addMember()">+</button></div>`;
    renderLastMem(r.lastMem);
    roomMembers = r.members || [];
    $('npcmenu').hidden = true;
    memberCur = new Set((r.members || []).flatMap(m => [m.cards_id_fk ? 'c' + m.cards_id_fk : null, m.users_id_fk ? 'u' + m.users_id_fk : null]).filter(Boolean));
    allUsers = users || []; allCards = cards || [];
    fillAddPick();
    if (es) es.close();
    es = new EventSource(`/api/stream?room=${room}&token=${token}`);
    es.onmessage = e => {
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
        if (d.type === 'delete') document.querySelector(`li[data-mid="${d.id}"]`)?.remove();
        if (d.type === 'mem') {
            if (d.notify !== false) mpFlashSaved(d.phase === 'done' ? (d.count ? `${d.count} new memories` : 'Memories updated') : 'Extracting memories…');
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
    if (rmeta) { $('trigsel').value = rmeta.ai_trigger || 'manual'; $('ctxmax').value = rmeta.max_context || 0; renderMProf(rmeta); }
    $('chat').style.setProperty('--bg', rmeta?.bg ? `url(/api/roombg?id=${room})` : 'none');
}

async function renderRooms(rooms) {
    if (!rooms) ({ rooms } = await get('rooms'));
    $('rooms').innerHTML = (rooms || [])
        .map(r => `<div class="room${r.id === room ? ' on' : ''}" data-rid="${r.id}" onclick="pick(${r.id})"><span style="font-size:.85em">${(r.members||0)>2?'👥':'👤'}</span><span class="n">${r.name}</span>` +
            `${(r.members||0)>2?`<span style="font-size:.72em;color:var(--dim)">${r.members}</span>`:''}` +
            `<span class="un"></span>` +
            (r.is_owner ? `<span class="rbtns"><a href="#" title="Rename" onclick="event.stopPropagation();renameRoom(${r.id});return false">✎</a>` +
            `<a href="#" title="Delete" onclick="event.stopPropagation();delRoom(${r.id});return false" style="color:var(--err)">✕</a></span>` : '') + `</div>`)
        .join('');
    mpPaintUnread();
}
function applyOwnerUI() {
    for (const id of ['trigsel', 'worldsel', 'mprofsel', 'ctxmax', 'bgfile']) {
        const el = $(id); if (el) el.disabled = !roomIsOwner;
    }
    document.querySelectorAll('#members .talk').forEach(el => el.disabled = !(roomIsOwner || el.dataset.mine === '1'));
    fillAddPick();
}
function fillAddPick() {
    const sel = $('addpick'); if (!sel) return;
    // Non-owners may only seat their own characters; seating other users is owner-only.
    const users = roomIsOwner ? allUsers : [];
    const cards = roomIsOwner ? allCards : allCards.filter(c => c.owner === me);
    sel.innerHTML =
        users.filter(x => !memberCur.has('u' + x.id)).map(x => `<option value="u${x.id}">${x.handle}</option>`).join('') +
        cards.filter(x => !memberCur.has('c' + x.id)).map(x => `<option value="c${x.id}">${x.name} (ai)</option>`).join('') || '<option>— everyone\'s in —</option>';
}
function pick(id) { room = id; localStorage.mp_room = id; loadRoom(); }
// Coming back to the tab counts as having seen the room's tail — without
// this, messages that streamed in while hidden stay unread forever.
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) mpMarkSeen(room, Number(document.querySelector('#msgs li:last-child')?.dataset.mid));
});
async function renameRoom(id) {
    const n = prompt('Rename chat:', '');
    if (!n) return;
    await api('rooms/update', { id, name: n });
    loadRoom();
}
async function delRoom(id) {
    if (!confirm('Delete this chat and all its messages?')) return;
    await api('rooms/delete', { id });
    if (room === id) { room = 1; localStorage.mp_room = 1; }
    loadRoom();
}

async function renderWorld() {
    const { books, rooms } = await get('world/books');
    const r = rooms.find(x => x.id === room);
    $('worldsel').innerHTML = '<option value="0">— no world —</option>' +
        (books || []).map(b => `<option value="${b.id}"${r?.world_books_id_fk === b.id ? ' selected' : ''}>${b.name}</option>`).join('');
}
async function setWorld(bookId) {
    await api('world/link', { room, book: Number(bookId) || null });
}
async function addMember() {
    const v = $('addpick').value;
    if (!v) return;
    const [kind, id] = [v[0], Number(v.slice(1))];
    const r = await api('members', kind === 'c' ? { room, cardId: id } : { room, userId: id });
    if (r.error) alert(r.error);
    loadRoom();
}
async function remMember(cardId, userId, btn) {
    btn.disabled = true;
    await api('members/remove', { room, cardId, userId });
    loadRoom();
}
async function setTrig(mode) {
    await api('room/trigger', { room, mode });
}
async function setCtx(v) {
    await api('room/settings', { room, maxContext: Math.max(0, Number(v) || 0) });
}
async function renderMProf(r) {
    const sel = $('mprofsel'); if (!sel) return;
    // Owners pick from their own profiles; members only see the followed name.
    if (roomIsOwner) {
        const { profiles } = await get('memprofiles');
        sel.innerHTML = '<option value="0">Disabled</option>' +
            (profiles || []).map(p => `<option value="${p.mem_profiles_id_pk}">${esc(p.name)}</option>`).join('');
        sel.value = String(r?.mem_profiles_id_fk || 0);
    } else {
        sel.innerHTML = `<option>${esc(r?.mem_profile_name || 'Disabled')}</option>`;
    }
}
async function setMProf(v) {
    await api('room/memsettings', { room, memProfile: Number(v) || 0 });
}
async function uploadBg(inp) {
    const f = inp.files?.[0]; if (!f) return;
    const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(f); });
    await api('room/background', { room, png_b64: b64 });
    loadRoom();
}
async function clearBg() { await api('room/background/remove', { room }); loadRoom(); }
async function setTalk(cardId, value) {
    await api('members/talkativeness', { room, cardId, value });
}

async function newRoom() {
    const name = $('newroom').value.trim();
    if (!name) return;
    $('newroom').value = '';
    const r = await api('rooms', { name });
    if (r.id) pick(r.id);
}

let persona = null;
let meId = 0;
// Typing indicator: names currently composing, keyed so AI entries (server-
// cleared) and human pings (auto-expire) coexist. AI entries get a long
// safety timeout in case the server dies mid-generation.
const typing = new Map();
function renderTyping() {
    const names = [...typing.keys()];
    $('typing').textContent = !names.length ? ''
        : names.length === 1 ? `${names[0]} is typing…`
        : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are typing…`;
}
function noteTyping(d) {
    if (d.user && d.user === meId) return; // own ping echoes back
    if (!d.name || d.off) typing.delete(d.name);
    else {
        clearTimeout(typing.get(d.name)?.timer);
        typing.set(d.name, { timer: setTimeout(() => { typing.delete(d.name); renderTyping(); }, d.ai ? 90000 : 4000) });
    }
    renderTyping();
}
let lastTypePing = 0;
// Slash-command palette: typing "/…" opens completions above the composer.
// Server resolves these in /api/say — /roll for contested outcomes, /ruling
// for owner adjudication (hidden from non-owners; server 403s anyway).
const COMMANDS = [
    { cmd: '/roll', usage: '/roll NdS±K [vs TARGET]', hint: 'resolve a contested outcome — the server rolls' },
    { cmd: '/ruling', usage: '/ruling <decision>', hint: 'post an authoritative ruling', owner: true },
];
let cmdMatches = [], cmdSel = 0;
const cmdOpen = () => !$('cmdmenu').hidden;
function cmdFilter() {
    const m = $('in').value.match(/^\/(\w*)$/);
    cmdMatches = m ? COMMANDS.filter(c => c.cmd.startsWith('/' + m[1]) && (!c.owner || roomIsOwner)) : [];
    if (!cmdMatches.length) { $('cmdmenu').hidden = true; return; }
    cmdSel = Math.min(cmdSel, cmdMatches.length - 1);
    $('cmdmenu').innerHTML = cmdMatches.map((c, i) =>
        `<div class="cmd${i === cmdSel ? ' sel' : ''}" onmousedown="pickCmd(${i});event.preventDefault()"><code>${esc(c.usage)}</code><small>${esc(c.hint)}</small></div>`).join('');
    $('cmdmenu').hidden = false;
}
function pickCmd(i) {
    $('in').value = cmdMatches[i].cmd + ' ';
    $('cmdmenu').hidden = true;
    $('in').focus();
}
function cmdNav(d) { cmdSel = (cmdSel + d + cmdMatches.length) % cmdMatches.length; cmdFilter(); }

// Enter-sends is a per-device pref (mp_entersend): default off on touch
// devices where Enter is for newlines, on for pointer devices.
const enterSend = () => $('entersend')?.checked ?? true;
function inKey(e) {
    if (cmdOpen()) {
        if (e.key === 'ArrowDown') { e.preventDefault(); cmdNav(1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); cmdNav(-1); return; }
        if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); pickCmd(cmdSel); return; }
        if (e.key === 'Escape') { e.preventDefault(); $('cmdmenu').hidden = true; return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && enterSend()) { e.preventDefault(); say(); }
}
async function say() {
    const text = $('in').value.trim();
    if (!text) return;
    $('cmdmenu').hidden = true;
    $('in').value = '';
    $('in').style.height = 'auto';
    const m = await api('say', { room, cardId: persona?.id || null, text });
    if (m?.id) { addMsg(m, true); mpMarkSeen(room, m.id); } // own message always snaps — SSE may be a dead socket
    else if (m?.error) alert(m.error);
}
// NPC ▸ opens a picker of the room's AI members — explicit is friendlier
// than server-picks-the-first, and much easier to hit on a phone.
function npcMenu() {
    const el = $('npcmenu');
    if (!el.hidden) { el.hidden = true; return; }
    $('emojimenu').hidden = true;
    const ais = roomMembers.filter(m => m.kind === 'ai' && m.cards_id_fk);
    el.innerHTML = ais.length
        ? ais.map(m => `<div class="opt" onmousedown="pickNpc(${m.cards_id_fk});event.preventDefault()"><img src="/api/avatar?id=${m.cards_id_fk}" onerror="this.style.display='none'"><span>${m.card_name}</span></div>`).join('')
        : '<div class="note">no AI members in this room</div>';
    el.hidden = false;
    setTimeout(() => document.addEventListener('mousedown', function h(e) {
        if (!el.contains(e.target)) { el.hidden = true; document.removeEventListener('mousedown', h); }
    }), 0);
}
async function pickNpc(cardId) {
    $('npcmenu').hidden = true;
    await genCard(cardId);
}
async function genCard(cardId, btn) {
    if (btn) btn.disabled = true;
    try {
        const r = await api('generate', { room, card: cardId });
        if (r.error) alert(r.error);
    } finally {
        if (btn) btn.disabled = false;
    }
    renderToks();
}

async function delMsg(id, btn) {
    if (!confirm('Delete this message?')) return;
    btn.disabled = true;
    await api('messages/delete', { id });
}
function renderLastMem(m) {
    $('lastmem').innerHTML = m ? `<div style="font-size:.8em;color:var(--muted);line-height:1.4">${m.text}</div>` : '<div style="font-size:.8em;color:var(--neutral)">none yet</div>';
}
let lastStats = null;
function showModal(title, text) {
    let v = document.getElementById('partview');
    if (!v) {
        v = document.createElement('div');
        v.id = 'partview'; v.className = 'mp-veil';
        v.onclick = e => { if (e.target === v) v.remove(); };
        document.body.appendChild(v);
    }
    const esc = String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    v.innerHTML = `<div class="mp-card">
        <h3 style="margin:0 0 10px">${title}</h3>
        <pre style="white-space:pre-wrap;overflow-wrap:anywhere;font-size:.85em;color:var(--pre);margin:0 0 14px">${esc || '(empty)'}</pre>
        <button onclick="document.getElementById('partview').remove()">Close</button></div>`;
}
function showRequest() { showModal('Request JSON', JSON.stringify(lastStats?.request, null, 2)); }
function showPart(k) {
    const t = (lastStats?.texts || {})[k];
    if (k.startsWith('(')) return showModal(k, t); // never sent — show raw text
    const json = k === 'Chat History' && lastStats?.request
        // Exactly the message objects sent — excludes the system prompt
        // and the trailing "Name:" nudge.
        ? lastStats.request.messages.filter(m => m.role !== 'system').slice(0, -1)
        : { role: 'system', content: t };
    showModal(k, JSON.stringify(json, null, 2));
}
async function renderToks() {
    const { stats } = await get('genstats?room=' + room);
    lastStats = stats;
    if (!stats) { $('toks').innerHTML = '<small>generate to see</small>'; return; }
    const total = stats.prompt_tokens ?? stats.est;
    // The API only reports the prompt total — scale the per-section
    // estimates so they sum to it (≈ attribution, not exact counts).
    const entries = Object.entries(stats.parts).filter(([, v]) => v);
    const estSum = entries.filter(([k]) => !k.startsWith('(')).reduce((a, [, v]) => a + v, 0);
    const scale = stats.prompt_tokens && estSum ? stats.prompt_tokens / estSum : 1;
    $('toks').innerHTML =
        `<small style="color:var(--dim)">${stats.card} · <a href="#" onclick="showRequest();return false" style="color:var(--muted)" title="View full request JSON">${stats.prompt_tokens ? 'actual' : 'estimated'}</a></small>` +
        `<div style="display:flex;justify-content:space-between;font-weight:600;font-size:.85em"><span>Prompt tokens</span><span>${total}</span></div>` +
        (stats.completion_tokens ? `<div style="display:flex;justify-content:space-between;font-size:.8em;color:var(--dim)"><span>Reply tokens</span><span>${stats.completion_tokens}</span></div>` : '') +
        (scale !== 1 ? `<small style="color:var(--faint)">sections ≈ scaled to actual total</small>` : '') +
        entries.map(([k, v]) => {
            const shown = k.startsWith('(') ? v : Math.round(v * scale);
            const hasText = k in (lastStats?.texts || {});
            const lbl = hasText
                ? `<a href="#" onclick="showPart('${k}');return false" style="color:var(--muted)" title="View JSON sent for this section">${k}</a>`
                : `<span>${k}</span>`;
            return `<div style="display:flex;justify-content:space-between;font-size:.8em;color:var(--muted)" title="est ${v}"><span>${lbl}</span><span>${shown}</span></div>`;
        }).join('');
}

async function start() {
    $('entersend').checked = localStorage.mp_entersend === undefined
        ? !matchMedia('(pointer:coarse)').matches
        : localStorage.mp_entersend === '1';
    for (const k of Object.keys(TOOL_BTNS)) { const c = $('tool_' + k); if (c) c.checked = toolOn(k); }
    $('msgs').addEventListener('scroll', () => {
        const el = $('msgs');
        if (el.scrollTop < 40) loadOlder();
        if (newBelow && el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
            newBelow = 0;
            $('newmsgs')?.classList.remove('on');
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
    if (rooms && rooms.length && !rooms.some(r => r.id === room)) {
        room = rooms[0].id;
        localStorage.mp_room = room;
    }
    await loadRoom();
}

start();
