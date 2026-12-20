/* Shared shell: top nav + left sidebar + content.
   Page convention:
     <link rel="stylesheet" href="layout.css">
     <aside id="sidebar">…optional…</aside>
     <div id="content">…main…</div>
     <script src="layout.js"></script>
*/
(() => {
    const NAV = [
        ['Chat', '/'],
        ['Characters', '/characters.html'],
        ['World', '/world.html'],
        ['Memories', '/memories.html'],
        ['Stories', '/stories.html'],
        ['Memory profiles', '/memsettings.html'],
        ['Connection', '/connection.html'],
    ];
    const here = location.pathname === '/index.html' ? '/' : location.pathname;
    // The version badge sits right of the brand name in the nav on every
    // page — tapping it opens the update-check popover.
    const nav = document.createElement('nav');
    nav.innerHTML = '<span class="brand"><span class="brow"><img class="bico" src="/icons/icon-192.png" alt=""><span class="bname">B.O.L.L.O.C.K.S.</span><a class="ver" id="mpver" href="#"></a></span></span>' +
        '<div class="navlinks">' +
        NAV.map(([label, href]) =>
            `<a href="${href}"${href === here ? ' class="on"' : ''}>${label}</a>`).join('') +
        '<span id="mpadminlink"></span>' +
        '</div>' +
        '<div class="mp-navmenu" id="mpnavmenu">' +
        NAV.map(([label, href]) =>
            `<a href="${href}"${href === here ? ' class="on"' : ''}>${label}</a>`).join('') +
        '<span id="mpadminlinkm"></span>' +
        '</div>' +
        '<span style="flex:1"></span>' +
        '<span class="usermenu">' +
        '<a id="mpuserbtn" class="navtoggle" title="Account">👤</a>' +
        '<div class="userdrop" id="mpuserdrop">' +
        '<a href="/profile.html">Profile settings</a><hr>' +
        `<a href="/api/logout" onclick="localStorage.removeItem('mp_token')">Logout</a>` +
        '</div></span>';

    const side = document.getElementById('sidebar');
    const rside = document.getElementById('rsidebar');
    const content = document.getElementById('content') || document.body;
    // Collapse toggles in the nav for each sidebar that exists.
    const MOB = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mob')) || 700;
    const mob = () => window.innerWidth <= MOB;
    // Mobile sidebars are overlay drawers: dim scrim behind, one open at a
    // time, anchored just under the nav. closeDrawers() is the single exit.
    const scrim = document.createElement('div');
    scrim.className = 'mp-scrim';
    const closeDrawers = () => {
        for (const el of [side, rside]) el?.classList.remove('open');
        scrim.classList.remove('on');
    };
    scrim.onclick = closeDrawers;
    const openDrawer = el => {
        closeDrawers(); // one open, never both
        el.style.top = nav.offsetHeight + 'px';
        el.classList.add('open');
        scrim.classList.add('on');
    };
    /* Edge swipe: drag in from the left edge opens the rooms drawer, from
       the right edge the right panel; dragging an open drawer back to its
       edge closes it. Edge opens ignore touches starting in text fields
       (composer hugs the right edge); close swipes may start anywhere on
       the open drawer. Horizontal-only — vertical scroll is untouched. */
    let tx = 0, ty = 0, swipe = null;
    document.addEventListener('touchstart', e => {
        if (!mob()) { swipe = null; return; }
        const t = e.touches[0]; tx = t.clientX; ty = t.clientY;
        const inField = !!e.target.closest('input,textarea,select');
        if (tx <= 20 && side && !inField) swipe = 'l';
        else if (tx >= innerWidth - 20 && rside && !rInline && !inField) swipe = 'r';
        else if (side?.classList.contains('open') && e.target.closest('#sidebar')) swipe = 'cl';
        else if (rside && !rInline && rside.classList.contains('open') && e.target.closest('#rsidebar')) swipe = 'cr';
        else swipe = null;
    }, { passive: true });
    document.addEventListener('touchend', e => {
        if (!swipe) return;
        const t = e.changedTouches[0], dx = t.clientX - tx, dy = t.clientY - ty;
        const act = swipe; swipe = null;
        if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        if (act === 'l' && dx > 0) openDrawer(side);
        else if (act === 'r' && dx < 0) openDrawer(rside);
        else if ((act === 'cl' && dx < 0) || (act === 'cr' && dx > 0)) closeDrawers();
    }, { passive: true });
    const mk = (el, side) => {
        const b = document.createElement('a');
        b.className = 'navtoggle';
        b.textContent = side === 'l' ? '💬' : '⚙';
        b.title = (side === 'l' ? 'Toggle chat list' : 'Toggle right panel');
        b.onclick = () => {
            if (!mob()) { el.classList.toggle('hide'); return; }
            if (el.classList.contains('inline')) return el.scrollIntoView({ behavior: 'smooth' });
            if (el.classList.contains('open')) return closeDrawers();
            openDrawer(el);
        };
        return b;
    };
    // The left-panel toggle lives in the page's .cvhead beside the title —
    // the drawer opens from the header of the thing it lists (💬 next to
    // the room name), not the site chrome. Pages without a .cvhead keep it
    // in the nav cluster; ⚙ (right panel) always trails in the nav.
    if (side) {
        const b = mk(side, 'l');
        const cvh = content.querySelector('.cvhead');
        if (cvh) cvh.prepend(b); else nav.querySelector('.usermenu').before(b);
    }
    if (rside) nav.appendChild(mk(rside, 'r'));
    // Hamburger for the site links — mobile only (CSS hides it on desktop).
    // Lives in the nav; the .mp-navmenu dropdown above renders them.
    const navmenu = nav.querySelector('#mpnavmenu');
    const menub = document.createElement('a');
    menub.className = 'navtoggle mp-menutgl';
    menub.textContent = '☰';
    menub.title = 'Menu';
    menub.onclick = e => {
        e.stopPropagation();
        const open = !navmenu.classList.contains('open');
        navmenu.classList.toggle('open', open);
        if (open) closeDrawers();
    };
    nav.prepend(menub);
    document.addEventListener('click', e => {
        if (!e.target.closest('.mp-navmenu,.mp-menutgl')) navmenu.classList.remove('open');
    });
    const shell = document.createElement('div');
    shell.id = 'shell';
    if (side) shell.appendChild(side);
    shell.appendChild(content);
    if (rside) shell.appendChild(rside);
    document.body.prepend(nav, shell);
    document.body.appendChild(scrim);
    /* Mobile: the right sidebar leaves the shell and sits inline at the top
       of #content — its tab bar lands just under the nav and sections stack
       above the page's own scrollable content, so there's no right drawer
       at all. The ⚙ nav toggle then jump-scrolls to it. */
    /* Sub-sub tabs: in inline mode the panel's sections collapse into a
       second tab row (.subtabs) under the top tabs — only the picked
       section shows, so pickers never stack. The row is rebuilt from the
       wraps the page currently has visible (level-2 tab clicks retrigger
       the build), so it needs no per-page knowledge of section grouping. */
    const applySub = id => {
        for (const s of rside.querySelectorAll(':scope > .sec')) {
            const want = s.id === id ? '' : 'none';
            if (s.style.display !== want) s.style.display = want;
            s._subHidden = want === 'none'; // flag our hides so buildSub can undo them before re-reading visibility
        }
        for (const b of rside.querySelectorAll('.subtabs .sectab')) b.classList.toggle('on', b.dataset.sec === id);
    };
    const buildSub = () => {
        if (!rside) return;
        const secs = [...rside.querySelectorAll(':scope > .sec')];
        const bar = rside.querySelector('.subtabs');
        if (!rInline) {
            bar?.remove();
            for (const s of secs) { s.style.display = ''; s._subHidden = false; }
            rside.querySelector('.tabs .tab.on')?.click(); // restore the page's own section visibility
            return;
        }
        for (const s of secs) if (s._subHidden) { s.style.display = ''; s._subHidden = false; }
        const vis = secs.filter(s => s.style.display !== 'none');
        if (vis.length < 2) { bar?.remove(); return; }
        const cur = bar?.querySelector('.sectab.on')?.dataset.sec;
        const pick = vis.some(s => s.id === cur) ? cur : vis[0].id;
        const html = vis.map(s => `<button class="sectab" data-sec="${s.id}">${s.querySelector('h3')?.textContent || s.id}</button>`).join('');
        if (bar) bar.innerHTML = html;
        else {
            const nb = document.createElement('div');
            nb.className = 'tabs subtabs';
            nb.innerHTML = html;
            const tabsEl = rside.querySelector('.tabs');
            if (tabsEl) tabsEl.after(nb); else rside.prepend(nb);
        }
        applySub(pick);
    };
    let rInline = false;
    const setRInline = on => {
        if (!rside || on === rInline) return;
        rInline = on;
        rside.classList.toggle('inline', on);
        if (on) content.prepend(rside); else shell.appendChild(rside);
        buildSub();
        closeDrawers();
    };
    setRInline(mob());
    // Rebuild sub-tabs when a level-2 tab is tapped (its inline handler ran
    // first — ours is a bubble listener on the ancestor); .sectab taps just
    // switch the shown section.
    rside?.addEventListener('click', e => {
        if (e.target.closest('.tabs > .tab')) buildSub();
        else if (e.target.closest('.sectab')) applySub(e.target.closest('.sectab').dataset.sec);
    });
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', buildSub);
    else buildSub();
    // Picking a row (.room/.rprof, not its buttons) closes the drawer on mobile.
    for (const el of [side, rside]) el?.addEventListener('click', e => {
        if (mob() && e.target.closest('.room,.rprof') && !e.target.closest('.btns')) closeDrawers();
    });
    addEventListener('resize', () => { if (!mob()) { closeDrawers(); navmenu.classList.remove('open'); } setRInline(mob()); });
    addEventListener('keydown', e => { if (e.key === 'Escape') { closeDrawers(); navmenu.classList.remove('open'); } });
    const ubtn = document.getElementById('mpuserbtn');
    const udrop = document.getElementById('mpuserdrop');
    ubtn.onclick = e => { e.stopPropagation(); udrop.classList.toggle('open'); };
    document.addEventListener('click', e => { if (!e.target.closest('.usermenu')) udrop.classList.remove('open'); });
    // Admin gets an extra nav link once we know who's logged in.
    fetch('/api/me', { headers: { Authorization: 'Bearer ' + (localStorage.mp_token || '') } })
        .then(r => r.ok ? r.json() : null).then(d => {
            if (d?.admin) for (const slot of ['mpadminlink', 'mpadminlinkm'])
                document.getElementById(slot)?.insertAdjacentHTML('beforebegin',
                    `<a href="/admin.html"${here === '/admin.html' ? ' class="on"' : ''}>Admin</a>`);
        }).catch(() => {});
    fetch('/api/version').then(r => r.json()).then(d => {
        mpVer = d.version || '';
        mpVerSha = d.sha || null;
        mpVerBadge();
    }).catch(() => {});
})();

