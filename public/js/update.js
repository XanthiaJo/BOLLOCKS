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

// Boot the badge — layout.js's nav (with #mpver) is already in the DOM by
// the time this sibling script parses.
fetch('/api/version').then(r => r.json()).then(d => {
    mpVer = d.version || '';
    mpVerSha = d.sha || null;
    mpVerBadge();
}).catch(() => {});
