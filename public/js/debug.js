// Debug tab — the sidebar's third tab: the prompt log (last-25 LLM calls)
// and the prompt-token inspector with its request/section modals.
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
