// Composer — everything below the message list: the typing indicator,
// slash-command palette, Enter/Shift-Enter handling, say(), and the NPC ▸
// picker + generate call. Shared state (room, persona, meId, roomIsOwner,
// roomMembers, api) is declared in app.js.
// Typing indicator: names currently composing, keyed so AI entries (server-
// cleared) and human pings (auto-expire) coexist. AI entries get a long
// safety timeout in case the server dies mid-generation.
const typing = new Map();
const agentTyping = n => roomMembers.some(m => m.acp && m.card_name === n);
function renderTyping() {
    const names = [...typing.keys()];
    const el = $('typing');
    el.textContent = !names.length ? ''
        : names.length === 1 ? `${names[0]} is typing…`
        : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are typing…`;
    if (names.some(agentTyping)) {
        const b = document.createElement('button');
        b.className = 'stopbtn';
        b.textContent = 'Stop';
        b.title = 'Cancel the agent’s current turn (/stop)';
        b.onclick = () => api('say', { room, text: '/stop' });
        el.append(' ', b);
    }
}
function noteTyping(d) {
    if (d.user && d.user === meId) return; // own ping echoes back
    if (d.off && d.ai) clearRegenMark(d.name); // a marked row's regen ended (landed or failed)
    if (!d.name || d.off) typing.delete(d.name);
    else {
        clearTimeout(typing.get(d.name)?.timer);
        // An agent's turn runs minutes — no expiry: the SSE drop on a dead
        // server already clears via loadRoom, and a hung turn's stop button
        // is the escape.
        const ttl = !d.ai ? 4000 : agentTyping(d.name) ? 0 : 90000;
        typing.set(d.name, { timer: ttl ? setTimeout(() => { typing.delete(d.name); renderTyping(); }, ttl) : 0 });
    }
    renderTyping();
}
let lastTypePing = 0;
// Slash-command palette: typing "/…" opens completions above the composer.
// Server resolves these in /api/say — /roll for contested outcomes, /ruling
// for owner adjudication (hidden from non-owners; server 403s anyway),
// /sys for owner/admin narration lines, /tool to run a bound function yourself.
const COMMANDS = [
    { cmd: '/roll', usage: '/roll NdS±K [vs TARGET]', hint: 'resolve a contested outcome — the server rolls', fill: '/roll ' },
    { cmd: '/ruling', usage: '/ruling <decision>', hint: 'post an authoritative ruling', owner: true, fill: '/ruling ' },
    { cmd: '/sys', usage: '/sys <text>', hint: 'post a system line — narration the room’s AIs will read', owner: true, fill: '/sys ' },
    { cmd: '/tool', usage: '/tool <name> [<card>] <args|JSON>', hint: 'run a bound function — optionally as one of your AIs', fill: '/tool ' },
    { cmd: '/continue', usage: '/continue [<card>]', hint: 'nudge an AI to carry on — retry a dead reply or keep a cut one going', fill: '/continue' },
    { cmd: '/allow', usage: '/allow', hint: 'approve what the room agent is asking to do', fill: '/allow' },
    { cmd: '/deny', usage: '/deny', hint: 'refuse the room agent’s pending request', fill: '/deny' },
    { cmd: '/stop', usage: '/stop', hint: 'cancel the room agent’s current turn', fill: '/stop' },
];
let cmdMatches = [], cmdSel = 0;
const cmdOpen = () => !$('cmdmenu').hidden;
// /tool <name> [<card>] <args> — the palette completes the tool name,
// then optionally one of your own member cards (runs under its pinned
// connection); args stay free text. Bound-tool data is fetched lazily once.
let toolIdx = null, profsIdx = null;
async function toolData() {
    if (toolIdx) return;
    const [t, p] = await Promise.all([get('tools'), get('profiles')]);
    toolIdx = [...(t?.tools || []), ...(t?.customTools || [])].map(x => ({ name: x.name, conns: x.conns || [], parameters: x.parameters }));
    profsIdx = p?.profiles || [];
}
async function toolFilter(rest) {
    await toolData();
    if (!$('in').value.startsWith('/tool ')) return; // typed on while fetching
    const own = roomMembers.map(m => allCards.find(c => c.id === m.cards_id_fk)).filter(c => c && c.owner === me);
    const tm = rest.match(/^(\S+)\s+([\s\S]*)$/);
    if (!tm) {
        // Stage 1 — typing the tool name: offer tools bound to the active
        // connection or to any of your member cards' pinned connections.
        const part = rest.toLowerCase();
        const ownPids = new Set(own.map(c => c.api_profiles_id_fk).filter(Boolean));
        const active = profsIdx.find(p => p.active)?.id;
        cmdMatches = toolIdx
            .filter(t => t.name.toLowerCase().startsWith(part)
                && (t.conns.includes(active) || t.conns.some(id => ownPids.has(id))))
            .map(t => ({ usage: `/tool ${t.name} [<card>] <args>`, hint: 'run a bound function', fill: `/tool ${t.name} ` }));
        if (!cmdMatches.length && !part)
            cmdMatches = [{ usage: '/tool <name> [<card>] <args>', hint: 'no tools bound — set them on the Tools page', note: true }];
    } else {
        // Stage 2 — after the tool name: card-name completions while the
        // text still prefixes a member card, plus the tool's parameter
        // cheat-sheet as note rows (name* = required, enum values listed)
        // — args are free text so the rows guide rather than complete.
        const after = tm[2], tool = toolIdx.find(t => t.name === tm[1]);
        const cardDone = own.find(c => after.toLowerCase().startsWith(c.name.toLowerCase() + ' '));
        const part = after.match(/^\S*/)[0].toLowerCase();
        const cardOpts = cardDone ? []
            : own.filter(c => c.name.toLowerCase().startsWith(part))
                .map(c => ({ usage: `/tool ${tm[1]} ${c.name} <args>`, hint: `run as ${c.name}`, fill: `/tool ${tm[1]} ${c.name} ` }));
        const props = tool?.parameters?.properties || {}, req = tool?.parameters?.required || [];
        // Required params lead — the same order the server fills bare
        // words into — so the mandatory arg is always presented first.
        const order = [...req, ...Object.keys(props).filter(p => !req.includes(p))];
        const ordered = order.map(p => [p, props[p]]).filter(([, v]) => v);
        // The arg token being typed — the word after the card name (or
        // after the tool when nothing prefixes a member card). `x=y`
        // narrows to param x's values; `…=` alone lists them all.
        const argPart = cardDone ? after.slice(cardDone.name.length) : (cardOpts.length ? '' : after);
        const tok = argPart.trim().split(/\s+/).pop().toLowerCase();
        const base = `/tool ${tm[1]} ${after.slice(0, after.length - tok.length)}`;
        const eq = tok.indexOf('='), pn = eq >= 0 ? tok.slice(0, eq) : null, vt = eq >= 0 ? tok.slice(eq + 1) : tok;
        const fills = [];
        if (tok) ordered.forEach(([n, v]) => {
            if (pn && n !== pn) return;
            (v.enum || []).filter(e => e.startsWith(vt)).forEach(e =>
                fills.push({ usage: `${n} = ${e}`, hint: v.description || '', fill: `${base}${n}=${e} ` }));
            if (!pn && n.startsWith(tok) && n !== tok)
                fills.push({ usage: `${n} = <${v.enum ? v.enum.join('|') : v.type || 'value'}>`, hint: 'named arg', fill: `${base}${n}=` });
        });
        const notes = ordered
            .filter(([n, v]) => req.includes(n) || !tok || n.startsWith(tok) || n === pn || (v.enum || []).some(e => e.startsWith(vt)))
            .map(([n, v]) => ({
                usage: `${n}${req.includes(n) ? '*' : ''} — ${v.enum ? 'one of ' + v.enum.join('|') : (v.type || '')}`,
                hint: v.description || '', note: true,
            }));
        if (notes.length && !tok)
            notes.unshift({ usage: 'args — words fill params in order', hint: 'or name=value, or {…} JSON', note: true });
        cmdMatches = [...cardOpts, ...fills, ...notes];
    }
    renderCmd();
}
function renderCmd() {
    if (!cmdMatches.length) { $('cmdmenu').hidden = true; return; }
    cmdSel = Math.min(cmdSel, cmdMatches.length - 1);
    if (cmdMatches[cmdSel]?.note) cmdSel = Math.max(cmdMatches.findIndex(c => !c.note), 0);
    $('cmdmenu').innerHTML = cmdMatches.map((c, i) => c.note
        ? `<div class="opt note frow g12"><code>${esc(c.usage)}</code><small>${esc(c.hint)}</small></div>`
        : `<div class="opt frow g12${i === cmdSel ? ' sel' : ''}" onmousedown="pickCmd(${i});event.preventDefault()"><code>${esc(c.usage)}</code><small>${esc(c.hint)}</small></div>`).join('');
    $('cmdmenu').hidden = false;
}
function cmdFilter() {
    const v = $('in').value;
    if (v.startsWith('/tool ')) { toolFilter(v.slice(6)); return; }
    const m = v.match(/^\/(\w*)$/);
    cmdMatches = m ? COMMANDS.filter(c => c.cmd.startsWith('/' + m[1]) && (!c.owner || roomIsOwner)) : [];
    renderCmd();
}
function pickCmd(i) {
    if (cmdMatches[i].note) return;
    $('in').value = cmdMatches[i].fill;
    $('cmdmenu').hidden = true;
    $('in').focus();
    cmdFilter(); // re-open the next stage — card pick → its bound tools
}
function cmdNav(d) {
    do { cmdSel = (cmdSel + d + cmdMatches.length) % cmdMatches.length; } while (cmdMatches[cmdSel]?.note);
    renderCmd();
}

// Tool picker — the /tool palette's dialog form: pick a bound tool,
// optionally an own member card to run it as, fill schema-driven args,
// Run builds the equivalent /tool line and sends it through say() — the
// server keeps the single parse path. Runnable = bound to the active
// profile or to an own member card's pinned connection — the same set
// the palette's stage 1 offers; As then shows only the targets the
// picked tool is bound to.
const tpCards = () => roomMembers
    .map(m => allCards.find(c => c.id === m.cards_id_fk))
    .filter(c => c && c.owner === me);
async function toolPick() {
    toolIdx = null; // refetch — bindings may have changed since the palette last read them
    await toolData();
    let v = $('toolpop');
    if (!v) {
        v = document.createElement('div');
        v.id = 'toolpop'; v.className = 'veil top';
        v.addEventListener('click', e => { if (e.target === v) v.remove(); });
        document.body.appendChild(v);
    }
    v.innerHTML = `<div class="vcard">
        <h3 class="nomargin mb10">Run a tool</h3>
        <label class="lbl" for="tp_tool">Tool</label>
        <select id="tp_tool" class="wfull" onchange="tpAs()"></select>
        <label class="lbl mt8" for="tp_as">As — whose connection it runs under</label>
        <select id="tp_as" class="wfull"></select>
        <div id="tp_args" class="mt6"></div>
        <div id="tp_err" class="fs80 txd mt6"></div>
        <div class="frow mt10"><button id="tp_run" onclick="tpRun()">Run</button><button class="sec" onclick="$('toolpop').remove()">Cancel</button></div>
    </div>`;
    const activeId = profsIdx?.find(p => p.active)?.id;
    const ownConns = new Set(tpCards().map(c => c.api_profiles_id_fk).filter(Boolean));
    const list = toolIdx.filter(t => t.conns.includes(activeId) || t.conns.some(id => ownConns.has(id)));
    $('tp_tool').innerHTML = list.map(t => `<option>${esc(t.name)}</option>`).join('');
    $('tp_run').disabled = !list.length;
    if (!list.length) {
        $('tp_args').innerHTML = '<div class="hint mt6">no tools bound — set them on the Tools page</div>';
        return;
    }
    tpAs();
}
// The picked tool → valid run targets: "me" when bound to the active
// profile, each own member card whose pinned connection it's bound to.
function tpAs() {
    const tool = toolIdx.find(t => t.name === $('tp_tool').value);
    if (!tool) return;
    const activeId = profsIdx?.find(p => p.active)?.id;
    const opts = [
        ...(tool.conns.includes(activeId) ? [['', 'me — active connection']] : []),
        ...tpCards().filter(c => c.api_profiles_id_fk && tool.conns.includes(c.api_profiles_id_fk))
            .map(c => [c.id, c.name]),
    ];
    const prev = $('tp_as').value;
    $('tp_as').innerHTML = opts.map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join('');
    if (opts.some(([v]) => String(v) === prev)) $('tp_as').value = prev;
    $('tp_err').textContent = '';
    tpArgs();
}
// Schema → field rows: enum/boolean → select (empty first option when
// optional), number/integer → number input, else text. Required gets *.
function tpArgs() {
    const tool = toolIdx.find(t => t.name === $('tp_tool').value);
    const props = tool?.parameters?.properties || {}, req = tool?.parameters?.required || [];
    const order = [...req, ...Object.keys(props).filter(p => !req.includes(p))];
    const rows = order.map(n => {
        const v = props[n], gap = req.includes(n) ? '' : '<option value=""></option>';
        const field = (v.enum || v.type === 'boolean')
            ? `<select id="tp_a_${n}" class="wfull">${gap}${(v.enum || ['true', 'false']).map(e => `<option>${esc(e)}</option>`).join('')}</select>`
            : `<input id="tp_a_${n}" class="wfull" type="${v.type === 'number' || v.type === 'integer' ? 'number' : 'text'}">`;
        return `<label class="lbl mt6" for="tp_a_${n}">${esc(n)}${req.includes(n) ? '*' : ''}${v.description ? ` <span class="txf">${esc(v.description)}</span>` : ''}</label>${field}`;
    }).join('');
    $('tp_args').innerHTML = rows || '<div class="hint mt6">no arguments</div>';
}
// Gather the fields → JSON args → the /tool line → say(). Values coerce by
// declared type; empty optional fields are omitted, missing required (or a
// non-numeric number) reports inline.
function tpRun() {
    const tool = toolIdx.find(t => t.name === $('tp_tool').value);
    if (!tool) return;
    const props = tool.parameters?.properties || {}, req = tool.parameters?.required || [];
    const args = {}, missing = [], bad = [];
    for (const [n, v] of Object.entries(props)) {
        const val = $('tp_a_' + n)?.value;
        if (val === undefined || val === '') { if (req.includes(n)) missing.push(n); continue; }
        if (v.type === 'number' || v.type === 'integer') {
            const num = Number(val);
            if (!Number.isFinite(num)) { bad.push(n); continue; }
            args[n] = v.type === 'integer' ? Math.trunc(num) : num;
        } else args[n] = v.type === 'boolean' ? val === 'true' : val;
    }
    if (missing.length || bad.length) {
        $('tp_err').textContent = [missing.length && `required: ${missing.join(', ')}`,
            bad.length && `needs a number: ${bad.join(', ')}`].filter(Boolean).join(' · ');
        return;
    }
    // A card name only parses as "as Card" when followed by args — `/tool
    // get_time Kira` alone reads 'Kira' as the first parameter. Always send
    // the JSON object when a card is picked.
    const card = allCards.find(c => c.id === Number($('tp_as').value));
    $('in').value = `/tool ${tool.name}${card ? ' ' + card.name : ''}${card || Object.keys(args).length ? ' ' + JSON.stringify(args) : ''}`;
    $('toolpop').remove();
    say();
}

