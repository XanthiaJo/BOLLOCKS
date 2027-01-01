// Message list — the #msgs <ul>: append/update/remove of .mes rows,
// inline edit + swipe controls, older-history paging, and the "↓ N new"
// pill. Shared state (room, api, $) is declared in app.js.
// Minimal markdown for RP text: *i* **b** ***bi*** _i_ __b__ ~~s~~ `code` #..####
// Sys lines skip it (esc only — app.js's esc) — a tool echo or recap full
// of * _ ` marks is data, not prose, and renders garbage when marked up.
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
        // Underscore emphasis needs word boundaries (CommonMark): intra-
        // word _ never marks up — snake_case identifiers (tool names like
        // web_search, code refs) render literally, _word_ still italics.
        .replace(/(?<!\w)__([^_\n]+?)__(?!\w)/g, '<b>$1</b>')
        .replace(/(?<!\w)_([^_\n]+?)_(?!\w)/g, '<i>$1</i>')
        .replace(/~~([^~]+)~~/g, '<s>$1</s>');
}

let newBelow = 0;
// stype → who-column label for system lines (keys not here show as-is)
const SYS_LABEL = { sys: 'System', tldr: 'TL;DR', mem: 'Memory', mem_extract: 'Memory', mem_state: 'Memory', mem_sweep: 'Memory', mem_arc: 'Memory', thinking: 'Thinking' };
const SYS_LINES_SHOWN = 5; // longer sys lines accordion behind "▸ N more"
const SYS_WRAP_CHARS = 500; // one giant line wraps past the fold too