/* Version badge + update check.
   The badge sits right of the brand name in the nav and opens a popover
   that checks GitHub for updates on a chosen channel: stable = latest
   release, beta = latest vX.Y.Z-beta.N prerelease, nightly = latest dev
   commit (compared against the running build's git sha). */
let mpVer = '', mpVerSha = null, mpUpd, mpUpdAnchor, mpUpdLast, mpAdmin = false;

function mpVerBadge() {
    const el = document.getElementById('mpver');
    if (!el) return;
    el.onclick = e => { e.preventDefault(); mpUpdOpen(el); };
    if (!mpVer) return;
    el.textContent = 'v' + mpVer;
    if (mpVerSha) {
        const s = document.createElement('span');
        s.textContent = ' ' + mpVerSha;
        s.style.opacity = '.7';
        el.appendChild(s);
    }
}

const mpEsc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Anchor the popover to the badge (clamped to the viewport), flipping above
// it when the badge sits low. Re-run whenever the popover's content grows —
// the check result lands async, so the skeleton's height isn't final.
function mpUpdPlace() {
    if (!mpUpd || !mpUpdAnchor || !mpUpd.classList.contains('open')) return;
    mpUpd.style.top = mpUpd.style.left = '';
    const r = mpUpdAnchor.getBoundingClientRect();
    mpUpd.style.left = Math.max(8, Math.min(r.left, innerWidth - mpUpd.offsetWidth - 8)) + 'px';
    if (r.bottom + mpUpd.offsetHeight + 8 > innerHeight) mpUpd.style.top = Math.max(8, r.top - mpUpd.offsetHeight - 6) + 'px';
    else mpUpd.style.top = (r.bottom + 6) + 'px';
}