// Enter-sends is a per-device pref (mp_entersend): default off on touch
// devices where Enter is for newlines, on for pointer devices.
const enterSend = () => $('entersend')?.checked ?? true;
// Command-line recall: ArrowUp in the composer walks back through the
// user's own sent messages terminal-style; ArrowDown walks forward and
// exits back to the draft. Only engages on an empty box (or mid-recall)
// so Up still moves the caret while composing.
let hist = null; // { idx, draft } while recalling
function histRecall(dir) {
    if (!hist && (dir > 0 || $('in').value)) return false;
    const own = [...$('msgs').querySelectorAll('li.mes:not(.ai):not(.sys)')]
        .filter(li => li.querySelector('.n')?.textContent === persona?.name)
        .map(li => li.dataset.raw || '');
    if (!own.length) return false;
    if (!hist) hist = { draft: $('in').value, idx: own.length };
    hist.idx = Math.min(Math.max(hist.idx + dir, 0), own.length);
    if (hist.idx === own.length) { $('in').value = hist.draft; hist = null; }
    else $('in').value = own[hist.idx];
    return true;
}
function inKey(e) {
    if (cmdOpen()) {
        if (e.key === 'ArrowDown') { e.preventDefault(); cmdNav(1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); cmdNav(-1); return; }
        if (e.key === 'Tab' || e.key === 'Enter') {
            e.preventDefault();
            const m = cmdMatches[cmdSel];
            if (m && !m.note) { pickCmd(cmdSel); return; } // pickable row — complete it
            if (e.key === 'Enter' && !e.shiftKey && enterSend()) { $('cmdmenu').hidden = true; say(); } // only notes left — Enter sends
            return;
        }
        if (e.key === 'Escape') { e.preventDefault(); $('cmdmenu').hidden = true; return; }
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && histRecall(e.key === 'ArrowUp' ? -1 : 1)) { e.preventDefault(); return; }
    if (e.key === 'Enter' && !e.shiftKey && enterSend()) { e.preventDefault(); say(); }
}
async function say() {
    const text = $('in').value.trim();
    const image = imgPending;
    if (!text && !image) return;
    $('cmdmenu').hidden = true;
    $('in').value = '';
    $('in').style.height = 'auto';
    hist = null; // sent — next ArrowUp starts recall fresh
    imgClear();
    const m = await api('say', { room, cardId: persona?.id || null, text, image });
    if (m?.id) { addMsg(m, true); mpMarkSeen(room, m.id); } // own message always snaps — SSE may be a dead socket
    else if (m?.error) mpAlert(m.error);
}
// Image attach — staged locally, uploaded on pick, sent with the say.
// The server's imgsettings drive the picker: uploads off — or no bound
// caption worker (hasWorker) — hides the button,
// the allowed types set the accept list, the cap sets the size error.
let imgPending = null, imgCfg = null;
// Deferred — this script parses before app.js's `const get` initializes,
// so an eager call dies at load (taking the lets below with it).
addEventListener('DOMContentLoaded', () => get('imgsettings').then(c => {
    imgCfg = c;
    if (!c.on || !c.hasWorker) {
        const b = $('imgbtn');
        if (b) {
            // Disabled-with-reason, not vanished — a button that was there
            // yesterday disappearing reads as "broken", not "unbound".
            b.disabled = true;
            b.title = c.on ? 'No caption worker — pick one under Tools → Chat images' : 'Image uploads are off';
        }
    }
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
    const accept = (c.types || []).map(t => mime[t]).filter(Boolean).join(',');
    if (accept) $('imgfile').accept = accept;
}).catch(() => {}));
function imgClear() { imgPending = null; $('imgprev').hidden = true; $('imgprev').innerHTML = ''; }
// Working/failed states live in the preview slot — an attach used to be
// silent until the image appeared (or didn't). Now the slot narrates:
// compressing → uploading → preview / red reason.
const imgStatus = (text, err) => {
    const p = $('imgprev');
    p.innerHTML = `<span class="fs85 imgstat${err ? ' txe' : ' txd'}">${esc(text)}</span><button onclick="imgClear()" title="Dismiss">✕</button>`;
    p.hidden = false;
};
const readUrl = src => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(src); });
// Over-cap picks shrink instead of refusing: canvas-downscale + jpeg
// re-encode, stepping dimensions then quality until the blob fits under
// the server cap. A file that still won't fit is refused as before.
async function shrinkImg(f, maxB) {
    let bmp;
    try { bmp = await createImageBitmap(f); } catch { return null; }
    const cv = document.createElement('canvas'), cx = cv.getContext('2d');
    for (const scale of [1, .8, .6, .45, .3, .2]) {
        cv.width = Math.max(1, Math.round(bmp.width * scale));
        cv.height = Math.max(1, Math.round(bmp.height * scale));
        cx.fillStyle = 'white'; // jpeg flattens alpha — not onto black
        cx.fillRect(0, 0, cv.width, cv.height);
        cx.drawImage(bmp, 0, 0, cv.width, cv.height);
        for (const q of [.85, .7, .55, .4]) {
            const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', q));
            if (blob && blob.size <= maxB) return { dataUrl: await readUrl(blob), ext: 'jpeg' };
        }
    }
    return null;
}
async function imgPicked(input) {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    const maxB = Math.max(1, Number(imgCfg?.maxMB) || 4) * 1024 * 1024;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) return imgStatus('jpeg, png or webp only', true);
    let dataUrl, ext;
    if (f.size > maxB) {
        imgStatus('compressing…');
        const shrunk = await shrinkImg(f, maxB);
        if (!shrunk) return imgStatus(`image must be ≤${imgCfg?.maxMB || 4}MB`, true);
        ({ dataUrl, ext } = shrunk);
    } else {
        dataUrl = await readUrl(f);
        ext = f.type.split('/')[1];
    }
    imgStatus('uploading…');
    let r;
    try { r = await api('msgimg', { room, img_b64: dataUrl.slice(dataUrl.indexOf(',') + 1), ext }); }
    catch { return imgStatus('upload failed — server unreachable', true); }
    if (!r || r.error) return imgStatus(r?.error || 'upload failed', true);
    imgPending = r.file;
    $('imgprev').innerHTML = `<img src="${dataUrl}" alt="attachment"><button onclick="imgClear()" title="Remove">✕</button>`;
    $('imgprev').hidden = false;
}
// NPC ▸ opens a picker of the room's AI members — explicit is friendlier
// than server-picks-the-first, and much easier to hit on a phone.
function npcMenu() {
    const el = $('npcmenu');
    if (!el.hidden) { el.hidden = true; return; }
    $('emojimenu').hidden = true;
    const ais = roomMembers.filter(m => m.kind === 'ai' && m.cards_id_fk);
    el.innerHTML = ais.length
        ? ais.map(m => `<div class="opt frow" onmousedown="pickNpc(${m.cards_id_fk});event.preventDefault()"><img class="av20" src="/api/avatar?id=${m.cards_id_fk}" onerror="this.hidden=true"><span>${m.card_name}</span></div>`).join('')
        : '<div class="opt note">no AI members in this room</div>';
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
        if (r.error) mpAlert(r.error);
    } finally {
        if (btn) btn.disabled = false;
    }
    renderToks();
}
