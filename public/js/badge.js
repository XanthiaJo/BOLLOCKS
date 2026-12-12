// Home-screen app badge + sidebar unread counts.
//
// Read state is a per-device map {roomId: lastSeenMessageId} in localStorage
// (mp_seen) — app.js calls mpMarkSeen() for the room it's showing. This file
// polls /api/rooms/unread with that map, pushes the total to the app icon via
// navigator.setAppBadge (installed PWAs only; a no-op elsewhere), and paints
// count chips onto any .room[data-rid] rows the page happens to render.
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
        mpUnread = d.rooms || {};
        try {
            if (d.total > 0) await navigator.setAppBadge?.(d.total);
            else await navigator.clearAppBadge?.();
        } catch { /* badge permission/platform — cosmetic, ignore */ }
        mpPaintUnread();
    } catch { /* offline — keep last state */ }
}

setInterval(mpBadgeRefresh, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) mpBadgeRefresh(); });
mpBadgeRefresh();