function mpUpdOpen(anchor) {
    if (!mpUpd) {
        mpUpd = document.createElement('div');
        mpUpd.className = 'mp-upd';
        document.body.appendChild(mpUpd);
        document.addEventListener('click', e => { if (!e.target.closest('.mp-upd,#mpver')) mpUpd.classList.remove('open'); });
        addEventListener('keydown', e => { if (e.key === 'Escape') mpUpd.classList.remove('open'); });
    }
    if (mpUpd.classList.contains('open')) return mpUpd.classList.remove('open');
    mpUpdAnchor = anchor;
    const saved = localStorage.mp_updchan || 'stable';
    mpUpd.innerHTML = '<div class="updh">Check for updates</div>' +
        '<div class="updchans">' +
        ['stable', 'beta', 'nightly'].map(c =>
            `<button${c === saved ? ' class="on"' : ''} onclick="mpUpdCheck('${c}')">${c[0].toUpperCase() + c.slice(1)}</button>`).join('') +
        '</div><div class="updres" id="mpupdres"></div>';
    mpUpd.classList.add('open');
    mpUpdPlace();
    mpUpdCheck(saved);
    // Am I admin? Decides whether the pull/update action is offered.
    fetch('/api/me', { headers: { Authorization: 'Bearer ' + (localStorage.mp_token || '') } })
        .then(r => r.ok ? r.json() : null).then(d => {
            if (d?.admin) { mpAdmin = true; if (mpUpdLast) mpUpdRender(mpUpdLast); }
        }).catch(() => {});
}

