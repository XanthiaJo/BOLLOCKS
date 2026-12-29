// Room options — the Options-tab pickers and their saves: linked world
// book, smart-memory profile, AI trigger, context cap, background image,
// and per-member talkativeness. Shared state (room, roomIsOwner, loadRoom)
// is declared in app.js.
async function renderWorld() {
    const { books, rooms } = await get('world/books');
    const r = rooms.find(x => x.id === room);
    $('worldsel').innerHTML = '<option value="0">— no world —</option>' +
        (books || []).map(b => `<option value="${b.id}"${r?.world_books_id_fk === b.id ? ' selected' : ''}>${b.name}</option>`).join('');
}
async function setWorld(bookId) {
    await api('world/link', { room, book: Number(bookId) || null });
}
async function setTrig(mode) {
    await api('room/trigger', { room, mode });
}
async function setCtx(v) {
    await api('room/settings', { room, maxContext: Math.max(0, Number(v) || 0) });
}
async function setImgKeep(v) {
    await api('room/settings', { room, imgKeep: Math.max(0, Number(v) || 0) });
}
async function renderMProf(r) {
    const sel = $('mprofsel'); if (!sel) return;
    // Owners pick from their own profiles; members only see the followed name.
    if (roomIsOwner) {
        const { profiles } = await get('memprofiles');
        sel.innerHTML = '<option value="0">Disabled</option>' +
            (profiles || []).map(p => `<option value="${p.mem_profiles_id_pk}">${esc(p.name)}</option>`).join('');
        sel.value = String(r?.mem_profiles_id_fk || 0);
        renderMemAct(profiles?.find(p => p.mem_profiles_id_pk === r?.mem_profiles_id_fk));
    } else {
        sel.innerHTML = `<option>${esc(r?.mem_profile_name || 'Disabled')}</option>`;
        renderMemAct(null);
    }
}
// The activity lines + per-pass levels ride beside their mem_* toggles in
// the Display tab (they gate the same stypes) but write the followed preset
// — room-wide, shared across rooms following it — via room/memsettings.
// Owner-only: members can't read the profile's fields, so the emit column
// stays hidden for them. memActP caches the profile because renderSysVis
// rebuilds the selects on every display-toggle flip.
let memActP = null;
function renderMemAct(p) { memActP = p || null; syncMemAct(); }
function syncMemAct() {
    const on = !!(roomIsOwner && memActP);
    document.querySelectorAll('#sysvis .emit').forEach(e => { e.hidden = !on; });
    if (!on || !$('memact_on')) return;
    $('memact_on').checked = !!memActP.mem_activity;
    for (const pass of ['extract', 'state', 'sweep', 'audit', 'arc'])
        $(`ma_${pass}`).value = memActP[`mem_act_${pass}`] || (pass === 'arc' ? 'off' : 'summary');
}
async function setMProf(v) {
    await api('room/memsettings', { room, memProfile: Number(v) || 0 });
    renderMProf({ mem_profiles_id_fk: Number(v) || 0 });
}
async function setMemAct(field, val) {
    await api('room/memsettings', { room, [field]: val });
}
async function renderCProf(r) {
    const sel = $('cprofsel'); if (!sel) return;
    // Owners pick from their own profiles; members only see the followed name.
    if (roomIsOwner) {
        const { profiles } = await get('chatprofiles');
        sel.innerHTML = '<option value="0">Disabled</option>' +
            (profiles || []).map(p => `<option value="${p.chat_profiles_id_pk}">${esc(p.name)}</option>`).join('');
        sel.value = String(r?.chat_profiles_id_fk || 0);
    } else {
        sel.innerHTML = `<option>${esc(r?.chat_profile_name || 'Disabled')}</option>`;
    }
}
async function setCProf(v) {
    await api('room/chatsettings', { room, chatProfile: Number(v) || 0 });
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
