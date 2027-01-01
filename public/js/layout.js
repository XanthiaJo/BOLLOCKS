/* Shared shell: top nav + left sidebar + content.
   Page convention:
     <link rel="stylesheet" href="layout.css">
     <aside id="sidebar">…optional…</aside>
     <div id="content">…main…</div>
     <script src="layout.js"></script>
*/
/* Shared page helpers — every page loads layout.js first, so these are
   window props (not consts — a page-level `const esc` would collide with
   a lexical decl; a window prop just gets shadowed, harmlessly). They go
   FIRST: the IIFE below uses them too, and an unassigned window.get takes
   the whole script down with it. */
window.H = () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + (localStorage.mp_token || '') });
window.api = (p, b, method = 'POST') => fetch(`/api/${p}`, {
    method, headers: H(),
    ...(method === 'POST' ? { body: JSON.stringify(b || {}) } : {}),
}).then(r => r.status === 401 ? location = '/login.html' : r.json());
window.get = p => fetch(`/api/${p}`, { headers: H() }).then(r => r.status === 401 ? location = '/login.html' : r.json());
window.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
window.$ = id => document.getElementById(id); // pages used to re-declare this per file — two relied on load order
window.fileToB64 = f => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(f); });
// Form readers: a blank field means "use the default" — a typed 0 is a
// real value (min clamps it where the field declares one). id or element.
window.numIn = (id, def, min) => {
    const v = (typeof id === 'string' ? $(id) : id)?.value;
    if (v === '' || v == null) return def;
    const n = Number(v);
    return min !== undefined ? Math.max(min, n) : n;
};
// <option> list for an api-profiles select — none-label row first, sel
// marks the current pick, search-backend conns filtered unless noSearch:false.
window.connOpts = (profiles, { none = '— none —', noneVal = '', sel = 0, noSearch = true } = {}) =>
    `<option value="${noneVal}">${esc(none)}</option>` +
    (profiles || []).filter(p => !noSearch || p.kind !== 'search')
        .map(p => `<option value="${p.id}"${p.id === sel ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
// Lock a .panel.settings into view mode and hide Edit until an item is
// picked — call after the panel's fields render (they re-wire the heads).
window.edLockView = hasItem => {
    initEdHeads();
    edSetEditing(document.querySelector('.panel.settings'), false);
    const b = [...document.querySelectorAll('.edhead .edbtns button')].find(b => b.textContent === 'Edit');
    if (b) b.hidden = !hasItem;
};
// An append flag is meaningless while its prompt box is blank (blank runs
// the built-in) — pairs of [textareaId, checkboxId] disable until text lands.
window.syncAppendBoxes = pairs => {
    for (const [ta, cb] of pairs) { const t = $(ta), c = $(cb); if (t && c) c.disabled = !t.value.trim(); }
};

/* Theme — per-device via localStorage.mp_theme ('' = default dark).
   A theme is a html[data-theme="name"]{--token:…} override block in
   layout.css; adding one = new block + a THEMES entry here. Applied
   before the body renders so there's no flash of the default palette. */
const THEMES = { '': 'Dark (default)', 'light': 'Light', 'moss': 'Moss' };
// A stale name (a theme that no longer ships) falls back to the default.
if (localStorage.mp_theme && !(localStorage.mp_theme in THEMES)) delete localStorage.mp_theme;
document.documentElement.dataset.theme = localStorage.mp_theme || '';
function setTheme(name) {
    if (name) localStorage.mp_theme = name; else delete localStorage.mp_theme;
    document.documentElement.dataset.theme = name || '';
}
(() => {
    // Settings sections — the same list drives the Settings nav group
    // and breadcrumb crumbs (mpCrumbs); 'Admin' entries join for admins
    // once /api/me answers. [label, href, blurb, admin-only]
    const SETTINGS = [
        ['Connections', '/connection.html', 'API connection profiles — endpoints, models, keys, groups'],
        ['Budgets', '/budgets.html', 'Token budgets — chat reply caps + thinking, prompt layout, memory injection + extraction spend'],
        ['Tools', '/tools.html', 'Function tools + the connections that may call them, web_search backends, chat-image vision bindings'],
        ['Info', '/info.html', 'Server status — version, storage, data sizes, project links', 1],
        ['Admin', '/admin.html', 'User management — create, rename, reset passwords, promote, delete', 1],
    ];
    // Top nav — [label, href] leaves and [label, children] groups; a group
    // opens as a click dropdown, its label underlines when a child is the
    // current page. Children are [label, href(, …)] — rows may carry extra
    // data (SETTINGS' blurb/admin flag).
    const NAV = [
        ['Chat', [
            ['Chat', '/'],
            ['Chat settings', '/chat.html'],
            ['Idle chat', '/chatsettings.html'],
            ['TLDR', '/tldr.html'],
        ]],
        ['Cast', [
            ['Characters', '/characters.html'],
            ['Agents', '/agents.html'],
        ]],
        ['Library', [
            ['Memories', '/memories.html'],
            ['Profiles', '/memsettings.html'],
            ['Stories', '/stories.html'],
            ['World', '/world.html'],
        ]],
        ['Settings', SETTINGS],
    ];
    const here = location.pathname === '/index.html' ? '/' : location.pathname;
    const settingsHere = SETTINGS.some(([, h]) => h === here) || here === '/admin.html';
    // Breadcrumbs — initHead renders 'Group › Page' in place of a bare
    // title; the group segment opens the full child list and the current
    // segment opens a sibling-switcher navdrop. Derived from NAV so top
    // nav and crumbs share one source of hierarchy; leaf pages get a bare
    // current segment, pages outside NAV get nothing (their initHead
    // title still carries them).
    window.mpCrumbs = () => {
        for (const [g, kids] of NAV) {
            if (typeof kids === 'string') { if (kids === here) return { grp: null, page: g, sibs: [] }; continue; }
            const links = kids.filter(k => !k[3]);
            const hit = links.find(([, h]) => h === here);
            if (hit) return { grp: { l: g }, page: hit[0], sibs: links.map(([l, h]) => ({ l, h, on: h === here })) };
        }
        // Admin-flagged SETTINGS entries (Admin, Info) are filtered out of
        // `links` above — they get the same Settings crumb via this fallback
        // (admin siblings join the switcher + nav group after /api/me).
        const adm = SETTINGS.find(([, h, , a]) => h === here && a);
        if (adm) return { grp: { l: 'Settings' }, page: adm[0], sibs: SETTINGS.filter(s => !s[3]).map(([l, h]) => ({ l, h })) };
        return null;
    };

    // The leading 'Home' crumb segment drops down to every nav group —
    // each entry links the group's first page (admin-flagged children
    // skipped, same as the top nav).
    window.mpHomeGroups = () => NAV.map(([g, kids]) => typeof kids === 'string'
        ? { l: g, h: kids }
        : { l: g, h: kids.find(k => !k[3])?.[1] }).filter(g => g.h);

    // The version badge sits right of the brand name in the nav on every
    // page — tapping it opens the update-check popover.
    const leafHtml = ([label, h]) => `<a href="${h}"${h === here ? ' class="on"' : ''}>${label}</a>`;
    const itemHtml = ([label, kids]) => {
        if (typeof kids === 'string') return leafHtml([label, kids]);
        const links = kids.filter(k => !k[3]);
        const on = links.some(([, h]) => h === here) || (label === 'Settings' && settingsHere);
        return `<span class="navgrp"><a class="navgrp-tgl${on ? ' on' : ''}">${label}<span class="garrow">▾</span></a>` +
            `<div class="navdrop" data-grp="${label}">${links.map(leafHtml).join('')}</div></span>`;
    };
    const nav = document.createElement('nav');
    nav.innerHTML = '<span class="brand"><span class="brow"><a class="bhome" href="/"><img class="bico" src="/icons/icon-192.png" alt=""><span class="bname">B.O.L.L.O.C.K.S.</span></a><a class="ver" id="mpver" href="#"></a></span></span>' +
        '<div class="navlinks">' +
        NAV.map(itemHtml).join('') +
        '</div>' +
        '<div class="mp-navmenu" id="mpnavmenu">' +
        NAV.map(([label, kids]) => typeof kids === 'string' ? leafHtml([label, kids]) :
            `<div class="mp-navgrp" data-grp="${label}"><div class="mp-navgrp-h">${label}</div>` +
            kids.filter(k => !k[3]).map(leafHtml).join('') + '</div>').join('') +
        '</div>' +
        '<span class="grow"></span>' +
        // Header search — field/page index (SEARCH below), autosuggest
        // dropdown; matches navigate to the page (+#field anchor when the
        // field has a stable id).
        '<a id="mpsearchtgl" class="navtoggle mp-searchtgl" title="Search settings"><span class="ico i-search"></span></a>' +
        '<span class="rel frow" id="mpsearchwrap"><input id="mpsearch" type="search" placeholder="Search settings…" autocomplete="off" spellcheck="false" aria-label="Search settings and pages"><button class="clrbtn" type="button" title="Clear" tabindex="-1">×</button>' +
        '<div class="menu" id="mpsdrop" hidden></div></span>' +
        // App shell menu — only exists when the page runs inside the
        // Android WebView (window.BOLLOCKS bridge): Change server + Reload.
        (window.BOLLOCKS ? '<span class="usermenu">' +
        '<a id="mpappbtn" class="navtoggle" title="App"><span class="ico i-settings"></span></a>' +
        '<div class="userdrop" id="mpappdrop">' +
        '<a id="mpappserver" href="#">Change server</a>' +
        '<a id="mpappreload" href="#">Reload</a>' +
        '</div></span>' : '') +
        '<span class="usermenu">' +
        '<a id="mpuserbtn" class="navtoggle" title="Account"><span class="ico i-user"></span></a>' +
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
        b.innerHTML = '<span class="ico i-message"></span>';
        b.title = 'Toggle chat list';
        b.onclick = () => {
            if (!mob()) { side.classList.toggle('hide'); return; }
            if (side.classList.contains('open')) return closeDrawers();
            openDrawer(side);
        };
        const cvh = content.querySelector('.cvhead');
        if (cvh) cvh.prepend(b); else nav.querySelector('#mpsearchwrap').before(b);
    }
    // Hamburger for the site links — mobile only (CSS hides it on desktop).
    // Lives in the nav; the .mp-navmenu dropdown above renders them.
    const navmenu = nav.querySelector('#mpnavmenu');
    const menub = document.createElement('a');
    menub.className = 'navtoggle mp-menutgl';
    menub.innerHTML = '<span class="ico i-menu"></span>';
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
    // Nav group + breadcrumb-switcher dropdowns — delegated so late-rendered
    // crumbs (initHead runs after this) get the same open/outside-close.
    document.addEventListener('click', e => {
        const tgl = e.target.closest('.navgrp-tgl');
        if (tgl) {
            const drop = tgl.closest('.navgrp')?.querySelector('.navdrop');
            const open = drop && !drop.classList.contains('open');
            document.querySelectorAll('.navdrop.open').forEach(d => d.classList.remove('open'));
            if (drop) drop.classList.toggle('open', open);
            return;
        }
        if (!e.target.closest('.navgrp')) document.querySelectorAll('.navdrop.open').forEach(d => d.classList.remove('open'));
    });
    const shell = document.createElement('div');
    shell.id = 'shell';
    const pgcrumb = document.createElement('div');
    pgcrumb.id = 'pgcrumb';
    // The cards row needs its own flex:1 box — a wrapped crumb line
    // would split shell's free height with the cards (align-content).
    const siderow = document.createElement('div');
    siderow.id = 'siderow';
    if (side) siderow.appendChild(side);
    siderow.appendChild(content);
    shell.appendChild(pgcrumb);
    shell.appendChild(siderow);
    document.body.prepend(nav, shell);
    document.body.appendChild(scrim);
    addEventListener('resize', () => { if (!mob()) { closeDrawers(); navmenu.classList.remove('open'); } });
    addEventListener('keydown', e => { if (e.key === 'Escape') { closeDrawers(); navmenu.classList.remove('open'); nav.querySelectorAll('.navdrop.open').forEach(d => d.classList.remove('open')); } });
    const ubtn = document.getElementById('mpuserbtn');
    const udrop = document.getElementById('mpuserdrop');
    ubtn.onclick = e => { e.stopPropagation(); udrop.classList.toggle('open'); };
    document.addEventListener('click', e => { if (!e.target.closest('.usermenu')) udrop.classList.remove('open'); });
    /* Header search — {l: shown label, pg: page label, p: href, a: field-id
       anchor, k: extra match words, adm: admin-only}. Chat logs are
       deliberately out of scope — this indexes pages and their fields. */
    let isAdmin = false;
    const SEARCH = [
        { l: 'Chat', pg: 'Chat', p: '/', k: 'messages rooms talk conversation home' },
        { l: 'Characters', pg: 'Characters', p: '/characters.html', k: 'cards ai bots personas' },
        { l: 'World', pg: 'World', p: '/world.html', k: 'lorebook books places world info' },
        { l: 'Stories', pg: 'Stories', p: '/stories.html', k: 'arcs threads timeline beats' },
        { l: 'Memories', pg: 'Memories', p: '/memories.html', k: 'recall facts events' },
        { l: 'Settings · Connections', pg: 'Settings', p: '/connection.html', k: 'settings index sections' },
        { l: 'Connections', pg: 'Settings', p: '/connection.html', k: 'api profiles endpoint llm' },
        { l: 'Budgets', pg: 'Settings', p: '/budgets.html', k: 'token budgets caps ceilings spend injection extraction' },
        { l: 'Chat settings', pg: 'Chat', p: '/chat.html', k: 'reply budgets token ceilings sampling' },
        { l: 'Memory profiles', pg: 'Library', p: '/memsettings.html', k: 'extraction injection memory profile' },
        { l: 'Idle chat', pg: 'Chat', p: '/chatsettings.html', k: 'banter profile behaviour' },
        { l: 'Tools', pg: 'Settings', p: '/tools.html', k: 'functions web search calling' },
        { l: 'Catch-up recaps', pg: 'Chat', p: '/tldr.html', k: 'tldr summary missed catchup' },
        { l: 'Profile settings', pg: 'Account', p: '/profile.html', k: 'me user account' },
        { l: 'Admin · user management', pg: 'Admin', p: '/admin.html', k: 'users create promote delete', adm: 1 },
        { l: 'Info · server status', pg: 'Settings', p: '/info.html', k: 'about version storage disk space uptime links github guide docs', adm: 1 },
        // Characters
        { l: 'Name', pg: 'Characters', p: '/characters.html', a: 'ed_name', k: 'card title' },
        { l: 'Avatar', pg: 'Characters', p: '/characters.html', a: 'ed_av', k: 'image picture icon' },
        { l: 'Description', pg: 'Characters', p: '/characters.html', a: 'ed_desc', k: 'long bio card body' },
        { l: 'Personality', pg: 'Characters', p: '/characters.html', a: 'ed_personality', k: 'traits summary' },
        { l: 'Scenario', pg: 'Characters', p: '/characters.html', a: 'ed_scenario', k: 'scene setting circumstances situation' },
        { l: 'First message', pg: 'Characters', p: '/characters.html', a: 'ed_first', k: 'greeting opener' },
        { l: 'Example dialogue', pg: 'Characters', p: '/characters.html', a: 'ed_mesex', k: 'mes_example examples sample chat' },
        { l: 'Nicknames', pg: 'Characters', p: '/characters.html', a: 'ed_nicks', k: 'alternate names aliases' },
        { l: 'System prompt', pg: 'Characters', p: '/characters.html', a: 'ed_sysp', k: 'override' },
        { l: 'Post-history instructions', pg: 'Characters', p: '/characters.html', a: 'ed_phi', k: 'post history override jailbreak' },
        { l: 'API profile', pg: 'Characters', p: '/characters.html', a: 'ed_profile', k: 'connection override llm' },
        { l: 'Import card', pg: 'Characters', p: '/characters.html', a: 'imp', k: 'png tavern upload' },
        // World
        { l: 'Book name', pg: 'World', p: '/world.html', a: 'book_name', k: 'lorebook title rename' },
        { l: 'Entry title', pg: 'World', p: '/world.html', a: 'ed_comment', k: 'comment reference' },
        { l: 'Keywords', pg: 'World', p: '/world.html', a: 'ed_keys', k: 'trigger keys match primary' },
        { l: 'Secondary keywords', pg: 'World', p: '/world.html', a: 'ed_keys2', k: 'filter all must match' },
        { l: 'Entry content', pg: 'World', p: '/world.html', a: 'ed_content', k: 'lore text body' },
        { l: 'Always active', pg: 'World', p: '/world.html', a: 'ed_const', k: 'constant no keyword always on' },
        { l: 'Entry order', pg: 'World', p: '/world.html', a: 'ed_ord', k: 'priority insertion sort' },
        { l: 'Places', pg: 'World', p: '/world.html', a: 'pl_name', k: 'location area place' },
        { l: 'Import book', pg: 'World', p: '/world.html', a: 'book_impbtn', k: 'json upload' },
        // Settings · Connections
        { l: 'Profile name', pg: 'Connections', p: '/connection.html', a: 'ed_name', k: 'connection label' },
        { l: 'API URL', pg: 'Connections', p: '/connection.html', a: 'ed_url', k: 'endpoint base url' },
        { l: 'Model', pg: 'Connections', p: '/connection.html', a: 'ed_model', k: 'llm picker' },
        { l: 'API key', pg: 'Connections', p: '/connection.html', a: 'ed_key', k: 'token secret bearer' },
        { l: 'Extra headers', pg: 'Connections', p: '/connection.html', a: 'ed_headers', k: 'request headers' },
        { l: 'Reasoning', pg: 'Connections', p: '/connection.html', a: 'ed_noreason', k: 'thinking disable' },
        { l: 'Extra body', pg: 'Connections', p: '/connection.html', a: 'ed_xbody', k: 'custom request json' },
        { l: 'Group', pg: 'Connections', p: '/connection.html', a: 'ed_grp', k: 'profile group' },
        { l: 'Context size', pg: 'Connections', p: '/connection.html', a: 'ed_ctx', k: 'tokens history window' },
        { l: 'Max response length', pg: 'Connections', p: '/connection.html', a: 'ed_maxr', k: 'max tokens reply' },
        { l: 'Temperature', pg: 'Chat', p: '/chat.html', a: 's_temp', k: 'sampling randomness' },
        { l: 'Top P', pg: 'Chat', p: '/chat.html', a: 's_topp', k: 'sampling nucleus' },
        { l: 'Top K', pg: 'Chat', p: '/chat.html', a: 's_topk', k: 'sampling candidates' },
        { l: 'Min P', pg: 'Chat', p: '/chat.html', a: 's_minp', k: 'sampling floor' },
        { l: 'Frequency penalty', pg: 'Chat', p: '/chat.html', a: 's_freq', k: 'sampling repetition' },
        { l: 'Presence penalty', pg: 'Chat', p: '/chat.html', a: 's_pres', k: 'sampling novelty' },
        { l: 'Repetition penalty', pg: 'Chat', p: '/chat.html', a: 's_rep', k: 'sampling repeat' },
        { l: 'Seed', pg: 'Chat', p: '/chat.html', a: 's_seed', k: 'sampling reproducible random' },
        { l: 'Logit bias', pg: 'Chat', p: '/chat.html', a: 's_logit', k: 'sampling token bias' },
        { l: 'Current time injection', pg: 'Connections', p: '/connection.html', a: 'inj_time', k: 'clock prompt' },
        { l: 'Prompt order', pg: 'Connections', p: '/connection.html', a: 'order_list', k: 'block order injection' },
        // Settings · Memory
        { l: 'Extraction profile', pg: 'Memories', p: '/memsettings.html', a: 'set_profile', k: 'which llm extracts' },
        { l: 'Extract after every N messages', pg: 'Memories', p: '/memsettings.html', a: 'set_every', k: 'extraction cadence' },
        { l: 'Always inject newest N memories', pg: 'Memories', p: '/memsettings.html', a: 'set_recent', k: 'pinned recency' },
        { l: 'Memory injection budget', pg: 'Memories', p: '/memsettings.html', a: 'set_budget', k: 'tokens' },
        { l: 'Max stored smart memories', pg: 'Memories', p: '/memsettings.html', a: 'set_max', k: 'cap total prune' },
        { l: 'Extraction prompt', pg: 'Memories', p: '/memsettings.html', a: 'set_prompt', k: 'template override' },
        { l: 'Sweep prompt', pg: 'Memories', p: '/memsettings.html', a: 'set_sweepprompt', k: 'template override' },
        { l: 'Sweep with the LLM', pg: 'Memories', p: '/memsettings.html', a: 'set_sweep', k: 'dedupe retrospective' },
        { l: 'Sweep every N extractions', pg: 'Memories', p: '/memsettings.html', a: 'set_sweep_every', k: 'cadence' },
        { l: 'Track scene state', pg: 'Memories', p: '/memsettings.html', a: 'set_state', k: 'snapshot' },
        { l: 'Scene-state prompt', pg: 'Memories', p: '/memsettings.html', a: 'set_stateprompt', k: 'template override' },
        { l: 'Max tracked arcs', pg: 'Memories', p: '/memsettings.html', a: 'set_max_arcs', k: 'active threads' },
        { l: 'Thread close prompt', pg: 'Memories', p: '/memsettings.html', a: 'set_closeprompt', k: 'arc template' },
        { l: 'Thread members prompt', pg: 'Memories', p: '/memsettings.html', a: 'set_arcmembersprompt', k: 'arc template' },
        { l: 'Prune dormant after N messages', pg: 'Memories', p: '/memsettings.html', a: 'set_prune_msgs', k: 'dormancy consolidation' },
        { l: 'Unified injection', pg: 'Memories', p: '/memsettings.html', a: 'set_unified', k: 'single block' },
        { l: 'Memory activity lines', pg: 'Chat', p: '/', a: 'memact', k: 'per pass levels verbose detail off mute indicator' },
        { l: 'Read-only mode', pg: 'Memories', p: '/memsettings.html', a: 'set_readonly', k: 'no writes' },
        { l: 'Auto-tune budgets', pg: 'Memories', p: '/memsettings.html', a: 'set_autotune', k: 'automatic caps' },
        { l: 'Canon injection budget', pg: 'Memories', p: '/memsettings.html', a: 'set_canonbudget', k: 'pinned tokens' },
        // Settings · Idle chat
        { l: 'Spontaneous speech', pg: 'Idle chat', p: '/chatsettings.html', a: 'pg_spont', k: 'unprompted idle' },
        { l: 'Speak up after', pg: 'Idle chat', p: '/chatsettings.html', a: 'set_after_n', k: 'quiet period silence idle' },
        { l: 'Random jitter', pg: 'Idle chat', p: '/chatsettings.html', a: 'set_jitter_n', k: 'cadence randomness' },
        { l: 'Max AI chain', pg: 'Idle chat', p: '/chatsettings.html', a: 'set_maxchain', k: 'monologue consecutive' },
        { l: 'Quiet hours', pg: 'Idle chat', p: '/chatsettings.html', k: 'quiet from until night' },
        // Settings · Chat
        { l: 'Input/output tokens', pg: 'Chat', p: '/chat.html', k: 'chat prompt reply budget context response ceiling' },
        // Settings · Tools
        { l: 'Reply loop tool hops', pg: 'Tools', p: '/tools.html', a: 'tool_hops', k: 'tool-call rounds recurse limit budget' },
        { l: 'Search backends', pg: 'Tools', p: '/tools.html', k: 'web search tavily brave searxng' },
        { l: 'Caption worker', pg: 'Tools', p: '/tools.html', k: 'image describe vision connection' },
        { l: 'Caption prompt', pg: 'Tools', p: '/tools.html', k: 'image describe prompt' },
        { l: 'Tool connections', pg: 'Tools', p: '/tools.html', k: 'usable by which profile gate' },
        { l: 'Custom tools', pg: 'Tools', p: '/tools.html', k: 'new tool http webhook' },
        { l: 'Result processing', pg: 'Tools', p: '/tools.html', k: 'proc distill cheap model' },
        // Settings · Catch-up
        { l: 'Recap length', pg: 'Chat', p: '/tldr.html', k: 'tldr tokens brief detailed' },
        { l: 'Min missed lines', pg: 'Chat', p: '/tldr.html', k: 'tldr threshold' },
        // Account
        { l: 'Username / handle', pg: 'Account', p: '/profile.html', a: 'p_handle', k: 'name display' },
        { l: 'Email', pg: 'Account', p: '/profile.html', a: 'p_email', k: 'contact' },
        { l: 'Change password', pg: 'Account', p: '/profile.html', a: 'pw_new', k: 'reset credentials' },
    ];
    const sinp = nav.querySelector('#mpsearch');
    const sdrop = nav.querySelector('#mpsdrop');
    const swrap = nav.querySelector('#mpsearchwrap');
    // Mobile: the 🔍 toggle drops the input as an under-nav strip.
    nav.querySelector('#mpsearchtgl').onclick = e => {
        e.stopPropagation();
        swrap.classList.toggle('on');
        if (swrap.classList.contains('on')) sinp.focus();
    };
    let sHits = [], sSel = -1;
    const sScore = (e, q) => {
        const l = e.l.toLowerCase(), k = ' ' + (e.k || '') + ' ', p = e.pg.toLowerCase();
        if (l === q) return 100;
        if (l.startsWith(q)) return 80;
        if (l.includes(' ' + q) || l.includes('-' + q)) return 60;
        if (k.includes(' ' + q)) return 50;
        if (l.includes(q)) return 40;
        if (k.includes(q)) return 25;
        if (p.includes(q)) return 15;
        return 0;
    };
    const renderSearch = () => {
        const q = sinp.value.trim().toLowerCase();
        sSel = -1;
        if (!q) { sdrop.hidden = true; return; }
        sHits = SEARCH.filter(e => !e.adm || isAdmin)
            .map(e => ({ e, s: sScore(e, q) })).filter(h => h.s).sort((a, b) => b.s - a.s).slice(0, 9);
        sdrop.innerHTML = sHits.map((h, i) =>
            `<div class="opt frow" data-i="${i}"><span class="ellip grow">${esc(h.e.l)}</span><small>${esc(h.e.pg)}</small></div>`).join('')
            || '<div class="opt note">No matching fields</div>';
        sdrop.hidden = false;
    };
    /* Search deep-link: scroll + flash the field once the page has rendered
       it (editors build lazily, so poll briefly and bail if it stays
       hidden — e.g. inside an editor that only opens on pick). */
    const seekField = id => {
        let tries = 0;
        const t = setInterval(() => {
            const el = document.getElementById(id);
            // Rendered but hidden inside a closed accordion → open that
            // section and let the next tick find it.
            if (el && !el.getClientRects().length) {
                const accH = el.closest('.acc')?.querySelector(':scope > .acc-h');
                if (accH && !accH.classList.contains('open')) accH.click();
            }
            if (el && el.getClientRects().length) {
                clearInterval(t);
                el.scrollIntoView({ block: 'center', behavior: 'smooth' });
                el.classList.add('mp-seekhi');
                setTimeout(() => el.classList.remove('mp-seekhi'), 2200);
            } else if (++tries > 15) clearInterval(t);
        }, 200);
    };
    const sGo = i => {
        const h = sHits[i]; if (!h) return;
        sdrop.hidden = true;
        swrap.classList.remove('on');
        if (h.e.p === here || h.e.p === location.pathname) {
            if (h.e.a) { history.replaceState(null, '', '#' + h.e.a); seekField(h.e.a); }
            return;
        }
        mpDirtyAsk(() => { location = h.e.p + (h.e.a ? '#' + h.e.a : ''); });
    };
    sinp.oninput = renderSearch;
    sinp.onfocus = renderSearch;
    sinp.onkeydown = e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!sHits.length) return;
            sSel = (sSel + (e.key === 'ArrowDown' ? 1 : -1) + sHits.length) % sHits.length;
            sdrop.querySelectorAll('[data-i]').forEach((a, i) => a.classList.toggle('sel', i === sSel));
        } else if (e.key === 'Enter') { e.preventDefault(); sGo(sSel >= 0 ? sSel : 0); }
        else if (e.key === 'Escape') { sinp.blur(); sdrop.hidden = true; swrap.classList.remove('on'); }
    };
    sdrop.onmousedown = e => { const o = e.target.closest('[data-i]'); if (o) { e.preventDefault(); sGo(+o.dataset.i); } };
    document.addEventListener('click', e => { if (!e.target.closest('#mpsearchwrap,#mpsearchtgl')) { sdrop.hidden = true; swrap.classList.remove('on'); } });
    // Clear buttons — one delegated handler covers every input+× pair.
    document.addEventListener('click', e => {
        const b = e.target.closest('.clrbtn');
        if (!b) return;
        const inp = b.parentElement.querySelector('input');
        inp.value = '';
        inp.dispatchEvent(new Event('input'));
        inp.focus();
    });
    // Landing with #field-id (cross-page search hit) → seek it.
    if (location.hash.length > 1) seekField(location.hash.slice(1));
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
    get('me')
        .then(d => {
            if (d?.admin) {
                isAdmin = true;
                const admLinks = SETTINGS.filter(s => s[3]).map(leafHtml).join('');
                document.querySelectorAll('.crumbdrop[data-grp="Settings"]').forEach(d =>
                    d.insertAdjacentHTML('beforeend', admLinks));
                // …and into the Settings nav group + mobile menu.
                nav.querySelector('.navdrop[data-grp="Settings"]')?.insertAdjacentHTML('beforeend', admLinks);
                nav.querySelector('#mpnavmenu .mp-navgrp[data-grp="Settings"]')?.insertAdjacentHTML('beforeend', admLinks);
            }
        }).catch(() => {});
})();

// Right-sidebar profile quick-activate (used by connection page's rail).
function activateProf(id) {
    fetch('/api/profiles/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
    }).then(() => document.querySelectorAll('.rprof').forEach(el =>
        el.classList.toggle('on', el.getAttribute('onclick') === `activateProf(${id})`)));
}

// Transient "saved" toast — every explicit save flashes this so a write is
// always acknowledged, whether the form stays open or collapses.
function mpFlashSaved(msg = 'Saved') {
    // stamp marks a completed save — initEdHeads' Save flips the locked
    // editor back to view only when the save fn actually flashed.
    mpFlashSaved.stamp = (mpFlashSaved.stamp || 0) + 1;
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
    // Non-owners can't see the owner's profile list — they get just the followed name.
    const { followed, followedName, html } = mprofOpts({ isOwner: rm?.is_owner, memProfileId: rm?.mem_profiles_id_fk, memProfileName: rm?.mem_profile_name, memProfiles });
    const sel = document.getElementById('smart_mprof');
    sel.innerHTML = html;
    sel.value = String(rm?.mem_profiles_id_fk ?? 0);
    document.getElementById('smart_mprof_hint').textContent = rm?.is_owner
        ? (followed ? `This chat follows "${followed.name}" — edit it on the Memory profiles page.`
            : memProfiles.length ? 'Smart memories are off — pick a profile to enable.' : 'No profiles yet — create one on the Memory profiles page.')
        : (followedName ? `This chat follows "${followedName}". ` : 'Smart memories are off. ') + 'Only the room owner can change the memory profile.';
    sel.disabled = !rm?.is_owner;
}

// The picker's onchange — ROOM and load are the host page's globals
// (memories.js / stories.js both declare them).
/* global ROOM, load */
window.pickMProf = v => api('room/memsettings', { room: ROOM, memProfile: Number(v) || 0 }).then(() => load());

// The memory-profile picker's options, shared by the sidebar (#mprofsel)
// and the Memories/Stories pickers (#smart_mprof): an owner sees Disabled +
// their profile list; everyone else sees just the followed name.
window.mprofOpts = ({ isOwner, memProfileId, memProfileName, memProfiles }) => {
    const followed = memProfileId && (memProfiles || []).find(x => x.mem_profiles_id_pk === memProfileId) || null;
    const followedName = followed?.name || memProfileName || null;
    return {
        followed, followedName,
        html: isOwner
            ? `<option value="0">Disabled</option>` + (memProfiles || []).map(p => `<option value="${p.mem_profiles_id_pk}">${esc(p.name)}</option>`).join('')
            : `<option>${esc(followedName || 'Disabled')}</option>`,
    };
};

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

/* initHead — the one place every page's header is assembled. The crumb
   row renders on the page backdrop (#pgcrumb, above the cards):
     'Home▾ › Group▾ › Page▾' + the page-level "+ New X" action —
     each segment drops its page list (admin entries join after /api/me).
   The card's .cvhead keeps the control rows, top to bottom:
     row 1  .tabs     mode/kind pills (optional)
     row 2  .hd-bar   the dropdown (select, optional), the picked item's
                      actions, then controls (scope selects, toggles)
   Empty rows collapse (an all-empty cvhead hides). Pages put an empty
   <div id="pagehead"></div> and call initHead(root,{...}).
     title:   page title                          (every page)
 result                    'Group › Page▾' path — auto-derived
              when omitted; the crumb line replaces the bare h2 as the heading
     tabs:    [{id?,label,on?,onclick}]           pill row
     select:  {id,onchange}                       dropdown (row 4)
     newBtn:  {id?,label,onclick}                 page-level "+ New X" (row 1)
     actions: [{id?,label,cls?,hidden?,onclick}]  picked-item buttons (row 4)
     barHtml: raw html                            controls (row 4) */
// mpCrumbHtml — the 'Home▾ › Group▾ › Page' row shared by initHead and
// pages with custom headers (chat). The Home and Group segments drop
// down their page lists; the current segment drops whatever tabs the
// caller passes — page tabs on most pages, the room list on chat —
// only when the list is non-empty, else it's plain text (and
// curSwitch:false forces text). curId ids the current-segment label so
// callers can rewrite it ($('chatname')); with a switcher the id lands
// on an inner span so a rename keeps the ▾.
function mpCrumbHtml(cr, { cur = '', curId = '', curSwitch = true, tabs = [] } = {}) {
    if (!cr && !cur) return '';
    const home = window.mpHomeGroups?.() || [];
    const sibLinks = () => cr.sibs.map(s => `<a href="${s.h}"${s.on ? ' class="on"' : ''}>${s.l}</a>`).join('');
    const tabLinks = () => tabs.map(t => t.href
        ? `<a href="${t.href}"${t.on ? ' class="on"' : ''}>${t.label}</a>`
        : `<a href="#" onclick="${t.onclick};return false"${t.on ? ' class="on"' : ''}>${t.label}</a>`).join('');
    return '<div class="crumbs">'
        + (home.length ? `<span class="navgrp crumb-par"><a class="navgrp-tgl">Home<span class="garrow">▾</span></a><div class="navdrop">${home.map(g => `<a href="${g.h}">${g.l}</a>`).join('')}</div></span><span class="csep">›</span>` : '')
        + (cr?.grp ? `<span class="navgrp crumb-par"><a class="navgrp-tgl">${cr.grp.l}<span class="garrow">▾</span></a><div class="navdrop crumbdrop" data-grp="${cr.grp.l}">${sibLinks()}</div></span><span class="csep">›</span>` : '')
        + (curSwitch && tabs.length
            ? `<span class="navgrp crumb-cur"><a class="navgrp-tgl">${curId ? `<span id="${curId}">${cur}</span>` : cur}<span class="garrow">▾</span></a><div class="navdrop crumbdrop">${tabLinks()}</div></span>`
            : `<span class="cur-txt"${curId ? ` id="${curId}"` : ''}>${cur}</span>`)
        + '</div>';
}

function initHead(root, { title = '', crumbs, tabs = [], select = null, actions = [], newBtn = null, barHtml = '' } = {}) {
    const btn = b => `<button class="${b.cls || ''}"${b.id ? ` id="${b.id}"` : ''}${b.hidden ? ' hidden' : ''}${b['data-kind'] ? ` data-kind="${b['data-kind']}"` : ''} onclick="${b.onclick}">${b.label}</button>`;
    const tab = t => t.href
        ? `<a class="tab${t.on ? ' on' : ''}" href="${t.href}">${t.label}</a>`
        : `<button class="tab${t.on ? ' on' : ''}"${t.id ? ` id="${t.id}"` : ''} onclick="${t.onclick}">${t.label}</button>`;
    const cr = crumbs === undefined ? (window.mpCrumbs?.() || null) : crumbs;
    // The crumb line is the heading — current segment takes the full page
    // title when it's more descriptive than the nav label (and isn't the
    // group name itself, e.g. settings.html's title 'Settings').
    const cur = (cr?.grp && title && title !== cr.grp.l) ? title : (cr?.page || title);
    const crumbRow = mpCrumbHtml(cr, { cur, tabs });
    // The crumb row lives on the page backdrop (#pgcrumb, above the
    // cards) — the cvhead keeps only the controls rows.
    $('pgcrumb').innerHTML = crumbRow
        + (newBtn ? `<span class="cvbtns"><button class="act"${newBtn.id ? ` id="${newBtn.id}"` : ''} onclick="${newBtn.onclick}">${newBtn.label}</button></span>` : '');
    const bar = `${select ? `<select id="${select.id}" class="hd-select" onchange="${select.onchange}"></select>` : ''}${actions.map(btn).join('')}${barHtml}`;
    root.innerHTML = '<div class="cvhead">'
        + (tabs.length ? '<div class="tabs hd-tabs">' + tabs.map(tab).join('') + '</div>' : '')
        + (bar ? `<div class="hd-bar">${bar}</div>` : '')
        + '</div>';
}

/* Chat info skeleton — the chat page's left sidebar (#sidebar) holds the
   Members / Options / Interface / System / Log panel: tab bars, then one wrapped section
   per panel. (The room picker lives in the header card — see initHead.)
     tabs:     [{id?,label,onclick?,on?}]  kind bar — flat for one .tabs row,
               or [[{…},{…}],[{…}]] nested to stack a row per inner array
     head:     html string between the tab bar and sections
     sections: [{id,title?,wrap?,settings?}]  h3 title + <div id> list, always wrapped in
               .sec; settings:true adds the .settings scope (label/row
               anatomy) so epField specs render like the settings pages
     buttons:  [{label,onclick,cls?}]      full-width actions under the list
     footer:   html string for the trailing <small> caption */
function initSidebar({ tabs = [], sections = [], buttons = [], footer = '', head = '' } = {}) {
    const sb = document.getElementById('sidebar'); if (!sb) return;
    const rows = tabs.length && Array.isArray(tabs[0]) ? tabs : [tabs];
    const tab = t => `<button class="tab${t.on ? ' on' : ''}"${t.id ? ` id="${t.id}"` : ''}${t.onclick ? ` onclick="${t.onclick}"` : ''}>${t.label}</button>`;
    sb.insertAdjacentHTML('beforeend',
        (tabs.length ? rows.map(r => `<div class="tabs">${r.map(tab).join('')}</div>`).join('') : '') +
        head +
        sections.map(s => `<div class="sec${s.settings ? ' settings' : ''}" id="${s.wrap || `w_${s.id}`}">${s.title ? `<h3>${s.title}</h3>` : ''}<div id="${s.id}"></div></div>`).join('') +
        buttons.map(b => `<button${b.id ? ` id="${b.id}"` : ''} class="${b.cls || 'act'}" onclick="${b.onclick}">${b.label}</button>`).join('') +
        (footer ? `<small>${footer}</small>` : ''));
}

/* Dirty-form guard — issue #168. initEdHeads marks each editor's container
   [data-dirty] (the .edhead's parent is the form); any input/change inside
   sets the flag, the injected Save/Cancel clears it, and removing the form
   subtree clears it (tab switches, sidebar picks, re-rendered lists).
   Forms without an .edhead (the character
   wizard) opt in by putting data-dirty on their root and calling
   clearDirty() on their own cancel path. */
let formDirty = false;
let dirtyTrap = false;
const armDirtyTrap = () => { try { history.pushState({ mpDg: 1 }, ''); dirtyTrap = true; } catch {} };
const clearDirty = () => {
    formDirty = false;
    if (dirtyTrap) { dirtyTrap = false; history.back(); } // consume the sentinel
};
/* The unsaved-changes warning is in-page (mpConfirm), because
   beforeunload never surfaces inside an Android WebView. Three layers:
   link clicks and history nav intercept + confirm; beforeunload stays
   for desktop tab-close/external nav. The pushState sentinel is the only
   way to catch back/forward in-page — popped, it bounces the user back
   and asks; confirmed, clearDirty pops the sentinel and one more
   history.back() carries them to the real prior entry. */
const markDirty = () => { if (!formDirty) { formDirty = true; armDirtyTrap(); } };
const mpDirtyAsk = go => {
    if (!formDirty) return go();
    mpConfirm('Leave this page? Your unsaved changes will be lost.', { ok: 'Leave', danger: true })
        .then(ok => { if (ok) { clearDirty(); go(); } });
};
document.addEventListener('input', e => { if (e.target.closest('[data-dirty]')) markDirty(); });
document.addEventListener('change', e => { if (e.target.closest('[data-dirty]')) markDirty(); });
document.addEventListener('click', e => {
    const a = e.target.closest('a[href]');
    if (!a || !formDirty || a.target === '_blank' || e.defaultPrevented) return;
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    e.preventDefault();
    mpDirtyAsk(() => { location.href = a.href; });
});
window.addEventListener('popstate', () => {
    if (!dirtyTrap) return;
    dirtyTrap = false;
    if (!formDirty) return;              // consumed sentinel, plain nav
    armDirtyTrap();                       // bounce back — user stays put
    mpDirtyAsk(() => history.back());     // clearDirty ate the sentinel; this pops the page entry
});
new MutationObserver(muts => {
    if (!formDirty) return;
    for (const m of muts) for (const n of m.removedNodes)
        if (n.nodeType === 1 && (n.matches?.('[data-dirty]') || n.querySelector?.('[data-dirty]'))) return clearDirty();
}).observe(document.body, { childList: true, subtree: true });
window.addEventListener('beforeunload', e => { if (formDirty) { e.preventDefault(); e.returnValue = ''; } });

/* Field help chips — epField emits a .q ? next to labels when a spec
   carries q. Clicking toggles the tip open as a .qtips strip (full row
   width inside a .row, dropped after the .lbl for stacked fields); any
   other click dismisses the open tip first. */
document.addEventListener('click', e => {
    const q = e.target.closest('.q'), was = q?.classList.contains('on');
    document.querySelectorAll('.q.on').forEach(x => x.classList.remove('on'));
    document.querySelectorAll('.qtips').forEach(t => t.remove());
    if (!q) { if (e.target.closest('label > .qtips')) e.preventDefault(); return; } // strip sits inside label.cbrow for check fields — clicks there must not toggle
    e.preventDefault(); // inside label.cbrow — don't let the chip toggle the box
    if (was) return;
    q.classList.add('on');
    const lbl = q.closest('.lbl'), row = lbl?.closest('.row');
    const tip = `<div class="qtips">${esc(q.dataset.tip)}</div>`;
    row ? row.insertAdjacentHTML('beforeend', tip) : lbl?.insertAdjacentHTML('afterend', tip);
});

/* Wheel-over-anything scrolling — the page body never scrolls (the
   chat log / <main> is the scroller), so wheel input landing on dead
   chrome (shell gaps, margins, a capped sidebar) forwards to the page
   scroller. A scrollable element under the cursor that still has room
   in the wheel direction keeps the event. */
document.addEventListener('wheel', e => {
    if (e.ctrlKey || e.shiftKey) return;
    const sc = document.getElementById('msgs') || document.querySelector('main');
    if (!sc || sc.contains(e.target)) return;
    for (let el = e.target; el && el !== document.documentElement; el = el.parentElement) {
        const oy = getComputedStyle(el).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
            const room = e.deltaY > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
            if (room > 0) return;
        }
    }
    sc.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * sc.clientHeight : e.deltaY;
}, { passive: true });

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
   (new-item drafts) or returns it to view (existing item loaded).
   The injected Save is centralised: it awaits the data-save fn and,
   when mpFlashSaved fired (i.e. the save succeeded — failure paths
   return before the flash), flips a locked editor back to view. */
// A locked, empty prompt-override field shows the built-in prompt it
// falls back to — the defpre "fact" — instead of a blank dimmed box.
// Re-shown boxes/pre come back when the field unlocks or holds a value.
function epFactView(ta) {
    const pre = ta && $(ta.id + '_def'); if (!pre) return;
    const show = ta.disabled && !ta.value.trim() && !!pre.textContent;
    pre.hidden = !show; ta.hidden = show;
    const cap = $(ta.id + '_defcap'); if (cap) cap.hidden = !show;
}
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
        // Cancel resets fields via the page fn, then a data-edlock editor
        // returns to view mode — awaited like Save so an async re-render
        // lands before the lock pass disables the fresh fields.
        const canBtn = mk('Cancel', 'sec', async () => {
            try { await window[h.dataset.cancel]?.(); }
            finally { h.__edSetEditing?.(false); clearDirty(); }
        });
        // Save is awaited: a successful save flashes (mpFlashSaved.stamp
        // advances) → a data-edlock editor returns to view mode. Validation/
        // API failures return before the flash, so the form stays editing.
        // Panels the save re-renders rebuild locked anyway — the flip is a
        // no-op on the detached head.
        const savBtn = mk('Save', 'act', async () => {
            const t = mpFlashSaved.stamp;
            try { await window[h.dataset.save]?.(); }
            finally {
                if (mpFlashSaved.stamp !== t) h.__edSetEditing?.(false);
                clearDirty();
            }
        });
        if (h.hasAttribute('data-edlock')) {
            // No head Edit — every accordion banner carries its own
            // (.accedit). The head only holds Save/Cancel, which appear
            // while editing (a 'new' draft, or after any banner Edit).
            let setEditing, rnBtn;
            setEditing = (on, rename = false) => {
                canBtn.hidden = !on;
                savBtn.hidden = !on;
                if (rnBtn) rnBtn.hidden = on;
                // Locked fields carry data-edlock so repeated locks and
                // re-rendered fields stay correct; fields the page itself
                // disabled (.ph vestiges) are never flagged, never unlocked.
                if (on) {
                    if (rename) {
                        // Rename-only: the edname unlocks, the rest of the
                        // form stays locked + dimmed (edview kept on).
                        const ne2 = form?.querySelector('.edname');
                        if (ne2) { ne2.disabled = false; ne2.removeAttribute('data-edlock'); }
                    } else form?.querySelectorAll(':is(input,select,textarea,button)[data-edlock]')
                        .forEach(el => { el.disabled = false; el.removeAttribute('data-edlock'); });
                } else form?.querySelectorAll('input,select,textarea,button')
                    .forEach(el => { if (!el.closest('.edbtns') && !el.closest('.accedit') && !el.disabled) { el.disabled = true; el.setAttribute('data-edlock', '1'); } });
                form?.classList.toggle('edview', !on || rename);
                form?.querySelectorAll('.defpre').forEach(pre => epFactView($(pre.id.replace(/_def$/, ''))));
                h.dispatchEvent(new CustomEvent('editing', { detail: { on, rename } }));
            };
            h.__edSetEditing = setEditing;
            // Saved items get a Rename in the button bar — rename-only
            // edit (the form stays locked) + focuses the edname input.
            const ne = h.querySelector('.edname'), h3 = h.querySelector('h3');
            if (ne && h3) {
                rnBtn = mk('Rename', 'sec', () => { setEditing(true, true); setTimeout(() => ne.focus(), 0); });
                bar.prepend(rnBtn);
            }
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

/* Shared avatar picker — file → drag-crop-to-square modal → 512px PNG
   b64 via callback. The crop modal is generated once on first use;
   characters.html still ships its own inline copy (same shape). */
let mpAvImg = null, mpAvScale = 1, mpAvSize = 0, mpAvX = 0, mpAvY = 0, mpAvDrag = null, mpAvCb = null;
function mpEnsureCrop() {
    if ($('mpavcrop')) return;
    document.body.insertAdjacentHTML('beforeend',
        `<div id="mpavcrop" class="veil" hidden><div class="vcard cent">
          <div class="lbl mb8">Drag to crop — confirm keeps the square</div>
          <div class="rel ib"><img id="mpavimg" draggable="false"><div id="mpavbox"></div></div>
          <div class="mt10">
            <label class="lbl ib">Size</label>
            <input type="range" id="mpavsize" class="w160" min="30" max="100" value="90">
            <button id="mpavok">Use crop</button>
            <button class="sec" id="mpavcancel">Cancel</button>
          </div></div></div>
        <input type="file" id="mpavpick" accept="image/*" hidden>`);
    const box = $('mpavbox');
    const pt = e => e.touches ? e.touches[0] : e;
    const mv = e => {
        if (!mpAvDrag) return; const p = pt(e);
        const im = $('mpavimg');
        mpAvX = Math.max(0, Math.min(im.width - mpAvSize, p.clientX - mpAvDrag.x));
        mpAvY = Math.max(0, Math.min(im.height - mpAvSize, p.clientY - mpAvDrag.y));
        box.style.left = mpAvX + 'px'; box.style.top = mpAvY + 'px';
    };
    const dn = e => { const p = pt(e); const r = box.getBoundingClientRect(); mpAvDrag = { x: p.clientX - r.x, y: p.clientY - r.y }; e.preventDefault(); };
    box.addEventListener('mousedown', dn); box.addEventListener('touchstart', dn);
    document.addEventListener('mousemove', mv); document.addEventListener('touchmove', mv);
    document.addEventListener('mouseup', () => mpAvDrag = null); document.addEventListener('touchend', () => mpAvDrag = null);
    $('mpavsize').oninput = e => {
        const im = $('mpavimg'), pct = e.target.value;
        mpAvSize = Math.min(im.width, im.height) * pct / 100;
        mpAvX = Math.max(0, Math.min(im.width - mpAvSize, mpAvX));
        mpAvY = Math.max(0, Math.min(im.height - mpAvSize, mpAvY));
        box.style.width = box.style.height = mpAvSize + 'px';
        box.style.left = mpAvX + 'px'; box.style.top = mpAvY + 'px';
    };
    $('mpavcancel').onclick = () => $('mpavcrop').hidden = true;
    $('mpavok').onclick = () => {
        const sx = mpAvX / mpAvScale, sy = mpAvY / mpAvScale, ss = mpAvSize / mpAvScale;
        const cv = document.createElement('canvas'); cv.width = cv.height = 512;
        cv.getContext('2d').drawImage(mpAvImg, sx, sy, ss, ss, 0, 0, 512, 512);
        const url = cv.toDataURL('image/png');
        $('mpavcrop').hidden = true;
        mpAvCb?.(url.split(',')[1], url);
    };
    $('mpavpick').onchange = e => {
        const f = e.target.files[0]; e.target.value = ''; if (!f) return;
        const img = new Image();
        img.onerror = () => mpAlert('Could not read that image — HEIC phone photos are not supported, save as JPG or PNG first');
        img.onload = () => {
            mpAvImg = img;
            mpAvScale = Math.min(1, 400 / Math.max(img.width, img.height));
            const im = $('mpavimg');
            im.src = img.src; im.width = img.width * mpAvScale; im.height = img.height * mpAvScale;
            mpAvSize = Math.min(im.width, im.height) * 0.9; mpAvX = mpAvY = 0;
            box.style.width = box.style.height = mpAvSize + 'px';
            box.style.left = box.style.top = '0px';
            $('mpavcrop').hidden = false;
        };
        img.src = URL.createObjectURL(f);
    };
}
window.mpAvatarPick = cb => { mpEnsureCrop(); mpAvCb = cb; $('mpavpick').click(); };

/* Shared modal — one generated .veil/.vcard for every prompt, confirm
   and alert, so native prompt()/confirm()/alert() never appear. Esc,
   backdrop click and Cancel resolve null; Enter hits the first button.
   buttons: [{label, cls?, val?, input?}] — input:true resolves the
   input's value, val wins otherwise (absent val → null). The card is
   .settings-scoped so mpDialog's input renders through epField. */
let mpDlgRes = null;
const mpDlgDone = v => { const r = mpDlgRes; mpDlgRes = null; $('mpdlg').hidden = true; r?.(v); };
function mpEnsureDlg() {
    if ($('mpdlg')) return;
    document.body.insertAdjacentHTML('beforeend', '<div id="mpdlg" class="veil" hidden><div class="vcard settings" id="mpdlgc"></div></div>');
    $('mpdlg').addEventListener('mousedown', e => { if (e.target.id === 'mpdlg') mpDlgDone(null); });
    document.addEventListener('keydown', e => { if (!$('mpdlg').hidden && e.key === 'Escape') mpDlgDone(null); });
}
window.mpDialog = ({ title = '', html = '', input = null, buttons = [{ label: 'OK', val: true }] } = {}) => {
    mpEnsureDlg();
    return new Promise(res => {
        mpDlgRes = res;
        const c = $('mpdlgc');
        c.innerHTML =
            (title ? `<h4 class="mt0">${esc(title)}</h4>` : '')
            + html
            + (input ? epField({ id: 'mpdlg_in', label: input.label || '', hint: input.hint, val: input.def, ph: input.ph, type: input.type || 'text', options: input.options }) : '')
            + `<div class="frow right g12 mt10">${buttons.map((b, i) => `<button id="mpdlg_b${i}"${b.cls ? ` class="${b.cls}"` : ''}>${esc(b.label)}</button>`).join('')}</div>`;
        buttons.forEach((b, i) => { $(`mpdlg_b${i}`).onclick = () => mpDlgDone(b.input ? $('mpdlg_in').value : (b.val ?? null)); });
        const inp = $('mpdlg_in');
        if (inp) { inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('mpdlg_b0').click(); } }; inp.focus(); inp.select?.(); }
        else $('mpdlg_b0').focus();
        $('mpdlg').hidden = false;
    });
};
window.mpConfirm = (text, { ok = 'OK', danger = false } = {}) =>
    mpDialog({ html: `<p class="mt0">${esc(text)}</p>`, buttons: [{ label: ok, cls: danger ? 'del' : '', val: true }, { label: 'Cancel', cls: 'sec', val: false }] }).then(v => v === true);
window.mpPrompt = (title, input = {}) =>
    mpDialog({ title, input, buttons: [{ label: input.ok || 'OK', input: true }, { label: 'Cancel', cls: 'sec' }] });
window.mpAlert = text => mpDialog({ html: `<p class="mt0">${esc(text)}</p>` });

/* Panel anatomy — the ONE place group panels and spec-field markup are
   built, shared by initEditorPage and any page rendering a panel by hand
   (tools' secPanel, chat Options). Groups are top-level .panel.settings
   boxes — there's no inner .pgroup tier; the editor wrapper is a bare
   .settings scope. Never hand-write the .panel markup.

   epField(f, pfx, ns) renders one field spec — f.type:
   text(default)/select/number/check/textarea/duration/info/custom/
   prompt/avatar. pfx prefixes generated element ids (initEditorPage
   passes 'ep_<key>_f_'); ns prefixes the page's window hooks the wired
   types call (window.<ns>_avpick / _avdel — initEditorPage wires
   those, so avatar fields are template pages only unless a page wires
   the same hooks).

   pgroupHtml(g) — .pgt title + hint + inner HTML + spec fields +
   h4 sections (setupAcc-ready). g = {id, title, hint|hintHtml, inner,
   fields, sections, pfx, ns}. */
window.epOpts = f => {
    const o = typeof f.options === 'function' ? f.options() : f.options;
    return typeof o === 'string' ? o
        : (o || []).map(x => `<option value="${esc(x.v)}"${x.sel || (f.val !== undefined && String(x.v) === String(f.val)) ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
};
// The labeled-control anatomy — every page's fields render through here
// (spec groups via pgroupHtml, bespoke blocks call it directly). The
// stacked-vs-.row decision lives in this one switch: content controls
// (text/select/textarea/prompt) stack label-over-control; short controls
// (number/duration/check) sit right in a .row. Field extras: val, attrs
// (raw control attributes), q (? data-tip) + note (<small>) on the label,
// title, ph, cls, disabled, onchange, enable (data-enable gate on .row
// emitters — a row dims + drops out of totals while its gate is off),
// rowCls (extra classes on a .row wrapper, e.g. 'grow').
window.epField = (f, pfx = '', ns = '') => {
    const fid = `${pfx}${f.id}`;
    const hint = f.hint ? `<span class="hint">${esc(f.hint)}</span>` : (f.hintHtml || '');
    const lblIn = `${esc(f.label)}${f.note ? ` <small>${esc(f.note)}</small>` : ''}${f.q ? `<span class="q" data-tip="${esc(f.q)}">?</span>` : ''}`;
    const lbl = `<span class="lbl"${f.title ? ` title="${esc(f.title)}"` : ''}>${lblIn}</span>`;
    const onch = f.onchange ? ` onchange="${f.onchange}"` : '';
    const at = f.attrs ? ` ${f.attrs}` : '';
    const val = f.val === undefined || f.val === null ? '' : String(f.val);
    const row = inr => `<div class="row${f.rowCls ? ` ${f.rowCls}` : ''}"${f.enable ? ` data-enable="${pfx}${f.enable}"` : ''}>${inr}</div>`;
    const optsHtml = epOpts(f);
    switch (f.type || 'text') {
        case 'custom': return f.html();
        // info = a label + hint row with no control (fixed explanations)
        case 'info': return row(`${lbl}${hint}`);
        // prompt = a prompt-override textarea + its "append" checkbox +
        // the show-it reveal of the built-in text it replaces
        case 'prompt': return `<div class="lbl mt10"${f.title ? ` title="${esc(f.title)}"` : ''}>${esc(f.label)}</div>${f.hint ? `<span class="hint">${esc(f.hint)}</span>` : ''}` +
            `<div id="${fid}_defcap" class="hint" hidden>Built-in default:</div>` +
            `<pre id="${fid}_def" class="defpre" hidden></pre>` +
            `<textarea id="${fid}" class="${f.cls || 'ta-s'}"${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}>${esc(val)}</textarea>` +
            `<label class="cb mt4"><input type="checkbox" id="${fid}_app"> ${esc(f.append || 'Append to the built-in prompt')}</label>`;
        case 'textarea': return `<div class="lbl mt10">${lblIn}</div>${hint}<textarea id="${fid}" class="${f.cls || 'ta-m'}"${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}${at}>${esc(val)}</textarea>`;
        // content fields stack label-over-control (the memsettings
        // standalone-field shape); small controls stay .row columns.
        case 'select': return `<div class="lbl mt10">${lblIn}</div>${hint}<select id="${fid}" class="${f.cls || 'wfull'}"${onch}${at}>${optsHtml}</select>`;
        case 'check': return `<label class="row cbrow${f.disabled ? ' phoff' : ''}${f.rowCls ? ` ${f.rowCls}` : ''}"${f.enable ? ` data-enable="${pfx}${f.enable}"` : ''}>${lbl}${hint}<input type="checkbox" id="${fid}"${f.disabled ? ' disabled' : ''}${onch}${val && val !== 'false' && val !== '0' ? ' checked' : ''}></label>`;
        case 'avatar': return `<div class="frow mb6 avrow" id="${fid}_row"><img id="${fid}" class="aimg w140 ptr" src="" onload="this.classList.remove('voff')" onerror="this.classList.add('voff')" title="Change picture" onclick="window.${ns}_avpick('${f.id}')"><div><button onclick="window.${ns}_avpick('${f.id}')">Choose image</button><button class="sec" id="${fid}_del" onclick="window.${ns}_avdel('${f.id}')" hidden>Remove</button></div></div>`;
        // duration = a seconds count split into n×unit controls
        case 'duration': return row(`${lbl}${hint}<span><input type="number" id="${fid}_n" min="0" class="iw56"> <select id="${fid}_u"><option value="60">minutes</option><option value="3600">hours</option><option value="1">seconds</option></select></span>`);
        case 'number': return row(`${lbl}${hint}<input type="number" id="${fid}"${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}${f.step !== undefined ? ` step="${f.step}"` : ''}${f.cls ? ` class="${f.cls}"` : ''}${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}${onch}${at} value="${esc(val)}">`);
        default: return `<div class="lbl mt10">${lblIn}</div>${hint}<input id="${fid}"${f.input ? ` type="${f.input}"` : ''} class="${f.cls || 'wfull'}"${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}${onch}${at} value="${esc(val)}">`;
    }
};
window.pgroupHtml = g =>
    `<div class="panel settings"${g.id ? ` id="${g.id}"` : ''}><div class="pgt">${esc(g.title)}</div>` +
    (g.hint ? `<span class="hint">${esc(g.hint)}</span>` : (g.hintHtml || '')) +
    (g.inner || '') +
    (g.fields || []).map(f => epField(f, g.pfx || '', g.ns || '')).join('') +
    (g.sections || []).map((x, i) => `${i ? '<hr class="sec-hr">' : ''}<h4>${esc(x.title)}</h4>${x.hint ? `<span class="hint">${esc(x.hint)}</span>` : ''}${x.inner || ''}${(x.fields || []).map(f => epField(f, g.pfx || '', g.ns || '')).join('')}`).join('') +
    `</div>`;

/* Single-pick editor page — the full skeleton a management page can't
   drift from: initHead select + actions (creation lives in the picker —
   the newLabel option opens the blank draft), a generated
   .panel.settings editor (pgroups + rows built from a field spec — no
   hand-written field markup), pick state (localStorage mp_<key> + ?id=
   deep-link), the data-edlock view/edit lifecycle and Save/Cancel/Delete
   wiring. A page supplies only what differs:

     initEditorPage({
       key:'agent', title:'Agents', placeholder:'— pick an agent —',
       newLabel:'+ New agent', draftTitle:'New agent',   // picker option
       groups:[{ title:'Basics', hint:'…', fields:[
         {id:'name', label:'Name', hint:'…'},                       // label-over-input
         {id:'n',    label:'Count', type:'number', min, max},       // .row number
         {id:'per',  label:'Perms', type:'select', options:[{v,label,sel}]},
         {id:'on',   label:'On',    type:'check'},                  // .row.cbrow
         {id:'bio',  label:'Bio',   type:'textarea', cls:'ta-m'},   // lbl+hint+textarea
         {id:'av',   type:'avatar'},                            // img + Choose/Remove (value=src)
       ]}],
       fields:    [{id,label,…}],              // fields above the groups
       groups:    [{title, hint|hintHtml, fields|sections}],   // pgroups;
                  // sections make the GROUP an accordion (collapsePanel —
                  // .acc key + open:true default) with the h4 blocks inside
       load:      async () => array of items (your GET),
       me:        async () => requester handle,                     // optional
       labelOf:   a => a.name,                 // select option + editor pick
       titleOf:   a => a.name,                 // edhead title when picked
       itemGroup: a => 'Group label',          // select optgroups   // optional
       viewOnly:  a => a.owner!==me,           // picked item → view, no Edit
       draft:     'edit' | fn | false,        // nothing-picked surface:
                  // fn = page-owned (a wizard); 'edit'/default-with-
                  // newLabel = blank editable draft (+ New is the
                  // picker's first option — its default pick); false =
                  // picker-only empty state
       name:      {label,hint,ph,…},           // the item's name — edhead input
                  // (title↔input swap on edit); never a body field
       values:    a => ({fieldId: a.field,…}), // item → field values
       afterFill: (a,v) => …,   // post-fill hook (build bespoke controls)
       afterLock: a => …,       // post-edlock hook (controls that stay live)
       validate:  v => v.name ? null : 'name is required',          // optional
       save:      (id, v) => create-or-update call — id null = create
       delConfirm:a => `Delete ${a.name}?`, canDelete:(a,me)=>a.owner===me,
       del:       a => delete call,            // all three → Delete btn
       actions:   [{id,label,cls,onclick}],    // extra head actions   // optional
       pk:'cards_id_pk', intro:'…', tailHtml:'…', delLabel:'Off',   // optional
       tabs:[…], barHtml:'…', empty:'…', blankValues:()=>({…}),     // optional
     })

   Field types: text (default — always label-over-input, wfull),
   number/check/avatar = .row controls, select (options array or an HTML
   string like connOpts(); options may be a fn), textarea, duration (n×unit
   pair → writes {n,unit}), prompt (override textarea + append-to-builtin cb
   + show-it reveal, defTxt:()=>string), info (label+hint row, no control),
   custom (html() markup + write(v)/read(v) — bespoke widgets inside the
   spec). f.disabled, f.row, f.cls, f.ph, f.title, f.onchange honoured.

   Avatar staging: __ep_<K>_avstage(fId, b64) hands a pending crop into a
   no-id editor — the bytes upload when the create returns an id.

   Every pick — item or the blank draft — opens locked ([Edit] →
   [Cancel][Save]); the resting state is always view. On a draft, [Edit]
   starts it — save() POSTs when no item is picked, updates when one is. */
window.initEditorPage = cfg => {
    /* Multi-kind: cfg.kinds = { api: {label, ls, groups, fields, load, …}, … }
       swaps the picker's item list + the editor body under a tab row.
       Kind-level cfg keys shadow page-level ones. */
    const K = cfg.key;
    const KINDS = cfg.kinds || null;
    let curKind = KINDS ? (localStorage[KINDS.ls] || Object.keys(KINDS.kinds)[0]) : null;
    const spec = () => KINDS ? { ...cfg, ...KINDS.kinds[curKind] } : cfg;
    const PK = () => spec().pk || 'id';
    const lsKey = () => `mp_${spec().ls || K}`;
    const fid = f => `ep_${K}_f_${f.id}`;
    // The item's name field is template-owned: spec.name declares it, it
    // lives in the edhead (title↔input swap), and registers in FL() like
    // any field so values/save/collect flow unchanged.
    const ufields = () => [...(spec().fields || [])];
    const FL = () => [...(spec().name ? [{ id: 'name', type: 'text', ...spec().name }] : []), ...ufields(), ...(spec().groups || []).flatMap(g => [...(g.fields || []), ...(g.sections || []).flatMap(x => x.fields)])];
    let items = [], me = '';

    const fieldHtml = f => epField(f, `ep_${K}_f_`, `__ep_${K}`);
    const groupHtml = (g, i) => pgroupHtml({ id: `ep_${K}_g_${i}`, ...g, pfx: `ep_${K}_f_`, ns: `__ep_${K}` });
    const bodyHtml = () =>
        ufields().map(fieldHtml).join('') +
        (spec().groups || []).map(groupHtml).join('') +
        (spec().footHtml || '');

    initHead($('pagehead'), {
        title: cfg.title,
        crumbs: cfg.crumbs,
        tabs: KINDS ? Object.entries(KINDS.kinds).map(([k, g]) => ({ id: `ep_${K}_t_${k}`, label: g.label || k, onclick: `window.__ep_${K}_tab('${k}')` })) : cfg.tabs,
        select: { id: `ep_${K}_sel`, onchange: `window.__ep_${K}_pick(this.value)` },
        actions: [
            ...((cfg.del || (KINDS && Object.values(KINDS.kinds).some(g => g.del))) ? [{ id: `ep_${K}_del`, label: cfg.delLabel || 'Delete', cls: 'del', hidden: true, onclick: `window.__ep_${K}_del()` }] : []),
            ...(cfg.actions || []), ...(KINDS ? Object.entries(KINDS.kinds).flatMap(([k, g]) => (g.actions || []).map(a => ({ ...a, 'data-kind': k }))) : [])],
        barHtml: cfg.barHtml,
    });
    $('pagehead').insertAdjacentHTML('afterend',
        `<div id="ep_${K}_editor" class="panel settings" hidden>` +
        `<div class="edhead" data-edlock data-save="__ep_${K}_save" data-cancel="__ep_${K}_cancel"><h3 id="ep_${K}_title"></h3><input id="ep_${K}_f_name" class="edname" hidden></div>` +
        `<input type="hidden" id="ep_${K}_id">` +
        (cfg.intro ? `<span class="hint">${esc(cfg.intro)}</span>` : '') +
        `<div id="ep_${K}_empty" hidden>${cfg.empty || '<span class="hint">Pick one in the bar above.</span>'}</div>` +
        `<div id="ep_${K}_body"></div>` +
        `</div>` + (cfg.tailHtml || ''));
    const panel = $(`ep_${K}_editor`);
    initEdHeads(panel);
    // The item's name lives in the edhead — view shows the h3 title,
    // edit swaps it for the input (the edlock pass enables it). Pages
    // never place a name field themselves — spec.name declares it.
    panel.querySelector('.edhead').addEventListener('editing', e => {
        const inHead = e.detail.on && !!spec().name, ne = $(`ep_${K}_f_name`);
        ne.hidden = !inHead;
        $(`ep_${K}_title`).hidden = inHead;
        if (inHead) { ne.placeholder = spec().name.ph || spec().name.label || spec().draftTitle || 'Name'; ne.title = spec().name.hint || ''; }
    });

    // Kind-scoped actions carry data-kind — only the active kind's show.
    const syncKindBar = () => {
        if (!KINDS) return;
        for (const [k] of Object.entries(KINDS.kinds)) $(`ep_${K}_t_${k}`)?.classList.toggle('on', k === curKind);
        document.querySelectorAll('#pagehead [data-kind]').forEach(el => el.hidden = el.dataset.kind !== curKind);
    };
    window[`__ep_${K}_tab`] = k => { curKind = k; localStorage[KINDS.ls] = k; syncKindBar(); renderBody(); load(); };

    function renderBody() {
        $(`ep_${K}_body`).innerHTML = bodyHtml();
        for (const [i, g] of (spec().groups || []).entries())
            collapsePanel($(g.id || `ep_${K}_g_${i}`), g.acc || `mp_${K}_acc_${g.title}`, g.open);
        for (const f of FL().filter(f => f.type === 'custom' && f.mount)) f.mount(panel);
        for (const f of FL().filter(f => f.type === 'prompt')) {
            const ta = $(fid(f)), cb = $(fid(f) + '_app');
            ta.addEventListener('input', () => cb.disabled = !ta.value.trim());
        }
        spec().ready?.(panel);
    }
    renderBody();
    syncKindBar();


    const pending = {};
    const avApi = cfg.avatarApi || 'cards/avatar';
    window[`__ep_${K}_avpick`] = fId => window.mpAvatarPick((b64, url) => {
        const fld = FL().find(x => x.id === fId), im = $(fid(fld));
        const id = selId();
        if (!id) { pending[fId] = b64; im.src = url; im.classList.remove('voff'); $(fid(fld) + '_del').hidden = false; return; }
        api(avApi, { id, png_b64: b64 }).then(r => r.error ? mpAlert(r.error) : load());
    });
    window[`__ep_${K}_avstage`] = (fId, b64, url) => {
        const fld = FL().find(x => x.id === fId), im = $(fid(fld));
        pending[fId] = b64; im.src = url || ('data:image/png;base64,' + b64);
        im.classList.remove('voff'); $(fid(fld) + '_del').hidden = false;
    };
    window[`__ep_${K}_avdel`] = fId => {
        const fld = FL().find(x => x.id === fId), im = $(fid(fld));
        const id = selId();
        if (!id) { pending[fId] = null; im.src = ''; im.classList.add('voff'); $(fid(fld) + '_del').hidden = true; return; }
        api(avApi, { id, del: true }).then(r => r.error ? mpAlert(r.error) : load());
    };

    const selId = () => Number($(`ep_${K}_id`).value) || 0;
    const item = () => items.find(x => x[PK()] === selId());
    const readVals = () => {
        const v = {};
        for (const f of FL()) {
            if (f.type === 'avatar' || f.type === 'info') continue;
            if (f.type === 'custom') { if (f.read) f.read(v); continue; }
            if (f.type === 'prompt') { v[f.id] = $(fid(f)).value; v[f.id + '_app'] = $(fid(f) + '_app').checked; continue; }
            if (f.type === 'duration') { v[f.id] = Math.max(0, Math.round((Number($(fid(f) + '_n').value) || 0) * (Number($(fid(f) + '_u').value) || 1))); continue; }
            v[f.id] = f.type === 'check' ? $(fid(f)).checked : $(fid(f)).value;
        }
        return v;
    };
    const setVals = v => {
        for (const f of FL()) {
            if (f.type === 'avatar') {
                const im = $(fid(f));
                pending[f.id] = null;
                im.src = v[f.id] || '';
                im.classList.toggle('voff', !v[f.id]);
                $(fid(f) + '_del').hidden = !v[f.id];
            } else if (f.type === 'custom') { f.write?.(v); }
            else if (f.type === 'info') { /* label+hint row — nothing to set */ }
            else if (f.type === 'prompt') {
                const ta = $(fid(f)), cb = $(fid(f) + '_app');
                ta.value = v[f.id] || ''; cb.checked = !!v[f.id + '_app'];
                const d = typeof f.def === 'function' ? f.def() : f.def;
                if (d) { ta.placeholder = d; ta.title = d; const pre = $(fid(f) + '_def'); if (pre) pre.textContent = d; }
                cb.disabled = !ta.value.trim();
                epFactView(ta);
            }
            else if (f.type === 'duration') {
                // biggest clean unit wins, else raw seconds (setDur's rule)
                const secs = Number(v[f.id]) || 0, n = $(fid(f) + '_n'), u = $(fid(f) + '_u');
                for (const x of [3600, 60]) if (secs % x === 0) { n.value = secs / x; u.value = x; break; }
                if (secs % 3600 && secs % 60) { n.value = secs; u.value = 1; }
            }
            else if (f.type === 'check') $(fid(f)).checked = !!v[f.id];
            else if (f.type === 'select') {
                const el = $(fid(f));
                if (typeof f.options === 'function') el.innerHTML = epOpts(f);
                el.value = v[f.id] ?? (typeof f.options === 'function' ? '' : f.options?.find(o => o.sel)?.v ?? f.options?.[0]?.v) ?? '';
            }
            else $(fid(f)).value = v[f.id] ?? '';
        }
    };
    const syncDel = a => { const el = $(`ep_${K}_del`); if (el) { const sp = spec(); el.hidden = !(a && sp.del && (sp.canDelete ? sp.canDelete(a, me) : true)); } };
    const syncActions = a => (spec().syncActions || (() => {}))(a, me);

    function show() { panel.hidden = false; clearDirty(); }
    function edit(a) {
        spec().onEdit?.(a);
        $(`ep_${K}_id`).value = a[PK()];
        $(`ep_${K}_title`).textContent = spec().titleOf(a);
        $(`ep_${K}_body`).hidden = false; $(`ep_${K}_empty`).hidden = true;
        const v = spec().values(a);
        setVals(v);
        spec().afterFill?.(a, v);
        show(); edSetEditing(panel, false); syncDel(a); syncActions(a);
        const eb = panel.querySelector('.edhead .edbtns'); if (eb) eb.hidden = false;
        const ebtn = panel.querySelector('.ededit'); if (ebtn) ebtn.hidden = !!spec().viewOnly?.(a);
        spec().afterLock?.(a);
    }
    function draft() {
        $(`ep_${K}_id`).value = '';
        const sp = spec();
        if (typeof sp.draft === 'function') return sp.draft();
        // + New is the picker's first option — nothing-picked means the
        // editable blank draft. draft:false (or a page with no create
        // option) keeps the picker-only empty state.
        if (sp.draft === 'edit' || (sp.draft !== false && sp.newLabel)) return rawDraft(sp);
        blankState(sp);
    }
    function blankState(sp) {
        // Default: no blank draft — nothing picked shows the empty state;
        // + New (or a spec's own escape) opens the editable form.
        const sel = $(`ep_${K}_sel`); if (sel) sel.value = '0';
        $(`ep_${K}_title`).textContent = sp.emptyTitle || sp.title;
        $(`ep_${K}_body`).hidden = true; $(`ep_${K}_empty`).hidden = false;
        show(); syncDel(null); syncActions(null);
        edSetEditing(panel, false);
        const eb = panel.querySelector('.edhead .edbtns'); if (eb) eb.hidden = true;
    }
    function rawDraft(sp) {
        $(`ep_${K}_id`).value = '';
        const sel = $(`ep_${K}_sel`); if (sel && sel.querySelector('option[value="__new"]')) sel.value = '__new';
        $(`ep_${K}_title`).textContent = sp.draftTitle || `New ${sp.title.toLowerCase().replace(/s$/, '')}`;
        $(`ep_${K}_body`).hidden = false; $(`ep_${K}_empty`).hidden = true;
        setVals(sp.blankValues?.() || {});
        sp.afterFill?.(null, {});
        show(); edSetEditing(panel, true);
        const eb = panel.querySelector('.edhead .edbtns'); if (eb) eb.hidden = false;
        syncDel(null); syncActions(null);
    }

    async function load() {
        const qid = new URLSearchParams(location.search).get('id');
        if (qid) { localStorage[lsKey()] = qid; history.replaceState(null, '', location.pathname); }
        const sp = spec();
        [items, me] = await Promise.all([sp.load(), sp.me ? sp.me() : '']);
        const want = Number(localStorage[lsKey()]) || selId();
        fillSel(`ep_${K}_sel`, items.map(a => ({ id: a[PK()], name: sp.labelOf(a), grp: sp.itemGroup?.(a) })), want, sp.newLabel ? null : sp.placeholder);
        // Creation is the picker's first option — the default pick.
        if (sp.newLabel) $(`ep_${K}_sel`).insertAdjacentHTML('afterbegin', `<option value="__new">${esc(sp.newLabel)}</option>`);
        if (want === 0 && sp.newLabel) $(`ep_${K}_sel`).value = '__new';
        const a = items.find(x => x[PK()] === want);
        a ? edit(a) : draft();
    }

    window[`__ep_${K}_cur`] = () => ({ item: item(), kind: curKind, reload: load });
    window[`__ep_${K}_pick`] = v => {
        if (v === '__new') return window[`__ep_${K}_new`]();
        const id = Number(v);
        localStorage[lsKey()] = id; const a = items.find(x => x[PK()] === id); a ? edit(a) : draft();
    };
    window[`__ep_${K}_raw`] = () => { localStorage[lsKey()] = 0; rawDraft(spec()); };
    window[`__ep_${K}_blank`] = () => { localStorage[lsKey()] = 0; const sp = spec(); sp.newLabel ? rawDraft(sp) : blankState(sp); };
    window[`__ep_${K}_new`] = () => {
        localStorage[lsKey()] = 0;
        const sp = spec();
        $(`ep_${K}_sel`).value = '__new';
        typeof sp.draft === 'function' ? sp.draft() : rawDraft(sp);
        panel.querySelector('input:not([type=hidden]),textarea,select')?.focus();
    };
    window[`__ep_${K}_save`] = async () => {
        const id = selId();
        const v = readVals();
        const sp = spec();
        const bad = sp.validate?.(v); if (bad) return mpAlert(bad);
        const r = await sp.save(id || null, v);
        if (r?.error) return mpAlert(r.error);
        const newId = id || r?.[PK()] || r?.id;
        for (const [fId, b64] of Object.entries(pending))
            if (b64 && newId) await api(avApi, { id: newId, png_b64: b64 });
        mpFlashSaved();
        localStorage[lsKey()] = newId || 0;
        load();
    };
    window[`__ep_${K}_cancel`] = () => { const a = item(); a ? edit(a) : draft(); };
    window[`__ep_${K}_del`] = async () => {
        const a = item(), sp = spec(); if (!a || !sp.del) return;
        if (sp.delConfirm && !await mpConfirm(sp.delConfirm(a), { danger: true, ok: 'Delete' })) return;
        const r = await sp.del(a); if (r?.error) return mpAlert(r.error);
        localStorage[lsKey()] = 0; load();
    };
    load();
};

/* Accordion — wraps each <h4> inside `panel` (plus the siblings up to the
   next h4) into an .acc collapsible section; open sections persist under
   `key` in localStorage, or default to `openDefault` titles on first use.
   setupAcc(document.getElementById('profpanel'), 'mp_mem_acc') */
/* collapsePanel — a group panel as the accordion: its .pgt title becomes
   the .acc-h banner, all other children wrap into .acc-b. Open state
   persists per group in localStorage[key] ('1'/'0'). The inner h4
   sections stay static — the collapse lives at the group tier.
   collapseGroups(root, keyPfx) applies it to every direct .panel child —
   the convention for bespoke editors (tools' secPanels, chat Options). */
window.collapseGroups = (root, keyPfx, defOpen = true) =>
    [...root.children].filter(n => n.classList.contains('panel'))
        .forEach(p => collapsePanel(p, `${keyPfx}${p.querySelector('.pgt')?.textContent.trim()}`, defOpen));
window.collapsePanel = (panel, key, defOpen = true) => {
    if (!panel) return;
    const pgt = panel.querySelector('.pgt');
    if (!pgt) return;
    const stored = localStorage[key];
    let open = stored == null ? !!defOpen : stored === '1';
    const hint = pgt.nextElementSibling?.classList.contains('hint') ? pgt.nextElementSibling : null;
    const h = document.createElement('div'); h.className = 'acc-h'; h.dataset.acc = pgt.textContent.trim();
    const t = document.createElement('div'); t.className = 'acc-t'; t.innerHTML = pgt.innerHTML;
    if (hint) t.append(hint);
    const arrow = document.createElement('span'); arrow.className = 'arrow'; arrow.textContent = '▸';
    h.append(t, arrow);
    const body = document.createElement('div'); body.className = 'acc-b';
    for (const n of [...panel.childNodes]) if (n !== pgt) body.append(n);
    pgt.remove();
    panel.classList.replace('panel', 'acc');
    panel.prepend(h, body);
    const apply = () => { body.classList.toggle('open', open); h.classList.toggle('open', open); };
    h.onclick = () => { open = !open; localStorage[key] = open ? '1' : '0'; apply(); };
    apply();
    // Per-banner Edit / Save / ✕ — SCOPED to this accordion: Edit opens
    // the banner and unlocks only its own fields (the rest of the form
    // stays locked+dimmed); Save/✕ proxy the edhead's own handlers, whose
    // setEditing(false) relocks everything and resets the mini state.
    const edh = panel.closest('[data-dirty]')?.querySelector('.edhead[data-edlock]');
    if (edh) {
        const mini = document.createElement('span'); mini.className = 'accedit';
        const headBtn = t => [...edh.querySelectorAll('.edbtns button')].find(b => b.textContent === t);
        const mk = (label, cls, fn) => {
            const b = document.createElement('button'); b.textContent = label; b.className = cls;
            b.onclick = e => { e.stopPropagation(); fn(); };
            mini.appendChild(b); return b;
        };
        let accEditing = false;
        const accEdit = on => {
            accEditing = on;
            panel.classList.toggle('aced', on);
            if (on) panel.querySelectorAll('[data-edlock]')
                .forEach(el => { el.disabled = false; el.removeAttribute('data-edlock'); });
            else panel.querySelectorAll(':is(input,select,textarea,button):not(.accedit button)')
                .forEach(el => { if (!el.disabled) { el.disabled = true; el.setAttribute('data-edlock', '1'); } });
            panel.querySelectorAll('.defpre').forEach(pre => epFactView($(pre.id.replace(/_def$/, ''))));
            eb.hidden = on; sb.hidden = xb.hidden = !on;
        };
        const eb = mk('Edit', 'sec', () => { open = true; localStorage[key] = '1'; apply(); accEdit(true); });
        const sb = mk('Save', 'act', () => headBtn('Save')?.click());
        const xb = mk('✕', 'del', () => headBtn('Cancel')?.click());
        // 'new' drafts: nothing in the banner — the edhead Save is enough.
        const idEl = panel.closest('[data-dirty]')?.querySelector('input[type="hidden"][id$="_id"]');
        const isDraft = () => panel.closest('[data-dirty]')?.dataset.draft === '1' || (idEl && !idEl.value);
        const sync = on => {
            if (accEditing) return;
            if (isDraft()) { eb.hidden = sb.hidden = xb.hidden = true; return; }
            eb.hidden = on; sb.hidden = xb.hidden = !on;
        };
        // A rename-only edit isn't an edit; the head finishing a global
        // edit (Save/Cancel) resets every banner's local state.
        edh.addEventListener('editing', e => {
            if (!e.detail.on) { accEditing = false; panel.classList.remove('aced'); }
            sync(e.detail.on && !e.detail.rename);
        });
        sync(!edh.parentElement.classList.contains('edview'));
        h.insertBefore(mini, arrow);
    }
};

function setupAcc(panel, key, openDefault = [], { ph = true } = {}) {
    if (!panel) return;
        const stored = localStorage[key];
    let openSet = null; try { openSet = stored == null ? null : new Set(JSON.parse(stored)); } catch { }
    if (!openSet) openSet = new Set(openDefault);
    const saveAcc = () => { localStorage[key] = JSON.stringify([...panel.querySelectorAll('.acc-h.open')].map(h => h.dataset.acc)); };
    for (const h of [...panel.querySelectorAll('h4')]) {
        const wrap = document.createElement('div'); wrap.className = 'acc';
        const header = document.createElement('div'); header.className = 'acc-h';
        header.dataset.acc = h.textContent.trim();
        const title = document.createElement('div'); title.className = 'acc-t';
        title.innerHTML = esc(h.textContent);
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