function mpUpdRender(d) {
    const res = document.getElementById('mpupdres');
    if (!res) return;
    if (d.error) { res.textContent = d.error; return; }
    const pull = ch => mpAdmin
        ? `<br><button class="act" onclick="mpUpdPull('${ch}')">Pull &amp; update</button>` : '';
    if (d.channel === 'nightly') {
        if (!d.latest) { res.textContent = 'No commits found on dev.'; return; }
        res.innerHTML = `Dev tip: <b>${mpEsc(d.latest.sha)}</b> — ${mpEsc(d.latest.message)}<br>` +
            `<a href="${mpEsc(d.latest.url)}" target="_blank" rel="noopener">View commit</a>` +
            (d.update === true ? '<br><b>New commit available.</b>'
                : d.update === null ? "<br>(running build has no git sha — can't compare)" : '<br>Up to date.') +
            // Nightly can always be synced by an admin (null = sha unknown).
            (d.update !== false ? pull('nightly') : '');
    } else if (d.latest) {
        res.innerHTML = (d.update
            ? `New release available: <b>${mpEsc(d.latest.tag)}</b><br><a href="${mpEsc(d.latest.url)}" target="_blank" rel="noopener">View release</a>`
            : `Up to date — latest ${d.channel} is <b>${mpEsc(d.latest.tag)}</b>`) + (d.update ? pull(d.channel) : '');
    } else {
        res.textContent = `No ${d.channel} releases yet.`;
    }
    mpUpdPlace();
}

