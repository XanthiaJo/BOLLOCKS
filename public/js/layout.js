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
        ['Settings', '/settings.html'],
    ];
    // Settings sections — every settings page renders these as the header
    // card's section-tab row via initHead nav:mpSettingsTabs(); 'Admin' is
    // appended for admins only once /api/me answers.
    // [label, href, index-page blurb, admin-only] — the same list drives
    // the header tab row (mpSettingsTabs, admin entries deferred until
    // /api/me confirms) and the Overview index page (mpSettingsIndex).
    const SETTINGS = [
        ['Overview', '/settings.html'],
        ['Connections', '/connection.html', 'API connection profiles — endpoints, models, keys, groups'],
        ['Memory profiles', '/memsettings.html', 'Extraction cadence, budgets, prompts and model picks for smart memory'],
        ['Chat profiles', '/chatsettings.html', 'Spontaneous-speech and other chat-behavior presets'],
        ['Tools', '/tools.html', 'Function tools + the connections that may call them, web_search backends, chat-image vision bindings'],
        ['TLDR', '/tldr.html', 'Catch-up recaps — a connection and a length per room'],
        ['Admin', '/admin.html', 'User management — create, rename, reset passwords, promote, delete', 1],
    ];
    const here = location.pathname === '/index.html' ? '/' : location.pathname;
    const settingsHere = SETTINGS.some(([, h]) => h === here) || here === '/admin.html';
    // Settings pages render these as the header card's section-tab row
    // (initHead nav:) — 'Admin' joins the row for admins once /api/me answers.
    window.mpSettingsTabs = () => SETTINGS.filter(s => !s[3]).map(([label, href]) => ({ label, href, on: href === here }));
    // The Overview index page renders the same list (blurbs + admin flag).
    window.mpSettingsIndex = () => SETTINGS;
    // The version badge sits right of the brand name in the nav on every
    // page — tapping it opens the update-check popover.
    const nav = document.createElement('nav');
    nav.innerHTML = '<span class="brand"><span class="brow"><img class="bico" src="/icons/icon-192.png" alt=""><span class="bname">B.O.L.L.O.C.K.S.</span><a class="ver" id="mpver" href="#"></a></span></span>' +
        '<div class="navlinks">' +
        NAV.map(([label, href]) =>
            `<a href="${href}"${(href === here || (href === SETTINGS[0][1] && settingsHere)) ? ' class="on"' : ''}>${label}</a>`).join('') +
        '</div>' +
        '<div class="mp-navmenu" id="mpnavmenu">' +
        NAV.map(([label, href]) =>
            `<a href="${href}"${(href === here || (href === SETTINGS[0][1] && settingsHere)) ? ' class="on"' : ''}>${label}</a>`).join('') +
        '</div>' +
        '<span class="grow"></span>' +
        // App shell menu — only exists when the page runs inside the
        // Android WebView (window.BOLLOCKS bridge): Change server + Reload.
        (window.BOLLOCKS ? '<span class="usermenu">' +
        '<a id="mpappbtn" class="navtoggle" title="App">⚙</a>' +
        '<div class="userdrop" id="mpappdrop">' +
        '<a id="mpappserver" href="#">Change server</a>' +
        '<a id="mpappreload" href="#">Reload</a>' +
        '</div></span>' : '') +
        '<span class="usermenu">' +
        '<a id="mpuserbtn" class="navtoggle" title="Account">👤</a>' +
        '<div class="userdrop" id="mpuserdrop">' +
        '<a href="/profile.html">Profile settings</a><hr>' +
        `<a href="/api/logout" onclick="localStorage.removeItem('mp_token')">Logout</a>` +
        '</div></span>';

    const side = document.getElementById('sidebar');
    const content = document.getElementById('content') || document.body;
    // Mobile: the left sidebar (chat info) is an overlay drawer — dim
    // scrim behind, anchored just under the nav. closeDrawers() is the exit.
    const MOB = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mob')) || 700;
    const mob = () => window.innerWidth <= MOB;
    const scrim = document.createElement('div');
    scrim.className = 'mp-scrim';
    const closeDrawers = () => {
        side?.classList.remove('open');
        scrim.classList.remove('on');
    };
    scrim.onclick = closeDrawers;
    const openDrawer = el => {
        el.style.top = nav.offsetHeight + 'px';
        el.classList.add('open');
        scrim.classList.add('on');
    };
    /* Edge swipe: drag in from the left edge opens the sidebar; dragging it
       back to the edge closes it. Edge opens ignore touches starting in text
       fields. Horizontal-only — vertical scroll is untouched. */
    let tx = 0, ty = 0, swipe = null;
    document.addEventListener('touchstart', e => {
        if (!mob() || !side) { swipe = null; return; }
        const t = e.touches[0]; tx = t.clientX; ty = t.clientY;
        const inField = !!e.target.closest('input,textarea,select');
        if (tx <= 20 && !inField) swipe = 'open';
        else if (side.classList.contains('open') && e.target.closest('#sidebar')) swipe = 'close';
        else swipe = null;
    }, { passive: true });
    document.addEventListener('touchend', e => {
        if (!swipe) return;
        const t = e.changedTouches[0], dx = t.clientX - tx, dy = t.clientY - ty;
        const act = swipe; swipe = null;
        if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        if (act === 'open' && dx > 0) openDrawer(side);
        else if (act === 'close' && dx < 0) closeDrawers();
    }, { passive: true });
    // The sidebar toggle lives in the page's .cvhead beside the title — the
    // drawer opens from the header of the thing it lists. Pages without a
    // .cvhead fall back to the nav cluster.
    if (side) {
        const b = document.createElement('a');
        b.className = 'navtoggle';
        b.textContent = '💬';
        b.title = 'Toggle chat list';
        b.onclick = () => {
            if (!mob()) { side.classList.toggle('hide'); return; }
            if (side.classList.contains('open')) return closeDrawers();
            openDrawer(side);
        };
        const cvh = content.querySelector('.cvhead');
        if (cvh) cvh.prepend(b); else nav.querySelector('.usermenu').before(b);
    }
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
    document.body.prepend(nav, shell);
    document.body.appendChild(scrim);
    addEventListener('resize', () => { if (!mob()) { closeDrawers(); navmenu.classList.remove('open'); } });
    addEventListener('keydown', e => { if (e.key === 'Escape') { closeDrawers(); navmenu.classList.remove('open'); } });
    const ubtn = document.getElementById('mpuserbtn');
    const udrop = document.getElementById('mpuserdrop');
    ubtn.onclick = e => { e.stopPropagation(); udrop.classList.toggle('open'); };
    document.addEventListener('click', e => { if (!e.target.closest('.usermenu')) udrop.classList.remove('open'); });
    const abtn = document.getElementById('mpappbtn');
    if (abtn) {
        const adrop = document.getElementById('mpappdrop');
        abtn.onclick = e => { e.stopPropagation(); adrop.classList.toggle('open'); };
        document.addEventListener('click', e => { if (!e.target.closest('#mpappbtn')) adrop.classList.remove('open'); });
        document.getElementById('mpappserver').onclick = e => { e.preventDefault(); window.BOLLOCKS.changeServer(); };
        document.getElementById('mpappreload').onclick = e => { e.preventDefault(); window.BOLLOCKS.reload(); };
    }
    // Admins get the server-policy section tabs on settings pages (they live
    // in the header card's section row — appended once /api/me confirms).
    fetch('/api/me', { headers: { Authorization: 'Bearer ' + (localStorage.mp_token || '') } })
        .then(r => r.ok ? r.json() : null).then(d => {
            if (d?.admin) {
                document.querySelector('.hd-tabs[data-pages]')?.insertAdjacentHTML('beforeend',
                    SETTINGS.filter(s => s[3])
                        .map(([label, href]) => `<a class="tab${here === href ? ' on' : ''}" href="${href}">${label}</a>`).join(''));
                // …and the matching index rows on the Overview page.
                document.getElementById('links')?.insertAdjacentHTML('beforeend',
                    SETTINGS.filter(s => s[3])
                        .map(([label, href, desc]) => `<a class="rprof" href="${href}"><div class="txt"><div class="n">${label}</div><div class="m">${desc}</div></div></a>`).join(''));
            }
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
        ['stable', 'beta', 'nightly', 'branch', 'apk'].map(c =>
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
    if (d.chan === 'apk') {
        // Client APK — the release asset, checked against the shell's own
        // versionName when running inside the Android app. In a plain
        // browser the same asset is just a sideload download.
        const c = d.apk?.client;
        const ver = typeof window.BOLLOCKS?.apkVersion === 'function' ? window.BOLLOCKS.apkVersion() : null;
        let h = ver ? `Installed app: <b>v${mpEsc(ver)}</b><br>` : '';
        if (!d.latest || !c) h += `No client APK on the latest ${mpEsc(d.channel)} release.`;
        else {
            h += `Latest: <b>${mpEsc(d.latest.tag)}</b> — ${mpEsc(c.name)}<br>`;
            if (ver && typeof window.BOLLOCKS?.updateApk === 'function' && d.apkUpdate === true)
                h += `<button class="act" onclick="BOLLOCKS.updateApk('${mpEsc(c.url)}')">Update this app → ${mpEsc(d.latest.tag)}</button><br>`;
            else if (ver && d.apkUpdate === false)
                h += 'Up to date.<br>';
            h += `<a href="${mpEsc(c.url)}">Download APK</a>` + (ver ? '' : ' — install on your Android device');
        }
        res.innerHTML = h; mpUpdPlace(); return;
    }
    const pull = (ch, br) => mpAdmin
        ? `<br><button class="act" onclick="mpUpdPull('${ch}'${br ? `,'${mpEsc(br)}'` : ''})">Pull &amp; update</button>` : '';
    if (d.channel === 'branch') {
        const sel = `<br><select onchange="mpUpdCheck('branch',this.value)">` +
            `<option value="">— pick a branch —</option>` +
            (d.branches || []).map(n => `<option${n === d.branch ? ' selected' : ''}>${mpEsc(n)}</option>`).join('') +
            '</select>';
        if (!d.branch) { res.innerHTML = 'Track a specific origin branch:' + sel; mpUpdPlace(); return; }
        if (!d.latest) { res.innerHTML = `No commits found on ${mpEsc(d.branch)}.` + sel; mpUpdPlace(); return; }
        res.innerHTML = sel +
            `<br>${mpEsc(d.branch)} tip: <b>${mpEsc(d.latest.sha)}</b> — ${mpEsc(d.latest.message)}<br>` +
            `<a href="${mpEsc(d.latest.url)}" target="_blank" rel="noopener">View commit</a>` +
            (d.update === true ? '<br><b>New commit available.</b>'
                : d.update === null ? "<br>(running build has no git sha — can't compare)" : '<br>Up to date.') +
            (d.update !== false ? pull('branch', d.branch) : '');
        mpUpdPlace(); return;
    }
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
        // Running inside the Android shell: when this build is older than
        // the release and it ships a client APK, offer the in-app install.
        // (The install itself is refused if the asset was built by a
        // different signing key — the installer says so plainly.)
        if (d.apkUpdate === true && d.apk?.client && typeof window.BOLLOCKS?.updateApk === 'function')
            res.innerHTML += `<br><button class="act" onclick="BOLLOCKS.updateApk('${mpEsc(d.apk.client.url)}')">Update this app → ${mpEsc(d.latest.tag)}</button>`;
    } else {
        res.textContent = `No ${d.channel} releases yet.`;
    }
    mpUpdPlace();
}

function mpUpdCheck(ch, branch) {
    localStorage.mp_updchan = ch;
    for (const b of mpUpd.querySelectorAll('.updchans button'))
        b.classList.toggle('on', b.getAttribute('onclick') === `mpUpdCheck('${ch}')`);
    const res = document.getElementById('mpupdres');
    if (!res) return;
    res.textContent = 'Checking…';
    mpUpdPlace();
    // Inside the Android shell, report the APK's own version so the check
    // can flag an app update independently of the server's.
    const apkV = typeof window.BOLLOCKS?.apkVersion === 'function' ? window.BOLLOCKS.apkVersion() : null;
    fetch('/api/update?channel=' + (ch === 'apk' ? 'stable' : ch) + (branch ? '&branch=' + encodeURIComponent(branch) : '')
        + (apkV ? '&apk=' + encodeURIComponent(apkV) : ''),
        { headers: { Authorization: 'Bearer ' + (localStorage.mp_token || '') } })
        .then(r => r.status === 401 ? (location = '/login.html') : r.json())
        .then(d => { if (d) { d.chan = ch; mpUpdLast = d; mpUpdRender(d); } })
        .catch(() => { res.textContent = 'Update check failed.'; mpUpdPlace(); });
}

// Admin action: fast-forward the checkout to the channel's branch and let the
// server restart itself; poll /api/version until the new build answers.
function mpUpdPull(ch, branch) {
    const res = document.getElementById('mpupdres');
    if (!res) return;
    res.textContent = 'Pulling…';
    fetch('/api/update/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (localStorage.mp_token || '') },
        body: JSON.stringify({ channel: ch, branch }),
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
function mpOpenEditor(mode){
  const ed = document.getElementById('editor'); if (!ed) return;
  if (mode === 'inline') { ed.hidden = false; return; }
  ed.hidden = false;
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
  if (ed && ed._home) { ed._home.insertBefore(ed, ed._next || null); ed.hidden = true; }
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
   Names are escaped here — pass decorated text (e.g. a ★ suffix) plain.
   An item may carry `grp` — consecutive same-`grp` items render as an
   `<optgroup>` (connection profiles). */
function fillSel(el, items, selId, ph) {
    const e = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    // Items may carry grp — consecutive same-grp runs wrap in <optgroup>;
    // the caller pre-sorts so each group's members are contiguous.
    let html = ph ? `<option value="0">${ph}</option>` : '', grp = null;
    for (const i of items || []) {
        if (i.grp && i.grp !== grp) { if (grp) html += '</optgroup>'; html += `<optgroup label="${e(i.grp)}">`; grp = i.grp; }
        else if (!i.grp && grp) { html += '</optgroup>'; grp = null; }
        html += `<option value="${i.id}"${i.id === selId ? ' selected' : ''}>${e(i.name)}</option>`;
    }
    if (grp) html += '</optgroup>';
    document.getElementById(el).innerHTML = html;
}

/* initHead — the one place every page's header card is assembled. Its shape
   is fixed and follows Stories' header, top to bottom:
     row 1  .hd-top   page title (h2) + the page-level "+ New X" action
     row 2  .tabs     section tabs — cross-page links (settings pages only,
                      via nav:mpSettingsTabs()); marked data-pages so the
                      Admin tab can join after /api/me resolves
     row 3  .tabs     mode/kind pills (optional)
     row 4  .hd-bar   the dropdown (select, optional), the picked item's
                      actions, then controls (scope selects, toggles)
   Empty rows collapse. Pages put an empty <div id="pagehead"></div> and call
   initHead(root,{...}).
     title:   page title                          (every page)
     nav:     [{label,href,on?}]                  section tabs (settings pages)
     tabs:    [{id?,label,on?,onclick}]           pill row
     select:  {id,onchange}                       dropdown (row 4)
     newBtn:  {id?,label,onclick}                 page-level "+ New X" (row 1)
     actions: [{id?,label,cls?,hidden?,onclick}]  picked-item buttons (row 4)
     barHtml: raw html                            controls (row 4) */
function initHead(root, { title = '', nav = [], tabs = [], select = null, actions = [], newBtn = null, barHtml = '' } = {}) {
    const btn = b => `<button class="${b.cls || ''}"${b.id ? ` id="${b.id}"` : ''}${b.hidden ? ' hidden' : ''} onclick="${b.onclick}">${b.label}</button>`;
    const tab = t => t.href
        ? `<a class="tab${t.on ? ' on' : ''}" href="${t.href}">${t.label}</a>`
        : `<button class="tab${t.on ? ' on' : ''}"${t.id ? ` id="${t.id}"` : ''} onclick="${t.onclick}">${t.label}</button>`;
    root.innerHTML = '<div class="cvhead">'
        + `<div class="hd-top">${title ? `<h2>${title}</h2>` : ''}${newBtn ? `<span class="cvbtns"><button class="act"${newBtn.id ? ` id="${newBtn.id}"` : ''} onclick="${newBtn.onclick}">${newBtn.label}</button></span>` : ''}</div>`
        + (nav.length ? `<div class="tabs hd-tabs" data-pages>${nav.map(tab).join('')}</div>` : '')
        + (tabs.length ? '<div class="tabs hd-tabs">' + tabs.map(tab).join('') + '</div>' : '')
        + `<div class="hd-bar">${select ? `<select id="${select.id}" class="hd-select" onchange="${select.onchange}"></select>` : ''}${actions.map(btn).join('')}${barHtml}</div>`
        + '</div>';
}

/* Chat info skeleton — the chat page's left sidebar (#sidebar) holds the
   Members / Options / Debug panel: a tab bar, then one wrapped section per
   panel. (The room picker lives in the header card — see initHead.)
     tabs:     [{id?,label,onclick?,on?}]  kind bar
     head:     html string between the tab bar and sections
     sections: [{id,title?,wrap?}]         h3 title + <div id> list, always wrapped in .sec
     buttons:  [{label,onclick,cls?}]      full-width actions under the list
     footer:   html string for the trailing <small> caption */
function initSidebar({ tabs = [], sections = [], buttons = [], footer = '', head = '' } = {}) {
    const sb = document.getElementById('sidebar'); if (!sb) return;
    sb.insertAdjacentHTML('beforeend',
        (tabs.length ? `<div class="tabs">${tabs.map(t => `<button class="tab${t.on ? ' on' : ''}"${t.id ? ` id="${t.id}"` : ''}${t.onclick ? ` onclick="${t.onclick}"` : ''}>${t.label}</button>`).join('')}</div>` : '') +
        head +
        sections.map(s => `<div class="sec" id="${s.wrap || `w_${s.id}`}">${s.title ? `<h3>${s.title}</h3>` : ''}<div id="${s.id}"></div></div>`).join('') +
        buttons.map(b => `<button${b.id ? ` id="${b.id}"` : ''} class="${b.cls || 'act'}" onclick="${b.onclick}">${b.label}</button>`).join('') +
        (footer ? `<small>${footer}</small>` : ''));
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
   Cancel convention: editing → reset fields to the loaded item; new → discard.

   data-edlock (settings-page editors): the form opens as a locked view —
   fields disabled, the bar is [Edit]; Edit swaps the bar to
   [Cancel][Save] and unlocks. "Did I change anything" is then
   unambiguous — fields only take input in edit mode. Pages call
   edSetEditing(el, on) when a flow opens the form already editing
   (new-item drafts) or returns it to view (existing item loaded). */
function initEdHeads(root = document) {
    root.querySelectorAll('.edhead[data-save]:not([data-wired])').forEach(h => {
        h.dataset.wired = '1';
        const form = h.parentElement;
        form?.setAttribute('data-dirty', '1');
        const bar = document.createElement('span'); bar.className = 'edbtns';
        const mk = (label, cls, onclick) => {
            const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls;
            b.onclick = onclick; bar.appendChild(b); return b;
        };
        const canBtn = mk('Cancel', 'sec', () => { window[h.dataset.cancel]?.(); clearDirty(); });
        const savBtn = mk('Save', 'act', () => { window[h.dataset.save]?.(); clearDirty(); });
        if (h.hasAttribute('data-edlock')) {
            let setEditing;
            const editBtn = mk('Edit', 'act', () => setEditing(true));
            setEditing = on => {
                editBtn.hidden = on;
                canBtn.hidden = !on;
                savBtn.hidden = !on;
                // Locked fields carry data-edlock so repeated locks and
                // re-rendered fields stay correct; fields the page itself
                // disabled (.ph vestiges) are never flagged, never unlocked.
                if (on) form?.querySelectorAll('[data-edlock]')
                    .forEach(el => { el.disabled = false; el.removeAttribute('data-edlock'); });
                else form?.querySelectorAll('input,select,textarea,button')
                    .forEach(el => { if (!el.closest('.edbtns') && !el.disabled) { el.disabled = true; el.setAttribute('data-edlock', '1'); } });
                form?.classList.toggle('edview', !on);
            };
            h.__edSetEditing = setEditing;
            setEditing(false);
        }
        h.appendChild(bar);
    });
}
// Flip a data-edlock editor between view and edit — pass its form panel,
// the .edhead, or a container holding one.
function edSetEditing(el, on) {
    const h = el?.closest?.('.edhead[data-wired]') || el?.querySelector?.('.edhead[data-wired]');
    h?.__edSetEditing?.(on);
}
initEdHeads();

/* Accordion — wraps each <h4> inside `panel` (plus the siblings up to the
   next h4) into an .acc collapsible section; open sections persist under
   `key` in localStorage, or default to `openDefault` titles on first use.
   setupAcc(document.getElementById('profpanel'), 'mp_mem_acc') */
function setupAcc(panel, key, openDefault = [], { ph = true } = {}) {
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
        // ph:false opts out for read-only sections (lists, not forms).
        if (ph && !body.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])'))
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
