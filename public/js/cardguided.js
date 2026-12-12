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

// Slider 0..4; neutral (2) is a real position too — it emits an explicit
// "neither X nor Y" so an untouched slider still registers as a trait.
const traitDesc = (ax, v) =>
    v < 2 ? `${v ? 'somewhat' : 'very'} ${ax.l}`
        : v > 2 ? `${v === 3 ? 'somewhat' : 'very'} ${ax.r}`
            : `neither ${ax.l} nor ${ax.r}`;

const GP_LABEL = /^\s*(traits?|likes|dislikes|hobbies|speech quirks|quirks|favou?rite colou?r)\s*:\s*(.*)$/im;

// List questions are chip lists in the UI but plain comma lists in the
// text — "Likes: tea, rain" round-trips to two chips.
const GP_LISTS = ['likes', 'dislikes', 'hobbies', 'quirks'];

function gpParse(text) {
    const st = { axes: TRAIT_AXES.map(() => 2), extraTraits: [], likes: [], dislikes: [], hobbies: [], quirks: [], favColour: '', notes: '' };
    const notes = [];
    for (const line of String(text || '').split('\n')) {
        const m = line.match(GP_LABEL);
        if (!m) { notes.push(line); continue; }
        const label = m[1].toLowerCase(), val = m[2].trim();
        if (label.startsWith('trait')) {
            for (const tok of val.split(',').map(t => t.trim()).filter(Boolean)) {
                const t = tok.toLowerCase();
                let hit = false;
                TRAIT_AXES.forEach((ax, i) => {
                    if (t === `very ${ax.l}`) { st.axes[i] = 0; hit = true; }
                    else if (t === `somewhat ${ax.l}`) { st.axes[i] = 1; hit = true; }
                    else if (t === `neither ${ax.l} nor ${ax.r}`) { st.axes[i] = 2; hit = true; }
                    else if (t === `somewhat ${ax.r}`) { st.axes[i] = 3; hit = true; }
                    else if (t === `very ${ax.r}`) { st.axes[i] = 4; hit = true; }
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
    const traits = st.axes.map((v, i) => traitDesc(TRAIT_AXES[i], v)).filter(Boolean).concat(st.extraTraits || []);
    const lines = [];
    if (traits.length) lines.push('Traits: ' + traits.join(', '));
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
    for (const [i, ax] of TRAIT_AXES.entries()) {
        const row = document.createElement('div'); row.className = 'gslider';
        const head = document.createElement('div'); head.className = 'gshead';
        const cap = s => s[0].toUpperCase() + s.slice(1);
        const dl = document.createElement('span'); dl.textContent = cap(ax.l);
        const dd = document.createElement('span'); dd.className = 'gdesc';
        const dr = document.createElement('span'); dr.textContent = cap(ax.r);
        head.append(dl, dd, dr);
        const rng = document.createElement('input');
        rng.type = 'range'; rng.min = 0; rng.max = 4; rng.step = 1; rng.value = st.axes[i];
        const upd = () => { st.axes[i] = +rng.value; dd.textContent = st.axes[i] === 2 ? 'neutral' : traitDesc(ax, st.axes[i]); };
        rng.oninput = upd; upd();
        row.append(head, rng);
        container.append(row);
    }
    // Chip-list questions — one item per answer, Enter or Add commits it.
    // Easier to fill than a prose field and compiles to the same text.
    const listField = (cap, key, ph) => {
        const l = document.createElement('label'); l.className = 'cap'; l.textContent = cap;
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
    const ql = document.createElement('label'); ql.className = 'cap'; ql.textContent = 'Favourite colour';
    const qi = document.createElement('input'); qi.value = st.favColour; qi.placeholder = 'pick one';
    qi.oninput = () => { st.favColour = qi.value; };
    container.append(ql, qi);
    const nl = document.createElement('label'); nl.className = 'cap'; nl.textContent = 'Extra personality notes — anything the boxes missed';
    const nt = document.createElement('textarea'); nt.value = st.notes;
    nt.oninput = () => { st.notes = nt.value; };
    container.append(nl, nt);
}

/* Example dialogue as rows: {t:'line',speaker,text} + {t:'brk'} scene
   breaks. Speaker is free text ({{char}}/{{user}} or a literal name) so
   imported cards round-trip; lines that don't match a "Name:" pattern or
   a <START> are preserved in a trailing verbatim block. */

// Shown when a card has no example dialogue yet: a starter pair that
// demonstrates the format ({{user}} asks, {{char}} answers with action +
// speech). Rows carry `ex` — they render muted and gmCompile skips them
// until the user edits one, so the template never lands in a saved card.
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
    if (!st.rows.length && !st.tail) st.rows = GM_SEED.map(r => ({ ...r, ex: true }));
    return st;
}

function gmCompile(st) {
    const body = st.rows
        .map(r => r.ex ? '' : r.t === 'brk' ? '<START>'
            : r.text.trim() ? `${r.speaker.trim() || '{{char}}'}: ${r.text}` : '')
        .filter(Boolean).join('\n');
    return st.tail.trim() ? (body ? body + '\n' : '') + st.tail.trim() : body;
}

const gmStructured = text =>
    String(text || '').split('\n').every(l => !l.trim() || l.trim() === '<START>' || /^\s*[^:\n]{1,40}:/.test(l));

function buildRowsUI(container, st) {
    const draw = () => {
        container.innerHTML = '';
        let excap = null;
        const unex = (r, d) => { r.ex = false; d.classList.remove('gex'); if (excap && !st.rows.some(x => x.ex)) excap.remove(); };
        if (st.rows.some(r => r.ex)) {
            excap = document.createElement('div'); excap.className = 'cap gexcap';
            excap.textContent = "Example — edit these to make them yours; untouched they aren't saved";
            container.append(excap);
        }
        for (const [i, r] of st.rows.entries()) {
            if (r.t === 'brk') {
                const d = document.createElement('div'); d.className = 'gbreak';
                const s = document.createElement('span'); s.textContent = '——— new example ———';
                const x = document.createElement('button'); x.className = 'sec'; x.textContent = '×';
                x.title = 'Remove break';
                x.onclick = () => { st.rows.splice(i, 1); draw(); };
                d.append(s, x); container.append(d); continue;
            }
            const d = document.createElement('div'); d.className = 'grow-line' + (r.ex ? ' gex' : '');
            const sp = document.createElement('input'); sp.className = 'sp';
            sp.value = r.speaker; sp.placeholder = '{{char}}'; sp.title = 'Speaker — {{char}}, {{user}}, or a name';
            sp.oninput = () => { r.speaker = sp.value; unex(r, d); };
            const tx = document.createElement('input'); tx.className = 'tx';
            tx.value = r.text; tx.placeholder = 'what they say or do';
            tx.oninput = () => { r.text = tx.value; unex(r, d); };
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
            const tl = document.createElement('label'); tl.className = 'cap';
            tl.textContent = 'Unparsed lines — kept as-is and appended to the example';
            const tt = document.createElement('textarea'); tt.value = st.tail;
            tt.oninput = () => { st.tail = tt.value; };
            container.append(tl, tt);
        }
    };
    draw();
}