function mpUpdCheck(ch) {
    localStorage.mp_updchan = ch;
    for (const b of mpUpd.querySelectorAll('.updchans button'))
        b.classList.toggle('on', b.getAttribute('onclick') === `mpUpdCheck('${ch}')`);
    const res = document.getElementById('mpupdres');
    if (!res) return;
    res.textContent = 'Checking…';
    mpUpdPlace();
    fetch('/api/update?channel=' + ch, { headers: { Authorization: 'Bearer ' + (localStorage.mp_token || '') } })
        .then(r => r.status === 401 ? (location = '/login.html') : r.json())
        .then(d => { if (d) { mpUpdLast = d; mpUpdRender(d); } })
        .catch(() => { res.textContent = 'Update check failed.'; mpUpdPlace(); });
}

// Admin action: fast-forward the checkout to the channel's branch and let the
// server restart itself; poll /api/version until the new build answers.
function mpUpdPull(ch) {
    const res = document.getElementById('mpupdres');
    if (!res) return;
    res.textContent = 'Pulling…';
    fetch('/api/update/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (localStorage.mp_token || '') },
        body: JSON.stringify({ channel: ch }),
    })
        .then(r => r.status === 401 ? (location = '/login.html') : r.json())
        .then(d => {
            if (!d) return;
            if (d.error) { res.textContent = d.error; mpUpdPlace(); return; }
            res.innerHTML = `Updated to <b>${mpEsc(d.sha)}</b> (${mpEsc(d.branch)}) — restarting…`;
            mpUpdPlace();
            const t0 = Date.now();
            const iv = setInterval(() => {
                fetch('/api/version').then(r => r.json()).then(v => {
                    if ((v.sha && v.sha !== mpVerSha) || (!v.sha && Date.now() - t0 > 4000)) {
                        clearInterval(iv);
                        location.reload();
                    } else if (Date.now() - t0 > 20000) {
                        clearInterval(iv);
                        res.textContent = 'Restart pending — reload the page in a moment.';
                    }
                }).catch(() => {});
            }, 1200);
        })
        .catch(() => { res.textContent = 'Update failed.'; });
}

// Right-sidebar profile quick-activate (used by connection page's rail).
function activateProf(id) {
    fetch('/api/profiles/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
    }).then(() => document.querySelectorAll('.rprof').forEach(el =>
        el.classList.toggle('on', el.getAttribute('onclick') === `activateProf(${id})`)));
}

/* Centralized editor: pages keep their #editor markup; this wraps it in a
   modal veil so editing always surfaces as a card — one place to restyle. */
