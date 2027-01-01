// Info page — read-only server status + project links. Data comes from
// GET /api/sysinfo (admin-gated); the Links panel renders regardless.
initHead($('pagehead'), { title: 'Info' });

const fmtB = n => n == null ? '—'
    : n < 1048576 ? `${(n / 1024).toFixed(1)} KB`
    : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB`
    : `${(n / 1073741824).toFixed(2)} GB`;
const fmtUp = s => {
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
const row = (l, v, sub) => `<div class="row"><span class="lbl">${esc(l)}</span>${sub ? `<span class="hint">${esc(sub)}</span>` : ''}<span class="mono">${esc(v)}</span></div>`;

(async () => {
    const d = await get('sysinfo');
    const stat = document.getElementById('stat');
    if (d?.error) {
        stat.innerHTML = `<div class="panel"><p class="cap">Server status is admin-only — the links below work for everyone.</p></div>`;
    } else {
        // The disk bar shows the app's share of the whole drive (usually a
        // sliver) — a usage-% bar reads as "the app is eating my disk".
        const share = d.disk ? Math.min(100, 100 * d.sizes.data / d.disk.total) : 0;
        const shareTxt = share < 0.1 ? 'under 0.1%' : `${share < 1 ? share.toFixed(1) : Math.round(share)}%`;
        stat.innerHTML = `<div class="panel settings"><h4>Server</h4>`
            + row('Version', d.sha ? `v${d.version} · ${d.sha.slice(0, 7)}` : `v${d.version}`)
            + row('Uptime', fmtUp(d.uptime))
            + row('Runtime', `Node ${d.node} · ${d.platform}`)
            + row('Process memory', fmtB(d.rss), 'resident set of the bollocks process')
            + `<h4>Storage</h4>`
            + row('Data folder', fmtB(d.sizes.data), 'everything BOLLOCKS stores on this device')
            + row('Database', fmtB(d.sizes.db), 'data/app.db — the largest piece of it')
            + row('Chat images', fmtB(d.sizes.msgimg), 'data/msgimg')
            + (d.disk ? row('Free space', fmtB(d.disk.free), `left on this device's ${fmtB(d.disk.total)} drive — free space, not used by BOLLOCKS`)
                + `<div class="dbar" title="BOLLOCKS uses ${shareTxt} of the drive"><i id="dbar"></i></div>`
                : '')
            + (d.hostMem ? row('Host memory', `${fmtB(d.hostMem.total - d.hostMem.free)} of ${fmtB(d.hostMem.total)}`, 'used on the machine the server runs on') : '')
            + `<h4>Data</h4>`
            + Object.entries(d.counts).map(([k, n]) => row(k[0].toUpperCase() + k.slice(1), String(n))).join('')
            + `</div>`;
        // Min 2px so a sliver still shows; no style= attrs — style-contract.
        if (d.disk) $('dbar').style.width = `max(2px, ${share}%)`;
        setupAcc(stat.querySelector('.panel'), 'info', ['Server', 'Storage', 'Data'], { ph: false });
    }

    const repo = d?.repo || 'XanthiaJo/BOLLOCKS';
    const gh = `https://github.com/${repo}`;
    document.getElementById('links').innerHTML = [
        ['Source on GitHub', gh, 'code, issues and pull requests'],
        ['User guide', 'https://bollocks.structuredchaos.dev/', 'guides and documentation'],
        ['Releases', `${gh}/releases`, 'stable builds + Android APKs'],
    ].map(([n, h, m]) => `<a class="rprof" href="${h}" target="_blank" rel="noopener"><div class="txt"><div class="n">${n}</div><div class="m">${m}</div></div></a>`).join('');
    setupAcc($('linkpanel'), 'mp_info_acc_links', ['Links'], { ph: false });
})();
