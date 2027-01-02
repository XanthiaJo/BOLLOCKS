// Home-screen app badge + sidebar unread counts.
//
// Read state is a per-user map {roomId: lastSeenMessageId} the server
// stores (users.settings.seen) and merges across devices — this device
// keeps a localStorage mirror (mp_seen) so marks are instant. app.js
// calls mpMarkSeen() for the room it's showing; this file polls
// /api/rooms/unread with that map, adopts the merged map from the
// response (another device's reads land here on the next poll), pushes
// the total to the app icon via navigator.setAppBadge (installed PWAs
// only; a no-op elsewhere), and paints count chips onto any
// .room[data-rid] rows the page happens to render — plus "(n)" suffixes
// on #roomsel's options (chat room picker).
const mpSeen = (() => { try { return JSON.parse(localStorage.mp_seen || '{}'); } catch { return {}; } })();
let mpUnread = {}, mpBadgeTimer = null;

// Called by app.js whenever the visible room's newest message advances.
function mpMarkSeen(rid, msgId) {
    msgId = Number(msgId) || 0;
    if (!rid || !msgId || (mpSeen[rid] || 0) >= msgId) return;
    mpSeen[rid] = msgId;
    localStorage.mp_seen = JSON.stringify(mpSeen);
    mpBadgeSoon();
}
function mpBadgeSoon() { clearTimeout(mpBadgeTimer); mpBadgeTimer = setTimeout(mpBadgeRefresh, 400); }

function mpPaintUnread() {
    document.querySelectorAll('.room[data-rid]').forEach(el => {
        const n = mpUnread[el.dataset.rid] || 0, s = el.querySelector('.un');
        if (s) { s.textContent = n > 99 ? '99+' : n || ''; s.classList.toggle('on', n > 0); }
    });
    // Chat room picker — <option> can't hold a chip, so unread rides in the
    // label as "(n)". _names is set by renderRooms (decorated label per id).
    const rsel = document.getElementById('roomsel');
    if (rsel?._names) for (const o of rsel.options) {
        if (o.value === '0') continue;
        const n = mpUnread[o.value] || 0;
        o.textContent = rsel._names[o.value] + (n ? ` (${n > 99 ? '99+' : n})` : '');
    }
}

async function mpBadgeRefresh() {
    try {
        const r = await fetch('/api/rooms/unread', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.mp_token || ''}` },
            body: JSON.stringify({ seen: mpSeen }),
        });
        if (!r.ok) return; // logged out or transient — leave the badge alone
        const d = await r.json();
        // The server returns the merged per-user map — adopt it so a room
        // read on another device stops counting here too.
        if (d.seen) {
            for (const [k, v] of Object.entries(d.seen)) {
                if ((mpSeen[k] || 0) < v) mpSeen[k] = v;
            }
            for (const k of Object.keys(mpSeen)) if (!(k in d.seen)) delete mpSeen[k];
            localStorage.mp_seen = JSON.stringify(mpSeen);
        }
        mpUnread = d.rooms || {};
        try {
            if (d.total > 0) await navigator.setAppBadge?.(d.total);
            else await navigator.clearAppBadge?.();
            // The Android shell: setAppBadge doesn't exist in a WebView — the
            // bridge posts a carrier notification for the launcher badge.
            // The per-room map + names ride along so the shell can apply its
            // tray acknowledgments — a room you're ignoring mustn't keep a
            // notification alive even though its count is still nonzero.
            const rsel = document.getElementById('roomsel');
            window.BOLLOCKS?.setBadge?.(d.total || 0,
                JSON.stringify(d.rooms || {}), JSON.stringify(rsel?._names || {}));
            // …and mirrors the session + read map so the shell's background
            // job can keep refreshing the badge while the page is dead.
            window.BOLLOCKS?.syncSession?.(localStorage.mp_token || '', JSON.stringify(mpSeen));
        } catch { /* badge permission/platform — cosmetic, ignore */ }
        mpPaintUnread();
    } catch { /* offline — keep last state */ }
}

setInterval(mpBadgeRefresh, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) mpBadgeRefresh(); });
mpBadgeRefresh();
