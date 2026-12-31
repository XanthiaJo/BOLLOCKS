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
    const NAV = [
        ['Chat', '/'],
        ['Characters', '/characters.html'],
        ['Agents', '/agents.html'],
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
        ['Chat', '/chat.html', 'Per-connection reply budgets — token ceilings and sampling dials'],
        ['Memory profiles', '/memsettings.html', 'Extraction cadence, budgets, prompts and model picks for smart memory'],
        ['Idle chat', '/chatsettings.html', 'Spontaneous-speech and other chat-behavior presets'],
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
        { l: 'Settings · Overview', pg: 'Settings', p: '/settings.html', k: 'settings index sections' },
        { l: 'Connections', pg: 'Settings', p: '/connection.html', k: 'api profiles endpoint llm' },
        { l: 'Chat', pg: 'Settings', p: '/chat.html', k: 'reply budgets token ceilings sampling' },
        { l: 'Memory settings', pg: 'Settings', p: '/memsettings.html', k: 'extraction injection memory profile' },
        { l: 'Idle chat', pg: 'Settings', p: '/chatsettings.html', k: 'banter profile behaviour' },
        { l: 'Tools', pg: 'Settings', p: '/tools.html', k: 'functions web search calling' },
        { l: 'Catch-up recaps', pg: 'Settings', p: '/tldr.html', k: 'tldr summary missed catchup' },
        { l: 'Profile settings', pg: 'Account', p: '/profile.html', k: 'me user account' },
        { l: 'Admin · user management', pg: 'Admin', p: '/admin.html', k: 'users create promote delete', adm: 1 },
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
        { l: 'Extraction profile', pg: 'Memory settings', p: '/memsettings.html', a: 'set_profile', k: 'which llm extracts' },
        { l: 'Extract after every N messages', pg: 'Memory settings', p: '/memsettings.html', a: 'set_every', k: 'extraction cadence' },
        { l: 'Always inject newest N memories', pg: 'Memory settings', p: '/memsettings.html', a: 'set_recent', k: 'pinned recency' },
        { l: 'Memory injection budget', pg: 'Memory settings', p: '/memsettings.html', a: 'set_budget', k: 'tokens' },
        { l: 'Max stored smart memories', pg: 'Memory settings', p: '/memsettings.html', a: 'set_max', k: 'cap total prune' },
        { l: 'Extraction prompt', pg: 'Memory settings', p: '/memsettings.html', a: 'set_prompt', k: 'template override' },
        { l: 'Sweep prompt', pg: 'Memory settings', p: '/memsettings.html', a: 'set_sweepprompt', k: 'template override' },
        { l: 'Sweep with the LLM', pg: 'Memory settings', p: '/memsettings.html', a: 'set_sweep', k: 'dedupe retrospective' },
        { l: 'Sweep every N extractions', pg: 'Memory settings', p: '/memsettings.html', a: 'set_sweep_every', k: 'cadence' },
        { l: 'Track scene state', pg: 'Memory settings', p: '/memsettings.html', a: 'set_state', k: 'snapshot' },
        { l: 'Scene-state prompt', pg: 'Memory settings', p: '/memsettings.html', a: 'set_stateprompt', k: 'template override' },
        { l: 'Max tracked arcs', pg: 'Memory settings', p: '/memsettings.html', a: 'set_max_arcs', k: 'active threads' },
        { l: 'Thread close prompt', pg: 'Memory settings', p: '/memsettings.html', a: 'set_closeprompt', k: 'arc template' },
        { l: 'Thread members prompt', pg: 'Memory settings', p: '/memsettings.html', a: 'set_arcmembersprompt', k: 'arc template' },
        { l: 'Prune dormant after N messages', pg: 'Memory settings', p: '/memsettings.html', a: 'set_prune_msgs', k: 'dormancy consolidation' },
        { l: 'Unified injection', pg: 'Memory settings', p: '/memsettings.html', a: 'set_unified', k: 'single block' },
        { l: 'Memory activity lines', pg: 'Chat', p: '/', a: 'memact', k: 'per pass levels verbose detail off mute indicator' },
        { l: 'Read-only mode', pg: 'Memory settings', p: '/memsettings.html', a: 'set_readonly', k: 'no writes' },
        { l: 'Auto-tune budgets', pg: 'Memory settings', p: '/memsettings.html', a: 'set_autotune', k: 'automatic caps' },
        { l: 'Canon injection budget', pg: 'Memory settings', p: '/memsettings.html', a: 'set_canonbudget', k: 'pinned tokens' },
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
        { l: 'Recap length', pg: 'Catch-up', p: '/tldr.html', k: 'tldr tokens brief detailed' },
        { l: 'Min missed lines', pg: 'Catch-up', p: '/tldr.html', k: 'tldr threshold' },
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
        location = h.e.p + (h.e.a ? '#' + h.e.a : '');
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
                document.querySelector('.hd-tabs[data-pages]')?.insertAdjacentHTML('beforeend',
                    SETTINGS.filter(s => s[3])
                        .map(([label, href]) => `<a class="tab${here === href ? ' on' : ''}" href="${href}">${label}</a>`).join(''));
                // …and the matching index rows on the Overview page.
                document.getElementById('links')?.insertAdjacentHTML('beforeend',
                    SETTINGS.filter(s => s[3])
                        .map(([label, href, desc]) => `<a class="rprof" href="${href}"><div class="txt"><div class="n">${label}</div><div class="m">${desc}</div></div></a>`).join(''));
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

/* Profile-editor machinery shared by the preset pages (memory/chat):
   sel is the picked profile id — 0 = none, -1 = the unsaved "new" draft.
   sel()/setSel() are the page's own state pair so its globals keep working;
   `load` is the page's reload fn, resolved at call time like everything else. */
window.profileEditor = ({ sel, setSel, apiBase, pk, list, blank, fill, collect, delConfirm }) => ({
    select(id) { setSel(id); load(); },
    new() { setSel(-1); load(); },
    cancel() {
        const p = sel() > 0 && list().find(x => x[pk] === sel());
        if (p) { fill(p); return; }
        fill(blank); $('edtitle').textContent = 'New profile';
    },
    async save() {
        if (sel() === -1) {
            const { id: _id, ...body } = collect();
            const r = await api(apiBase, body);
            setSel(r?.id || 0); mpFlashSaved(); load(); return;
        }
        if (!sel()) return;
        await api(apiBase + '/update', collect()); mpFlashSaved(); load();
    },
    async del(id) {
        if (id <= 0) { setSel(0); load(); return; }
        if (confirm(delConfirm)) { if (sel() === id) setSel(0); await api(apiBase + '/delete', { id }); load(); }
    },
});

/* The settings-page load() tail: refill the picker, drop a stale
   selection, open the editor panel on the picked profile or the -1 draft. */
window.syncProfileSel = ({ rows, pk, sel, setSel, delBtn, blank, fill }) => {
    fillSel('profsel', rows.map(p => ({ id: p[pk], name: p.name })), sel > 0 ? sel : 0, '— pick a profile —');
    if (sel > 0 && !rows.some(x => x[pk] === sel)) setSel(0);
    const sp = sel > 0 && rows.find(x => x[pk] === sel) || null;
    $(delBtn).hidden = !sp;
    $('profpanel').hidden = !(sp || sel === -1);
    if (sp) fill(sp); else if (sel === -1) { fill(blank); $('edtitle').textContent = 'New profile'; }
    return sp;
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
   Members / Options / Interface / System / Log panel: tab bars, then one wrapped section
   per panel. (The room picker lives in the header card — see initHead.)
     tabs:     [{id?,label,onclick?,on?}]  kind bar — flat for one .tabs row,
               or [[{…},{…}],[{…}]] nested to stack a row per inner array
     head:     html string between the tab bar and sections
     sections: [{id,title?,wrap?}]         h3 title + <div id> list, always wrapped in .sec
     buttons:  [{label,onclick,cls?}]      full-width actions under the list
     footer:   html string for the trailing <small> caption */
function initSidebar({ tabs = [], sections = [], buttons = [], footer = '', head = '' } = {}) {
    const sb = document.getElementById('sidebar'); if (!sb) return;
    const rows = tabs.length && Array.isArray(tabs[0]) ? tabs : [tabs];
    const tab = t => `<button class="tab${t.on ? ' on' : ''}"${t.id ? ` id="${t.id}"` : ''}${t.onclick ? ` onclick="${t.onclick}"` : ''}>${t.label}</button>`;
    sb.insertAdjacentHTML('beforeend',
        (tabs.length ? rows.map(r => `<div class="tabs">${r.map(tab).join('')}</div>`).join('') : '') +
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
            let setEditing;
            const editBtn = mk('Edit', 'act ededit', () => setEditing(true));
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

/* Shared avatar picker — file → drag-crop-to-square modal → 512px PNG
   b64 via callback. The crop modal is generated once on first use;
   characters.html still ships its own inline copy (same shape). */
let mpAvImg = null, mpAvScale = 1, mpAvSize = 0, mpAvX = 0, mpAvY = 0, mpAvDrag = null, mpAvCb = null;
function mpEnsureCrop() {
    if ($('mpavcrop')) return;
    document.body.insertAdjacentHTML('beforeend',
        `<div id="mpavcrop" class="cropv" hidden><div class="cropc">
          <div class="cap mt0 mb8">Drag to crop — confirm keeps the square</div>
          <div class="rel ib"><img id="mpavimg" draggable="false"><div id="mpavbox"></div></div>
          <div class="mt10">
            <label class="cap ib">Size</label>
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
        img.onerror = () => alert('Could not read that image — HEIC phone photos are not supported, save as JPG or PNG first');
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

/* Single-pick editor page — the full skeleton a management page can't
   drift from: initHead select + actions + newBtn, a generated
   .panel.settings editor (pgroups + rows built from a field spec — no
   hand-written field markup), pick state (localStorage mp_<key> + ?id=
   deep-link), the data-edlock view/edit lifecycle and Save/Cancel/Delete
   wiring. A page supplies only what differs:

     initEditorPage({
       key:'agent', title:'Agents', placeholder:'— pick an agent —',
       newLabel:'+ New agent', draftTitle:'New agent',
       groups:[{ title:'Basics', hint:'…', fields:[
         {id:'name', label:'Name', hint:'…'},                       // label-over-input
         {id:'n',    label:'Count', type:'number', min, max},       // .row number
         {id:'per',  label:'Perms', type:'select', options:[{v,label,sel}]},
         {id:'on',   label:'On',    type:'check'},                  // .row.cbrow
         {id:'bio',  label:'Bio',   type:'textarea', cls:'ta-m'},   // lbl+hint+textarea
         {id:'av',   type:'avatar'},                            // img + Choose/Remove (value=src)
       ]}],
       load:      async () => array of items (your GET),
       me:        async () => requester handle,                     // optional
       labelOf:   a => a.name,                 // select option + editor pick
       titleOf:   a => a.name,                 // edhead title when picked
       values:    a => ({fieldId: a.field,…}), // item → field values
       validate:  v => v.name ? null : 'name is required',          // optional
       save:      (id, v) => create-or-update call — id null = create
       delConfirm:a => `Delete ${a.name}?`, canDelete:(a,me)=>a.owner===me,
       del:       a => delete call,            // all three → Delete btn
       actions:   [{id,label,cls,onclick}],    // extra head actions   // optional
     })

   A picked item opens locked ([Edit] → [Cancel][Save]); the placeholder
   and + New open the same panel as a blank, already-editing draft —
   save() POSTs when no item is picked, updates when one is. */
window.initEditorPage = cfg => {
    const K = cfg.key, lsKey = `mp_${K}`;
    const fid = f => `ep_${K}_f_${f.id}`;
    const FL = cfg.groups.flatMap(g => g.fields);
    let items = [], me = '';

    const fieldHtml = f => {
        const hint = f.hint ? `<span class="hint">${esc(f.hint)}</span>` : '';
        const lbl = `<span class="lbl"${f.title ? ` title="${esc(f.title)}"` : ''}>${esc(f.label)}</span>`;
        switch (f.type || 'text') {
            case 'textarea': return `<div class="lbl mt10">${esc(f.label)}</div>${hint}<textarea id="${fid(f)}" class="${f.cls || 'ta-m'}"${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}></textarea>`;
            // content fields stack label-over-control (the memsettings
            // standalone-field shape); small controls stay .row columns.
            case 'select': return `<div class="lbl mt10">${esc(f.label)}</div>${hint}<select id="${fid(f)}" class="wfull">${(f.options || []).map(o => `<option value="${esc(o.v)}"${o.sel ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
            case 'check': return `<label class="row cbrow">${lbl}${hint}<input type="checkbox" id="${fid(f)}"></label>`;
            case 'avatar': return `<div class="frow mb6" id="${fid(f)}_row"><img id="${fid(f)}" class="aimg w140 ptr" src="" onload="this.classList.remove('voff')" onerror="this.classList.add('voff')" title="Change picture" onclick="window.__ep_${K}_avpick('${f.id}')"><div><button onclick="window.__ep_${K}_avpick('${f.id}')">Choose image</button><button class="sec" id="${fid(f)}_del" onclick="window.__ep_${K}_avdel('${f.id}')" hidden>Remove</button></div></div>`;
            case 'number': return `<div class="row">${lbl}${hint}<input type="number" id="${fid(f)}"${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}></div>`;
            default: return `<div class="lbl mt10">${esc(f.label)}</div>${hint}<input id="${fid(f)}" class="wfull"${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}>`;
        }
    };

    initHead($('pagehead'), {
        title: cfg.title,
        select: { id: `ep_${K}_sel`, onchange: `window.__ep_${K}_pick(Number(this.value))` },
        actions: [
            ...(cfg.del ? [{ id: `ep_${K}_del`, label: 'Delete', cls: 'del', hidden: true, onclick: `window.__ep_${K}_del()` }] : []),
            ...(cfg.actions || [])],
        newBtn: cfg.newLabel ? { label: cfg.newLabel, onclick: `window.__ep_${K}_new()` } : null,
    });
    $('pagehead').insertAdjacentHTML('afterend',
        `<div id="ep_${K}_editor" class="panel settings" hidden>` +
        `<div class="edhead" data-edlock data-save="__ep_${K}_save" data-cancel="__ep_${K}_cancel"><h3 id="ep_${K}_title"></h3></div>` +
        `<input type="hidden" id="ep_${K}_id">` +
        cfg.groups.map(g => `<div class="pgroup"><div class="pgt">${esc(g.title)}</div>${g.hint ? `<span class="hint">${esc(g.hint)}</span>` : ''}${g.fields.map(fieldHtml).join('')}</div>`).join('') +
        `</div>`);
    const panel = $(`ep_${K}_editor`);
    initEdHeads(panel);
    const pending = {};
    const avApi = cfg.avatarApi || 'cards/avatar';
    for (const f of FL.filter(f => f.type === 'avatar')) {
        window[`__ep_${K}_avpick`] = fId => window.mpAvatarPick((b64, url) => {
            const fld = FL.find(x => x.id === fId), im = $(fid(fld));
            const id = selId();
            if (!id) { pending[fId] = b64; im.src = url; im.classList.remove('voff'); $(fid(fld) + '_del').hidden = false; return; }
            api(avApi, { id, png_b64: b64 }).then(r => r.error ? alert(r.error) : load());
        });
        window[`__ep_${K}_avdel`] = fId => {
            const fld = FL.find(x => x.id === fId), im = $(fid(fld));
            const id = selId();
            if (!id) { pending[fId] = null; im.src = ''; im.classList.add('voff'); $(fid(fld) + '_del').hidden = true; return; }
            api(avApi, { id, del: true }).then(r => r.error ? alert(r.error) : load());
        };
    }

    const selId = () => Number($(`ep_${K}_id`).value) || 0;
    const item = () => items.find(x => x.id === selId());
    const readVals = () => Object.fromEntries(FL.filter(f => f.type !== 'avatar')
        .map(f => [f.id, f.type === 'check' ? $(fid(f)).checked : $(fid(f)).value]));
    const setVals = v => {
        for (const f of FL) {
            if (f.type === 'avatar') {
                const im = $(fid(f));
                pending[f.id] = null;
                im.src = v[f.id] || '';
                im.classList.toggle('voff', !v[f.id]);
                $(fid(f) + '_del').hidden = !v[f.id];
            } else if (f.type === 'check') $(fid(f)).checked = !!v[f.id];
            else if (f.type === 'select') $(fid(f)).value = v[f.id] ?? f.options?.find(o => o.sel)?.v ?? f.options?.[0]?.v ?? '';
            else $(fid(f)).value = v[f.id] ?? '';
        }
    };
    const syncDel = a => { if (cfg.del) $(`ep_${K}_del`).hidden = !(a && cfg.canDelete(a, me)); };

    function show() { panel.hidden = false; clearDirty(); }
    function edit(a) {
        $(`ep_${K}_id`).value = a.id;
        $(`ep_${K}_title`).textContent = cfg.titleOf(a);
        setVals(cfg.values(a));
        show(); edSetEditing(panel, false); syncDel(a);
    }
    function draft() {
        $(`ep_${K}_id`).value = '';
        $(`ep_${K}_title`).textContent = cfg.draftTitle || `New ${cfg.title.toLowerCase().replace(/s$/, '')}`;
        setVals(cfg.blankValues?.() || {});
        show(); edSetEditing(panel, true); syncDel(null);
    }

    async function load() {
        const qid = new URLSearchParams(location.search).get('id');
        if (qid) { localStorage[lsKey] = qid; history.replaceState(null, '', location.pathname); }
        [items, me] = await Promise.all([cfg.load(), cfg.me ? cfg.me() : '']);
        const want = Number(localStorage[lsKey]) || selId();
        fillSel(`ep_${K}_sel`, items.map(a => ({ id: a.id, name: cfg.labelOf(a) })), want, cfg.placeholder);
        const a = items.find(x => x.id === want);
        a ? edit(a) : draft();
    }

    window[`__ep_${K}_pick`] = id => { localStorage[lsKey] = id; const a = items.find(x => x.id === id); a ? edit(a) : draft(); };
    window[`__ep_${K}_new`] = () => { localStorage[lsKey] = 0; draft(); panel.querySelector('input:not([type=hidden]),textarea,select')?.focus(); };
    window[`__ep_${K}_save`] = async () => {
        const id = selId();
        const v = readVals();
        const bad = cfg.validate?.(v); if (bad) return alert(bad);
        const r = await cfg.save(id || null, v);
        if (r?.error) return alert(r.error);
        const newId = id || r?.id;
        for (const [fId, b64] of Object.entries(pending))
            if (b64 && newId) await api(avApi, { id: newId, png_b64: b64 });
        mpFlashSaved();
        localStorage[lsKey] = newId || 0;
        load();
    };
    window[`__ep_${K}_cancel`] = () => { const a = item(); a ? edit(a) : draft(); };
    if (cfg.del) window[`__ep_${K}_del`] = async () => {
        const a = item(); if (!a) return;
        if (!confirm(cfg.delConfirm(a))) return;
        const r = await cfg.del(a); if (r?.error) return alert(r.error);
        localStorage[lsKey] = 0; load();
    };
    load();
};

/* Accordion — wraps each <h4> inside `panel` (plus the siblings up to the
   next h4) into an .acc collapsible section; open sections persist under
   `key` in localStorage, or default to `openDefault` titles on first use.
   setupAcc(document.getElementById('profpanel'), 'mp_mem_acc') */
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
