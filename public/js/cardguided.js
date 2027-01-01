// Guided card authoring — shared by the character editor's guided mode and
// the new-character wizard. Everything compiles down to the same
// personality / mes_example text fields, so prompt assembly and ST card
// import/export are untouched.
//
// Compiled personality uses labeled lines (Traits:, Likes:, …) which parse
// back losslessly: recognized trait tokens refill the sliders, anything
// unrecognized is preserved — extra trait tokens re-emit on the Traits
// line, unmatched content lands in the notes box verbatim.

const TRAIT_AXES = [
    { l: 'shy', r: 'confident' },
    { l: 'introverted', r: 'extroverted' },
    { l: 'pessimistic', r: 'optimistic' },
    { l: 'calm', r: 'energetic' },
    { l: 'serious', r: 'playful' },
    { l: 'cautious', r: 'bold' },
    { l: 'arty', r: 'technical' },
];

// Extra axes offered by the "add a trait slider" picker. Their trait
// tokens round-trip without an Axes line because the pair is known here.
const EXTRA_AXES = [
    { l: 'gentle', r: 'harsh' },
    { l: 'humble', r: 'arrogant' },
    { l: 'patient', r: 'impatient' },
    { l: 'affectionate', r: 'aloof' },
    { l: 'orderly', r: 'chaotic' },
    { l: 'obedient', r: 'rebellious' },
    { l: 'forgiving', r: 'vindictive' },
    { l: 'curious', r: 'indifferent' },
    { l: 'mature', r: 'childish' },
    { l: 'lazy', r: 'hardworking' },
    { l: 'trusting', r: 'suspicious' },
    { l: 'emotional', r: 'stoic' },
    { l: 'polite', r: 'rude' },
    { l: 'selfless', r: 'selfish' },
    { l: 'dreamy', r: 'practical' },
    { l: 'stubborn', r: 'flexible' },
];
const AXIS_POOL = TRAIT_AXES.concat(EXTRA_AXES);
const isPoolAxis = (l, r) => AXIS_POOL.some(a => a.l === l && a.r === r);

// Slider 0..4; neutral (2) is a real position too — it emits an explicit
// "neither X nor Y" so an untouched slider still registers as a trait.
const traitDesc = (ax, v) =>
    v < 2 ? `${v ? 'somewhat' : 'very'} ${ax.l}`
        : v > 2 ? `${v === 3 ? 'somewhat' : 'very'} ${ax.r}`
            : `neither ${ax.l} nor ${ax.r}`;

const GP_LABEL = /^\s*(traits?|axes|likes|dislikes|hobbies|speech quirks|quirks|favou?rite colou?r)\s*:\s*(.*)$/im;

// List questions are chip lists in the UI but plain comma lists in the
// text — "Likes: tea, rain" round-trips to two chips.
const GP_LISTS = ['likes', 'dislikes', 'hobbies', 'quirks'];

function gpParse(text) {
    // st.axes entries are {l, r, v} — v is the slider position 0..4.
    const st = { axes: TRAIT_AXES.map(a => ({ ...a, v: 2 })), extraTraits: [], likes: [], dislikes: [], hobbies: [], quirks: [], favColour: '', notes: '' };
    const lines = String(text || '').split('\n');
    // Pass 1: "Axes: left—right" lines declare custom slider pairs so
    // their trait tokens can round-trip onto sliders, not extraTraits.
    for (const line of lines) {
        const m = line.match(/^\s*axes\s*:\s*(.*)$/i);
        if (!m) continue;
        for (const p of m[1].split(',')) {
            const [l, r] = p.split('—').map(s => s.trim().toLowerCase());
            if (l && r && !isPoolAxis(l, r)) st.axes.push({ l, r, v: 2 });
        }
    }
    const known = AXIS_POOL.concat(st.axes.slice(TRAIT_AXES.length));
    const notes = [];
    for (const line of lines) {
        const m = line.match(GP_LABEL);
        if (!m) { notes.push(line); continue; }
        const label = m[1].toLowerCase(), val = m[2].trim();
        if (label === 'axes') continue; // consumed above
        if (label.startsWith('trait')) {
            for (const tok of val.split(',').map(t => t.trim()).filter(Boolean)) {
                const t = tok.toLowerCase();
                let hit = false;
                known.forEach(ax => {
                    let v = -1;
                    if (t === `very ${ax.l}`) v = 0;
                    else if (t === `somewhat ${ax.l}`) v = 1;
                    else if (t === `neither ${ax.l} nor ${ax.r}`) v = 2;
                    else if (t === `somewhat ${ax.r}`) v = 3;
                    else if (t === `very ${ax.r}`) v = 4;
                    if (v < 0) return;
                    hit = true;
                    const cur = st.axes.findIndex(a => a.l === ax.l && a.r === ax.r);
                    if (cur >= 0) st.axes[cur].v = v;
                    else st.axes.push({ ...ax, v }); // pool axis added back by old text
                });
                if (!hit) st.extraTraits.push(tok);
            }
        } else if (label === 'quirks' || label === 'speech quirks') st.quirks = val.split(',').map(s => s.trim()).filter(Boolean);
        else if (/^favou?rite colou?r$/.test(label)) st.favColour = val;
        else st[label] = val.split(',').map(s => s.trim()).filter(Boolean); // likes | dislikes | hobbies
    }
    st.notes = notes.join('\n').replace(/^\n+|\n+$/g, '');
    return st;
}

function gpCompile(st) {
    const traits = st.axes.map(a => traitDesc(a, a.v)).filter(Boolean).concat(st.extraTraits || []);
    const custom = st.axes.filter(a => !isPoolAxis(a.l, a.r));
    const lines = [];
    if (traits.length) lines.push('Traits: ' + traits.join(', '));
    if (custom.length) lines.push('Axes: ' + custom.map(a => `${a.l}—${a.r}`).join(', '));
    for (const k of GP_LISTS) {
        const items = st[k].map(s => s.trim()).filter(Boolean);
        if (items.length) lines.push((k === 'quirks' ? 'Speech quirks' : k[0].toUpperCase() + k.slice(1)) + ': ' + items.join(', '));
    }
    if (st.favColour.trim()) lines.push('Favourite colour: ' + st.favColour.trim());
    if (st.notes.trim()) lines.push(st.notes.trim());
    return lines.join('\n');
}

// Guided is the sensible default view when the text is empty or already
// uses our labels; pure prose (e.g. an imported card) opens in raw.
const gpStructured = text => !String(text || '').trim() || GP_LABEL.test(text);

// Renders the sliders + question inputs + notes box into `container`,
// mutating `st` as the user edits.
function buildPersonalityUI(container, st) {
    container.innerHTML = '';
    const cap = s => s[0].toUpperCase() + s.slice(1);
    const sliderBox = document.createElement('div');
    container.append(sliderBox);
    const drawSliders = () => {
        sliderBox.innerHTML = '';
        for (const [i, ax] of st.axes.entries()) {
            const row = document.createElement('div'); row.className = 'frow ftop mt4 mb10';
            const body = document.createElement('div'); body.className = 'grow';
            const head = document.createElement('div'); head.className = 'gshead';
            const dl = document.createElement('span'); dl.textContent = cap(ax.l);
            const dd = document.createElement('span'); dd.className = 'gdesc';
            const dr = document.createElement('span'); dr.textContent = cap(ax.r);
            head.append(dl, dd, dr);
            const rng = document.createElement('input');
            rng.type = 'range'; rng.min = 0; rng.max = 4; rng.step = 1; rng.value = ax.v;
            const upd = () => { ax.v = +rng.value; dd.textContent = ax.v === 2 ? 'neutral' : traitDesc(ax, ax.v); };
            rng.oninput = upd; upd();
            body.append(head, rng);
            const x = document.createElement('button'); x.className = 'gchipx';
            x.textContent = '×'; x.title = 'Remove this slider';
            x.onclick = () => { st.axes.splice(i, 1); drawSliders(); };
            row.append(body, x);
            sliderBox.append(row);
        }
        // "Add a trait slider" — pick from unused pool axes, or define a
        // custom pair (round-trips via the compiled "Axes:" line).
        const addBtn = document.createElement('button');
        addBtn.className = 'sec'; addBtn.textContent = '+ Add a trait slider';
        const pick = document.createElement('div'); pick.className = 'frow fwrap mt6 mb10';
        addBtn.onclick = () => { pick.hidden = !pick.hidden; };
        pick.hidden = true;
        for (const ax of AXIS_POOL) {
            if (st.axes.some(a => a.l === ax.l && a.r === ax.r)) continue;
            const b = document.createElement('button'); b.className = 'sec';
            b.textContent = `${cap(ax.l)} ↔ ${cap(ax.r)}`;
            b.onclick = () => { st.axes.push({ ...ax, v: 2 }); drawSliders(); };
            pick.append(b);
        }
        const cw = document.createElement('div'); cw.className = 'gaxcustom';
        const li = document.createElement('input'); li.placeholder = 'left end, e.g. magical';
        const ri = document.createElement('input'); ri.placeholder = 'right end, e.g. mundane';
        const cb = document.createElement('button'); cb.className = 'sec'; cb.textContent = '+ Add';
        cb.onclick = () => {
            const l = li.value.trim().toLowerCase(), r = ri.value.trim().toLowerCase();
            if (!l || !r || st.axes.some(a => a.l === l && a.r === r)) return;
            st.axes.push({ l, r, v: 2 }); drawSliders();
        };
        cw.append(li, ri, cb);
        pick.append(cw);
        sliderBox.append(addBtn, pick);
    };
    drawSliders();
    // Chip-list questions — one item per answer, Enter or Add commits it.
    // Easier to fill than a prose field and compiles to the same text.
    const listField = (cap, key, ph) => {
        const l = document.createElement('label'); l.className = 'lbl mt10'; l.textContent = cap;
        const box = document.createElement('div'); box.className = 'glist';
        const draw = () => {
            box.innerHTML = '';
            st[key].forEach((item, i) => {
                const c = document.createElement('span'); c.className = 'gchip';
                c.append(document.createTextNode(item));
                const x = document.createElement('button'); x.className = 'gchipx'; x.textContent = '×';
                x.title = 'Remove';
                x.onclick = () => { st[key].splice(i, 1); draw(); };
                c.append(x); box.append(c);
            });
            const inp = document.createElement('input'); inp.className = 'glist-add'; inp.placeholder = ph;
            const add = () => {
                const v = inp.value.trim();
                if (v) st[key].push(v);
                inp.value = ''; draw(); inp.focus();
            };
            inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
            const btn = document.createElement('button'); btn.className = 'sec'; btn.textContent = '+ Add';
            btn.onclick = add;
            box.append(inp, btn);
        };
        draw();
        container.append(l, box);
    };
    listField('Likes', 'likes', 'one thing at a time — tea, rain on windows…');
    listField('Dislikes', 'dislikes', 'pet peeves, things they avoid');
    listField('Hobbies', 'hobbies', 'how they spend free time');
    listField('Speech quirks', 'quirks', 'catchphrases, verbal habits');
    const ql = document.createElement('label'); ql.className = 'lbl mt10'; ql.textContent = 'Favourite colour';
    const qi = document.createElement('input'); qi.value = st.favColour; qi.placeholder = 'pick one';
    qi.oninput = () => { st.favColour = qi.value; };
    container.append(ql, qi);
    const nl = document.createElement('label'); nl.className = 'lbl mt10'; nl.textContent = 'Extra personality notes — anything the boxes missed';
    const nt = document.createElement('textarea'); nt.className = 'ta-m'; nt.value = st.notes;
    nt.oninput = () => { st.notes = nt.value; };
    container.append(nl, nt);
}

/* Example dialogue as rows: {t:'line',speaker,text} + {t:'brk'} scene
   breaks. Speaker is free text ({{char}}/{{user}} or a literal name) so
   imported cards round-trip; lines that don't match a "Name:" pattern or
   a <START> are preserved in a trailing verbatim block. */

// Shown in the rows view while a card has no rows yet — a static
// illustration of the format, never part of the row state, so it can
// never compile into a card.
const GM_SEED = [
    { t: 'line', speaker: '{{user}}', text: 'Hey — is this seat taken?' },
    { t: 'line', speaker: '{{char}}', text: '*glances up, marks the page* All yours.' },
];

function gmParse(text) {
    const st = { rows: [], tail: '' };
    const tail = [];
    for (const line of String(text || '').split('\n')) {
        if (line.trim() === '<START>') { st.rows.push({ t: 'brk' }); continue; }
        const m = line.match(/^\s*([^:\n]{1,40}):\s*(.*)$/);
        if (m) st.rows.push({ t: 'line', speaker: m[1].trim(), text: m[2] });
        else tail.push(line);
    }
    st.tail = tail.join('\n').replace(/^\n+|\n+$/g, '');
    return st;
}

function gmCompile(st) {
    const body = st.rows
        .map(r => r.t === 'brk' ? '<START>'
            : r.text.trim() ? `${r.speaker.trim() || '{{char}}'}: ${r.text}` : '')
        .filter(Boolean).join('\n');
    return st.tail.trim() ? (body ? body + '\n' : '') + st.tail.trim() : body;
}

const gmStructured = text =>
    String(text || '').split('\n').every(l => !l.trim() || l.trim() === '<START>' || /^\s*[^:\n]{1,40}:/.test(l));

function buildRowsUI(container, st) {
    const draw = () => {
        container.innerHTML = '';
        if (!st.rows.length) {
            const eb = document.createElement('div'); eb.className = 'gexbox';
            const c = document.createElement('div'); c.className = 'cap gexcap';
            c.textContent = 'For example — your rows will look like this:';
            eb.append(c);
            for (const r of GM_SEED) {
                const l = document.createElement('div'); l.className = 'wzline';
                const b = document.createElement('b'); b.textContent = r.speaker + ':';
                l.append(b, document.createTextNode(' ' + r.text));
                eb.append(l);
            }
            container.append(eb);
        }
        for (const [i, r] of st.rows.entries()) {
            if (r.t === 'brk') {
                const d = document.createElement('div'); d.className = 'frow txf fs85 mt6 mb6';
                const s = document.createElement('span'); s.textContent = '——— new example ———';
                const x = document.createElement('button'); x.className = 'sec shrink0'; x.textContent = '×';
                x.title = 'Remove break';
                x.onclick = () => { st.rows.splice(i, 1); draw(); };
                d.append(s, x); container.append(d); continue;
            }
            const d = document.createElement('div'); d.className = 'grow-line';
            const sp = document.createElement('input'); sp.className = 'sp';
            sp.value = r.speaker; sp.placeholder = '{{char}}'; sp.title = 'Speaker — {{char}}, {{user}}, or a name';
            sp.oninput = () => { r.speaker = sp.value; };
            const tx = document.createElement('input'); tx.className = 'tx';
            tx.value = r.text; tx.placeholder = 'what they say or do';
            tx.oninput = () => { r.text = tx.value; };
            const x = document.createElement('button'); x.className = 'sec'; x.textContent = '×';
            x.title = 'Remove line';
            x.onclick = () => { st.rows.splice(i, 1); draw(); };
            d.append(sp, tx, x); container.append(d);
        }
        const bar = document.createElement('div'); bar.className = 'grow-bar';
        const mk = (label, fn) => {
            const b = document.createElement('button'); b.className = 'sec'; b.textContent = label;
            b.onclick = fn; return b;
        };
        bar.append(
            mk('+ {{user}} line', () => { st.rows.push({ t: 'line', speaker: '{{user}}', text: '' }); draw(); }),
            mk('+ {{char}} line', () => { st.rows.push({ t: 'line', speaker: '{{char}}', text: '' }); draw(); }),
            mk('+ scene break', () => { st.rows.push({ t: 'brk' }); draw(); }),
        );
        container.append(bar);
        if (st.tail.trim()) {
            const tl = document.createElement('label'); tl.className = 'lbl mt10';
            tl.textContent = 'Unparsed lines — kept as-is and appended to the example';
            const tt = document.createElement('textarea'); tt.className = 'ta-m'; tt.value = st.tail;
            tt.oninput = () => { st.tail = tt.value; };
            container.append(tl, tt);
        }
    };
    draw();
}