// sys-line accordion toggle — the hidden .sysrest span holds the tail.
function sysMore(b) {
    const r = b.previousElementSibling;
    r.hidden = !r.hidden;
    b.textContent = r.hidden ? (b.dataset.n ? `▸ ${b.dataset.n} more` : '▸ more') : '▾ less';
}
// notLatest — the list is a historical window (chat-search jump): live
// arrivals only bump the ↓ pill, which becomes the way back to present.
let notLatest = false;
function bumpNew() {
    const b = $('newmsgs'); if (!b) return;
    if (!notLatest) newBelow++;
    b.textContent = notLatest ? `↓ back to latest${newBelow ? ` (${newBelow} new)` : ''}` : `↓ ${newBelow} new`;
    b.hidden=false;
}
function jumpLatest() {
    newBelow = 0;
    {const b=$('newmsgs');if(b)b.hidden=true;}
    if (notLatest) { loadRoom(); return; }
    $('msgs').scrollTop = 1e9;
}
function addMsg(m, stick) {
    if (document.querySelector(`li[data-mid="${m.id}"]`)) return; // already rendered (say() appends optimistically, SSE echoes it)
    if (notLatest) { bumpNew(); return; }
    const el = $('msgs');
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    const li = msgEl(m);
    el.append(li);
    renderVsys(li, m);
    if (stick || (stick === undefined && nearBottom)) el.scrollTop = 1e9;
    else bumpNew();
}
// Long sys lines (tool dumps) accordion to SYS_LINES_SHOWN — shared by
// real sys rows and a swipe variant's folded sys payload.
function sysBodyHtml(t) {
    const lines = t.split('\n');
    if (lines.length > SYS_LINES_SHOWN)
        return esc(lines.slice(0, SYS_LINES_SHOWN).join('\n'))
            + `<span class="sysrest" hidden>${esc('\n' + lines.slice(SYS_LINES_SHOWN).join('\n'))}</span>`
            + `<button class="sysmore" data-n="${lines.length - SYS_LINES_SHOWN}" onclick="sysMore(this)">▸ ${lines.length - SYS_LINES_SHOWN} more</button>`;
    if (t.length > SYS_WRAP_CHARS)
        return esc(t.slice(0, SYS_WRAP_CHARS))
            + `<span class="sysrest" hidden>${esc(t.slice(SYS_WRAP_CHARS))}</span>`
            + `<button class="sysmore" onclick="sysMore(this)">▸ more</button>`;
    return esc(t);
}
// A variant's own generation lines (tool echoes, thinking) replay as sys
// rows right before the reply — same text prefixes → same stype classes
// as real sys rows, so the per-device toggles apply. They carry no row
// id or actions: they're payload, not messages.
function vsysEl(m, text) {
    const st = / → thinking →/.test(text) ? 'thinking' : / → /.test(text) ? 'tool' : 'sys';
    const li = document.createElement('li');
    li.className = 'mes sys';
    li.dataset.vsysfor = m.id;
    li.dataset.stype = st;
    if (sysHidden(st)) li.classList.add('syshide');
    li.innerHTML = `<div class="who"><span class="n"></span></div><div class="body"><span class="t"></span><div class="macts"></div></div>`;
    li.querySelector('.n').textContent = SYS_LABEL[st] || 'System';
    li.querySelector('.t').innerHTML = sysBodyHtml(text);
    return li;
}
// Re-render the active variant's folded sys lines before the reply —
// call after the li is in the DOM (fillMsg guards the update path,
// addMsg/loadOlder call it post-insert).
function renderVsys(li, m) {
    if (!li.isConnected) return;
    li.parentElement.querySelectorAll(`li[data-vsysfor="${m.id}"]`).forEach(x => x.remove());
    const sw = m.swipes ? JSON.parse(m.swipes) : null;
    const idx = Math.min(m.swipe_idx || 0, Math.max((sw?.length || 1) - 1, 0));
    const v = sw?.[idx];
    for (const s of (v && typeof v === 'object' ? v.s : null) || []) li.before(vsysEl(m, s));
}
function msgEl(m) {
    const li = document.createElement('li');
    li.dataset.mid = m.id;
    li.dataset.txt = m.text;
    li.className = 'mes' + (m.kind === 'ai' ? ' ai' : m.kind === 'sys' ? ' sys' : '');
    // stype drives the per-device "show this sys type" toggles (Options →
    // Tools) — hidden categories get .syshide (layout.css display:none).
    if (m.stype) { li.dataset.stype = m.stype; if (sysHidden(m.stype)) li.classList.add('syshide'); }
    // ↻ retries a couldn't-reply line, » nudges an AI to keep going —
    // both are /continue, which only the card's owner may send.
    const retryFor = m.kind === 'sys' && m.text.match(/^(.+?) → couldn't reply/)?.[1];
    const canRetry = retryFor && roomMembers.some(mb => mb.card_name === retryFor && mb.mine);
    const ownAi = m.kind === 'ai' && roomMembers.some(mb => mb.cards_id_fk === m.cards_id_fk && mb.mine);
    li.innerHTML = `<div class="who">${m.cards_id_fk ? `<a href="/characters.html?id=${m.cards_id_fk}"><img class="av av60" src="/api/avatar?id=${m.cards_id_fk}" onerror="this.parentElement.remove()"></a>` : ''}<span class="n"></span></div><div class="body"><span class="t"></span><div class="macts">` +
        (canRetry ? `<button class="retrym" title="Ask them to carry on" onclick="contMsg(this)">↻</button>` : '') +
        (ownAi ? `<button class="contm" title="Keep going — nudge them to reply again" onclick="contMsg(this)">»</button>` : '') +
        (m.kind === 'ai' ? `<span class="sw"><button title="Previous reply" onclick="swipeMsg(${m.id},-1)">‹</button><span class="swi"></span><button title="Next reply" onclick="swipeMsg(${m.id},1)">›</button></span>` : '') +
        (m.kind !== 'sys' ? `<button class="editm" title="Edit" onclick="editMsg(${m.id})"><span class="ico i-pencil"></span></button>` : '') +
        (m.kind === 'ai' ? `<button class="spk" title="Read aloud" onclick="ttsSpeakEl(this)"><span class="ico i-vol2"></span></button>` : '') +
        `<button class="delm" title="Delete" onclick="delMsg(${m.id},this)">✕</button>` +
        `</div></div>`;
    li.querySelector('.n').textContent = SYS_LABEL[m.stype] || m.stype || m.name;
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
    const mid = document.createElement('span');
    mid.className = 'mid';
    mid.textContent = '#' + m.id;
    li.querySelector('.who').append(mid);
    fillMsg(li, m);
    return li;
}
// ↻ on a couldn't-reply line, » on your own AI messages — both post
// /continue <card> through say, so the marker line, typing state and
// reply all flow through the usual path. The card name comes from the
// sys line's text for failures, the who label for AI rows.
async function contMsg(btn) {
    const li = btn.closest('li');
    const name = li.classList.contains('sys')
        ? li.dataset.txt?.match(/^(.+?) → couldn't reply/)?.[1]
        : li.querySelector('.n')?.textContent;
    const m = await api('say', { room, cardId: persona?.id || null, text: `/continue${name ? ' ' + name : ''}` });
    if (m?.id) { addMsg(m, true); mpMarkSeen(room, m.id); }
    else if (m?.error) mpAlert(m.error);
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
        if (!el.querySelector(`li[data-mid="${m.id}"]`)) {
            const li = msgEl(m);
            el.insertBefore(li, anchor);
            renderVsys(li, m);
        }
    hasMore = !!r.hasMore;
    moreLoading = false;
    updateMoreBtn();
    el.scrollTop += el.scrollHeight - prevH;
}
// Fill an existing <li> from a message row — shared by addMsg and the
// 'update' SSE event (edits + swipes re-render in place). Also closes an
// open inline editor and refreshes the swipe counter/arrows.
function fillMsg(li, m) {
    li.classList.remove('regen');
    li.dataset.raw = m.text;
    li.dataset.txt = m.text; // TTS reads this
    const t = li.querySelector('.t');
    const body = m.kind === 'sys' ? sysBodyHtml(m.text) : md(m.text);
    t.innerHTML = body + (m.image ? `<img class="msgimg" src="/api/msgimg?id=${m.id}" loading="lazy" onclick="window.open(this.src)" onerror="this.remove()">` : '');
    t.hidden = false;
    li.querySelectorAll('.edta,.edbar').forEach(x => x.remove());
    const n = Math.max(m.swipes ? JSON.parse(m.swipes).length : 0, 1);
    const idx = Math.min(m.swipe_idx || 0, n - 1);
    li.dataset.swcur = idx;
    li.dataset.swn = n;
    const swi = li.querySelector('.swi');
    if (swi) swi.textContent = `${idx + 1}/${n}`;
    const btns = li.querySelectorAll('.sw button');
    if (btns.length) { btns[0].disabled = idx === 0; btns[1].disabled = false; }
    renderVsys(li, m);
    sweepRegenSys();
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
    bar.className = 'edbar frow right mt4';
    const aiAfter = aiRunAfter(li);
    bar.innerHTML = `<button onclick="saveMsg(${id})">Save</button>` +
        (aiAfter ? `<button class="sec" onclick="saveMsg(${id},1)">Save &amp; regen</button>` : '') +
        `<button class="sec" onclick="cancelEdit(${id})">Cancel</button>`;
    t.hidden = true;
    t.after(ta, bar);
    ta.focus();
}
function cancelEdit(id) {
    const li = document.querySelector(`li[data-mid="${id}"]`); if (!li) return;
    li.querySelectorAll('.edta,.edbar').forEach(x => x.remove());
    li.querySelector('.t').hidden = false;
}
async function saveMsg(id, regen) {
    const ta = document.querySelector(`li[data-mid="${id}"] .edta`); if (!ta) return;
    const marked = regen ? aiRowsAfter(ta.closest('li'), true) : [];
    markRegen(marked);
    const r = await api('messages/update', { id, text: ta.value, ...(regen ? { regen: true } : {}) });
    if (r.error) { marked.forEach(l => l.classList.remove('regen')); return mpAlert(r.error); }
    if (r.regenSkipped) { marked.forEach(l => l.classList.remove('regen')); mpAlert('Saved — but a generation is already in progress, so regen was skipped.'); }
    updMsg(r); // SSE 'update' refreshes the other clients
}
// The contiguous AI rows after this one — sys lines don't break the run;
// a human message does. withSys also returns the sys rows inside the run
// so the regen dim covers the whole rewritten span (they don't regen —
// the dim is grouping). Mirrors the server's regenChain walk.
function aiRowsAfter(li, withSys) {
    const rows = [];
    let n = li?.nextElementSibling;
    while (n) {
        if (n.classList.contains('ai')) { rows.push(n); n = n.nextElementSibling; continue; }
        if (n.classList.contains('mes') && !n.classList.contains('sys')) break;
        if (withSys && n.classList.contains('sys')) rows.push(n);
        n = n.nextElementSibling;
    }
    return rows;
}
const aiRunAfter = li => aiRowsAfter(li).length > 0;
// Regen feedback: marked rows dim and show "regenerating…" until their
// update lands (fillMsg clears it) or the card's typing-off arrives —
// regenChain brackets each reply, and a failure pushes off with no update.
function markRegen(lis) { lis.forEach(l => l.classList.add('regen')); }
function clearRegenMark(name) {
    const li = [...document.querySelectorAll('#msgs li.mes.regen')]
        .find(l => l.querySelector('.n')?.textContent === name);
    li?.classList.remove('regen');
    sweepRegenSys();
}
// Marked sys lines get no update or typing events of their own — they
// clear once the last marked AI row in the run does.
function sweepRegenSys() {
    if (document.querySelector('#msgs li.ai.regen')) return;
    document.querySelectorAll('#msgs li.sys.regen').forEach(l => l.classList.remove('regen'));
}
async function swipeMsg(id, dir) {
    const li = document.querySelector(`li[data-mid="${id}"]`);
    const btns = li?.querySelectorAll('.sw button');
    btns?.forEach(b => b.disabled = true);
    // Stepping › past the last variant regenerates — offer to refresh the
    // replies that follow too, same as the edit's "Save & regen".
    const regening = dir > 0 && li && Number(li.dataset.swn || 1) - 1 <= Number(li.dataset.swcur || 0);
    const tail = regening ? aiRowsAfter(li) : [];
    const chain = regening && tail.length && await mpConfirm('Regenerate the AI replies that follow too?');
    const marked = regening ? [li, ...(chain ? aiRowsAfter(li, true) : [])] : [];
    markRegen(marked);
    try {
        const r = await api('messages/swipe', { id, dir, ...(chain ? { chain: true } : {}) });
        if (r.error) { marked.forEach(l => l.classList.remove('regen')); mpAlert(r.error); btns?.forEach(b => b.disabled = false); return; }
        updMsg(r); // regenerations also show "<name> is typing…" via SSE
    } catch {
        marked.forEach(l => l.classList.remove('regen'));
        btns?.forEach(b => b.disabled = false);
    }
}
// Delete popover — anchored to the ✕, offers "this message" vs the ST-style
// "this + everything after". Click-away / Escape closes without deleting.
let delPop = null;
function delPopClose() { delPop?.remove(); delPop = null; }
function delMsg(id, btn) {
    delPopClose();
    delPop = document.createElement('div');
    delPop.className = 'delpop';
    delPop.innerHTML = `<button onclick="delMsgGo(${id},0,this)">This message</button>` +
        `<button class="del" onclick="delMsgGo(${id},1,this)">This + everything after</button>`;
    document.body.appendChild(delPop);
    const r = btn.getBoundingClientRect();
    delPop.style.left = Math.max(8, Math.min(r.right - delPop.offsetWidth, innerWidth - delPop.offsetWidth - 8)) + 'px';
    if (r.bottom + delPop.offsetHeight + 8 > innerHeight) delPop.style.top = Math.max(8, r.top - delPop.offsetHeight - 6) + 'px';
    else delPop.style.top = (r.bottom + 4) + 'px';
    setTimeout(() => {
        document.addEventListener('mousedown', function h(e) {
            if (!delPop?.contains(e.target)) { delPopClose(); document.removeEventListener('mousedown', h); }
        });
        addEventListener('keydown', function k(e) {
            if (e.key === 'Escape') { delPopClose(); removeEventListener('keydown', k); }
        });
    }, 0);
}
async function delMsgGo(id, after, btn) {
    btn.disabled = true;
    await api('messages/delete', { id, ...(after ? { after: true } : {}) });
    delPopClose();
}
// Multi-select (#359) — "☑ Select" puts the list in select mode: taps
// toggle .msel on rows, the row-action buttons hide (CSS), and #selbar
// offers Copy / Clear / Done. Plain taps — the same on touch as on a
// mouse, and nothing binds while the mode is off.
let selOn = false;
function selToggle() {
    selOn = !selOn;
    $('msgs').classList.toggle('selmode', selOn);
    $('selbar').hidden = !selOn;
    if (selOn) { selCount(); document.addEventListener('keydown', selEsc); }
    else { selClear(); document.removeEventListener('keydown', selEsc); }
}
function selEsc(e) { if (e.key === 'Escape') selToggle(); }
function selCount() {
    const n = $('msgs').querySelectorAll('li.mes.msel').length;
    $('selcount').textContent = n ? `${n} selected` : 'tap rows to select';
    $('selbar').querySelector('button').disabled = !n;
}
function selClear() {
    $('msgs').querySelectorAll('li.mes.msel').forEach(li => li.classList.remove('msel'));
    selCount();
}
// $ lives in app.js, which loads after this file — the one parse-time
// call here must use getElementById directly.
document.getElementById('msgs').addEventListener('click', e => {
    if (!selOn) return;
    const li = e.target.closest('li.mes');
    if (!li) return;
    e.preventDefault();
    li.classList.toggle('msel');
    selCount();
});
// Copy the picked rows "Name: text", one per line, in DOM order — the
// chat order regardless of click order. Sys rows take their who-label
// (System/TL;DR/…) and image-only rows read "[image]".
async function selCopy() {
    const rows = [...$('msgs').querySelectorAll('li.mes.msel')];
    if (!rows.length) return;
    const text = rows.map(li => {
        const raw = li.dataset.raw || '';
        const img = li.querySelector('.msgimg') ? (raw ? ' ' : '') + '[image]' : '';
        return `${li.querySelector('.n')?.textContent || ''}: ${raw}${img}`;
    }).join('\n');
    let ok = false;
    if (navigator.clipboard?.writeText) { try { await navigator.clipboard.writeText(text); ok = true; } catch {} }
    if (!ok) { // no async clipboard (insecure http context) — execCommand fallback
        const ta = document.createElement('textarea');
        ta.value = text; ta.className = 'clipstage';
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand('copy');
        ta.remove();
    }
    mpFlashSaved(ok ? `Copied ${rows.length} message${rows.length === 1 ? '' : 's'}` : 'Copy failed');
    if (ok) selToggle();
}

/* Chat search — #chatfind queries /api/messages/search for the open room
   and lists hits in #findmenu (the shared .menu scope). A hit already in
   the list scrolls + flashes; a deeper hit re-pages the list around it
   (messages?around=), flipping the ↓ pill into "back to latest". */
let findTimer = 0, findHits = [], findIdx = -1;
function findSnip(text, q) {
    const t = String(text ?? ''), i = t.toLowerCase().indexOf(q);
    if (i < 0) return esc(t.slice(0, 90));
    const lo = Math.max(0, i - 30), hi = Math.min(t.length, i + q.length + 60);
    return (lo ? '…' : '') + esc(t.slice(lo, i)) + '<mark>' + esc(t.slice(i, i + q.length)) + '</mark>' + esc(t.slice(i + q.length, hi)) + (hi < t.length ? '…' : '');
}
async function findGo() {
    const box = $('findmenu');
    const q = $('chatfind').value.trim().toLowerCase();
    if (q.length < 2 || !room) { box.hidden = true; findHits = []; findIdx = -1; $('findnav').hidden = true; return; }
    const r = await get(`messages/search?room=${room}&q=${encodeURIComponent(q)}`).catch(() => ({}));
    if ($('chatfind').value.trim().toLowerCase() !== q) return; // moved on
    findHits = r.hits || [];
    findIdx = -1;
    $('findnav').hidden = !findHits.length;
    $('findpos').textContent = findHits.length || '';
    box.innerHTML = findHits.map(h =>
        `<div class="opt" data-mid="${h.id}"><small>${esc(h.name)} · ${esc((h.send_date || '').slice(5, 16))}</small>` +
        `<div class="ellip">${findSnip(h.text, q)}</div></div>`).join('')
        || '<div class="opt note">no matches</div>';
    box.hidden = false;
}
// ↑/↓ step the match list (newest-first): dir=+1 walks older, −1 newer.
// findIdx tracks position so "n/total" and the .sel row stay honest.
function findStep(dir) {
    if (!findHits.length) return;
    // From nowhere: ↓ starts on the newest hit, ↑ wraps to the oldest.
    findIdx = findIdx < 0 ? (dir > 0 ? findHits.length - 1 : 0)
        : (findIdx + dir + findHits.length) % findHits.length;
    $('findpos').textContent = `${findIdx + 1}/${findHits.length}`;
    document.querySelectorAll('#findmenu .opt').forEach(o => o.classList.toggle('sel', +o.dataset.mid === findHits[findIdx].id));
    jumpMsg(findHits[findIdx].id);
}
function findPick(i) {
    findIdx = i;
    $('findpos').textContent = `${i + 1}/${findHits.length}`;
    jumpMsg(findHits[i].id);
}
async function jumpMsg(mid) {
    $('findmenu').hidden = true;
    let li = document.querySelector(`li[data-mid="${mid}"]`);
    if (!li) {
        const r = await get(`messages?room=${room}&around=${mid}`).catch(() => ({}));
        if (!r.messages?.length) return;
        $('msgs').innerHTML = '';
        newBelow = 0; { const b = $('newmsgs'); if (b) b.hidden = true; }
        r.messages.forEach(m => addMsg(m, true));
        hasMore = !!r.hasMore; updateMoreBtn();
        notLatest = !!r.hasNewer;
        if (notLatest) bumpNew();
        li = document.querySelector(`li[data-mid="${mid}"]`);
    }
    li?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    li?.classList.add('mp-seekhi');
    setTimeout(() => li?.classList.remove('mp-seekhi'), 2200);
}
// $ lives in app.js — parse-time wiring uses getElementById directly.
if (document.getElementById('chatfind')) {
    const cf = document.getElementById('chatfind'), fm = document.getElementById('findmenu'),
        fbox = document.getElementById('chatfindbox');
    document.getElementById('findtgl').onclick = e => {
        e.stopPropagation();
        fbox.hidden = !fbox.hidden;
        if (!fbox.hidden) cf.focus(); else fm.hidden = true;
    };
    cf.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(findGo, 250); });
    cf.addEventListener('keydown', e => {
        if (e.key === 'Enter' && findHits[0]) { e.preventDefault(); findPick(0); }
        else if (e.key === 'Escape') { cf.blur(); fm.hidden = true; if (!cf.value) fbox.hidden = true; }
    });
    fm.addEventListener('mousedown', e => {
        const o = e.target.closest('[data-mid]');
        if (o) { e.preventDefault(); findPick(findHits.findIndex(h => h.id === +o.dataset.mid)); }
    });
    document.addEventListener('click', e => {
        if (e.target.closest('#chatfindbox,#findmenu,#findtgl')) return;
        fm.hidden = true;
        if (!cf.value) fbox.hidden = true;
    });
}