// Scroll an opened editor into view — including a preceding .cvhead title
// panel when it shares the parent, so page titles don't scroll away.
function mpScrollTo(el){
  const p = el.previousElementSibling;
  (p && p.classList.contains('cvhead') ? p : el).scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function mpOpenEditor(mode){
  const ed = document.getElementById('editor'); if (!ed) return;
  if (mode === 'inline') { ed.style.display = 'block'; mpScrollTo(ed); return; }
  if (!document.getElementById('mpveil')) {
    if (!ed._home) { ed._home = ed.parentNode; ed._next = ed.nextSibling; }
    const v = document.createElement('div');
    v.id = 'mpveil'; v.className = 'mp-veil';
    v.addEventListener('click', e => { if (e.target === v) mpCloseEditor(); });
    document.body.appendChild(v);
    v.appendChild(ed);
  }
}
function mpCloseEditor(){
  const v = document.getElementById('mpveil'); if (!v) return;
  const ed = document.getElementById('editor');
  if (ed && ed._home) { ed._home.insertBefore(ed, ed._next || null); }
  v.remove();
}

// Transient "saved" toast — every explicit save flashes this so a write is
// always acknowledged, whether the form stays open or collapses.
function mpFlashSaved(msg = 'Saved') {
    let t = document.getElementById('mpsaved');
    if (!t) {
        t = document.createElement('div');
        t.id = 'mpsaved'; t.className = 'mp-saved';
        document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._t);
    t._t = setTimeout(() => t.classList.remove('show'), 1600);
}

/* Memory-profile picker — the "which profile does this chat follow"
   select + hint shared by the Memories and Stories pages. Renders into
   #smart_mprof / #smart_mprof_hint; the room owner picks from their own
   profiles, everyone else just sees the followed name. */
function renderMprofPicker(rm, memProfiles) {
    const escP = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const followed = (rm?.mem_profiles_id_fk) && (memProfiles.find(x => x.mem_profiles_id_pk === rm.mem_profiles_id_fk)) || null;
    const mprofOpts = (memProfiles || []).map(p => `<option value="${p.mem_profiles_id_pk}">${escP(p.name)}</option>`).join('');
    // Non-owners can't see the owner's profile list — show the followed name only.
    const followedName = followed?.name || rm?.mem_profile_name || null;
    const sel = document.getElementById('smart_mprof');
    sel.innerHTML = rm?.is_owner ? `<option value="0">Disabled</option>` + mprofOpts : `<option>${escP(followedName || 'Disabled')}</option>`;
    sel.value = String(rm?.mem_profiles_id_fk ?? 0);
    document.getElementById('smart_mprof_hint').textContent = rm?.is_owner
        ? (followed ? `This chat follows "${followed.name}" — edit it on the Memory profiles page.`
            : memProfiles.length ? 'Smart memories are off — pick a profile to enable.' : 'No profiles yet — create one on the Memory profiles page.')
        : (followedName ? `This chat follows "${followedName}". ` : 'Smart memories are off. ') + 'Only the room owner can change the memory profile.';
    sel.disabled = !rm?.is_owner;
}

/* Sidebar picker row — the single place this markup is built. All settings
   pages render .rprof rows through here so shape changes happen once.
     name/meta/img/btns are raw HTML (escape dynamic text at the call site);
     onclick is a JS call string; sel = the one selected state (accent). */
function rprofRow({ name, meta = '', img = '', sel = false, onclick = '', btns = '' }) {
    return `<div class="rprof${sel ? ' sel' : ''}"${onclick ? ` onclick="${onclick}"` : ''}>${img}` +
        `<div class="txt"><div class="n">${name}</div>${meta ? `<div class="m">${meta}</div>` : ''}</div>` +
        `${btns ? `<div class="btns" onclick="event.stopPropagation()">${btns}</div>` : ''}</div>`;
}

/* fillSel — the scope-picker <select> fill used by the header card's
   controls row and .hd-select headings (room/book/character selects):
   optional placeholder option
   (value 0), then one option per {id,name} item, selId marked selected.
   Names are escaped here — pass decorated text (e.g. a ★ suffix) plain. */
function fillSel(el, items, selId, ph) {
    const e = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    document.getElementById(el).innerHTML =
        (ph ? `<option value="0">${ph}</option>` : '') +
        (items || []).map(i => `<option value="${i.id}"${i.id === selId ? ' selected' : ''}>${e(i.name)}</option>`).join('');
}

/* initHead — the one place every page's header card is assembled. Its shape
   is fixed and follows Stories' header, top to bottom:
     row 1  .hd-top   page title (h2) + the page-level "+ New X" action
     row 2  .tabs     mode/kind pills (optional)
     row 3  .hd-bar   the dropdown (select, optional), the picked item's
                      actions, then controls (scope selects, toggles)
   Empty rows collapse. Pages put an empty <div id="pagehead"></div> and call
   initHead(root,{...}).
     title:   page title                          (every page)
     tabs:    [{id?,label,on?,onclick}]           pill row
     select:  {id,onchange}                       dropdown (row 3)
     newBtn:  {id?,label,onclick}                 page-level "+ New X" (row 1)
     actions: [{id?,label,cls?,hidden?,onclick}]  picked-item buttons (row 3)
     barHtml: raw html                            controls (row 3) */
function initHead(root, { title = '', tabs = [], select = null, actions = [], newBtn = null, barHtml = '' } = {}) {
    const btn = b => `<button class="${b.cls || ''}"${b.id ? ` id="${b.id}"` : ''}${b.hidden ? ' style="display:none"' : ''} onclick="${b.onclick}">${b.label}</button>`;
    root.innerHTML = '<div class="cvhead">'
        + `<div class="hd-top">${title ? `<h2>${title}</h2>` : ''}${newBtn ? `<span class="cvbtns"><button class="act"${newBtn.id ? ` id="${newBtn.id}"` : ''} onclick="${newBtn.onclick}">${newBtn.label}</button></span>` : ''}</div>`
        + (tabs.length ? '<div class="tabs hd-tabs">' + tabs.map(t =>
            `<button class="tab${t.on ? ' on' : ''}"${t.id ? ` id="${t.id}"` : ''} onclick="${t.onclick}">${t.label}</button>`).join('') + '</div>' : '')
        + `<div class="hd-bar">${select ? `<select id="${select.id}" class="hd-select" onchange="${select.onchange}"></select>` : ''}${actions.map(btn).join('')}${barHtml}</div>`
        + '</div>';
}

/* Sidebar skeleton — the single place #rsidebar's structure exists. Pages
   declare an empty <aside id="rsidebar"></aside> and call initSidebar({...});
   identical layout/size everywhere, only the data differs.
     tabs:     [{id?,label,onclick?,on?}]  optional kind bar at top —
                                    omit when a page's mode is a single
                                    toggle (use head:) rather than kinds
     head:     html string rendered between the tab bar and sections
     sections: [{id,title?,wrap?}]   h3 title + <div id> list, always wrapped
                                    in .sec (id = wrap, else auto w_<id>) —
                                    the unit the mobile sub-tab row toggles
     buttons:  [{label,onclick,cls?}] full-width actions under the list
     footer:   html string for the trailing <small> caption */
function initSidebar({ tabs = [], sections = [], buttons = [], footer = '', head = '' } = {}) {
    const sb = document.getElementById('rsidebar'); if (!sb) return;
    sb.innerHTML =
        (tabs.length ? `<div class="tabs">${tabs.map(t => `<button class="tab${t.on ? ' on' : ''}"${t.id ? ` id="${t.id}"` : ''}${t.onclick ? ` onclick="${t.onclick}"` : ''}>${t.label}</button>`).join('')}</div>` : '') +
        head +
        sections.map(s => `<div class="sec" id="${s.wrap || `w_${s.id}`}">${s.title ? `<h3>${s.title}</h3>` : ''}<div id="${s.id}"></div></div>`).join('') +
        buttons.map(b => `<button${b.id ? ` id="${b.id}"` : ''} class="${b.cls || 'act'}" onclick="${b.onclick}">${b.label}</button>`).join('') +
        (footer ? `<small>${footer}</small>` : '');
}

/* Dirty-form guard — issue #168. initEdHeads marks each editor's container
   [data-dirty] (the .edhead's parent is the form); any input/change inside
   sets the flag, the injected Save/Cancel clears it, and removing the form
   subtree clears it (tab switches, sidebar picks, re-rendered lists).
   beforeunload covers nav links, drawer picks, tab close and refresh —
   every page is a full document. Forms without an .edhead (the character
   wizard) opt in by putting data-dirty on their root and calling
   clearDirty() on their own cancel path. */
let formDirty = false;
const clearDirty = () => { formDirty = false; };
document.addEventListener('input', e => { if (e.target.closest('[data-dirty]')) formDirty = true; });
document.addEventListener('change', e => { if (e.target.closest('[data-dirty]')) formDirty = true; });
new MutationObserver(muts => {
    if (!formDirty) return;
    for (const m of muts) for (const n of m.removedNodes)
        if (n.nodeType === 1 && (n.matches?.('[data-dirty]') || n.querySelector?.('[data-dirty]'))) return clearDirty();
}).observe(document.body, { childList: true, subtree: true });
window.addEventListener('beforeunload', e => { if (formDirty) { e.preventDefault(); e.returnValue = ''; } });

/* Editor form header — every editor's first child is
   <div class="edhead" data-save="fnName" data-cancel="fnName"><h3 id="…">…</h3></div>
   and this injects the shared [Cancel][Save] pair wired to those globals.
   Call initEdHeads(root) again after adding form markup dynamically.
   Cancel convention: editing → reset fields to the loaded item; new → discard. */
function initEdHeads(root = document) {
    root.querySelectorAll('.edhead[data-save]:not([data-wired])').forEach(h => {
        h.dataset.wired = '1';
        h.parentElement?.setAttribute('data-dirty', '1');
        const bar = document.createElement('span'); bar.className = 'edbtns';
        for (const [fn, label, cls] of [[h.dataset.cancel, 'Cancel', 'sec'], [h.dataset.save, 'Save', 'act']]) {
            const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls;
            b.onclick = () => { window[fn]?.(); clearDirty(); }; bar.appendChild(b);
        }
        h.appendChild(bar);
    });
}
initEdHeads();

/* Accordion — wraps each <h4> inside `panel` (plus the siblings up to the
   next h4) into an .acc collapsible section; open sections persist under
   `key` in localStorage, or default to `openDefault` titles on first use.
   setupAcc(document.getElementById('profpanel'), 'mp_mem_acc') */
function setupAcc(panel, key, openDefault = []) {
    if (!panel) return;
    const escAcc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const stored = localStorage[key];
    let openSet = null; try { openSet = stored == null ? null : new Set(JSON.parse(stored)); } catch { }
    if (!openSet) openSet = new Set(openDefault);
    const saveAcc = () => { localStorage[key] = JSON.stringify([...panel.querySelectorAll('.acc-h.open')].map(h => h.dataset.acc)); };
    for (const h of [...panel.querySelectorAll('h4')]) {
        const wrap = document.createElement('div'); wrap.className = 'acc';
        const header = document.createElement('div'); header.className = 'acc-h';
        header.dataset.acc = h.textContent.trim();
        const title = document.createElement('div'); title.className = 'acc-t';
        title.innerHTML = escAcc(h.textContent);
        const arrow = document.createElement('span'); arrow.className = 'arrow'; arrow.textContent = '▸';
        header.append(title, arrow);
        const body = document.createElement('div'); body.className = 'acc-b';
        const toMove = []; let node = h.nextSibling;
        while (node && !(node.nodeType === 1 && node.tagName === 'H4')) { toMove.push(node); node = node.nextSibling; }
        h.parentNode.insertBefore(wrap, h);
        wrap.appendChild(header); wrap.appendChild(body);
        for (const n of toMove) body.appendChild(n);
        // An intro hint right after the h4 belongs on the header line.
        if (body.firstElementChild?.classList.contains('hint')) title.append(body.firstElementChild);
        // Sections where every control is disabled are placeholders — tag
        // the wrap so they can be dimmed (they live in the tbi panel).
        if (!body.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])'))
            wrap.classList.add('acc-ph');
        h.remove();
        if (openSet.has(header.dataset.acc)) { header.classList.add('open'); body.classList.add('open'); }
        header.onclick = () => { header.classList.toggle('open'); body.classList.toggle('open'); saveAcc(); };
    }
}

/* In-place edit helpers — preserve unsaved input across a list re-render:
   const d = draftFields(['a','b']); list.innerHTML = …; fillFields(d);
   Keyed by element id; checkboxes round-trip via .checked. */
function draftFields(ids) {
    const d = {};
    for (const i of ids) { const el = document.getElementById(i); if (el) d[i] = el.type === 'checkbox' ? el.checked : el.value; }
    return Object.keys(d).length ? d : null;
}
function fillFields(d) {
    for (const [i, v] of Object.entries(d || {})) { const el = document.getElementById(i); if (!el) continue; if (el.type === 'checkbox') el.checked = !!v; else el.value = v; }
}

/* trigList('a,b,c') -> 'a, b, c' — memory_triggers stores a bare
   comma-joined string; always render it through this. */
function trigList(s) { return (s || '').split(',').join(', '); }

/* PWA install — registering the (no-op) service worker is what makes the
   site installable, which is what the home-screen app badge requires.
   The worker intercepts nothing, so deploys are never shadowed by a cache. */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { });
