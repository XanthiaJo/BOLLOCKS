// Style contract — the enforcement half of docs/style.md. The frontend's
// styling lives in public/css/layout.css; markup and JS-built HTML use the
// shared vocabulary (utilities, components, .pg-* page sections). These
// tests stop the drift patterns that kept recurring:
//   1. <style> blocks in page markup   → page rules belong in a .pg-* section
//   2. style="..." attributes          → use the utility/component vocabulary
//   3. hardcoded colors                → colors are tokens in :root
//   4. unscoped page selectors         → page rules carry the .pg-* prefix
// Each rule lists its exceptions inline; adding one needs a why comment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const files = (ext) => fs.readdirSync(PUB, { recursive: true })
    .filter(f => ext.some(e => f.endsWith(e)))
    .map(f => f.replaceAll('\\', '/'));

// login.html is the one page served without a session — it must stay
// self-contained, so it keeps its inline <style> and its own tokens.
const SELF_CONTAINED = ['login.html'];

test('no <style> blocks in page markup (login.html excepted)', () => {
    const bad = files(['.html'])
        .filter(f => !SELF_CONTAINED.includes(f))
        .filter(f => /<style[\s>]/.test(fs.readFileSync(path.join(PUB, f), 'utf8')));
    assert.deepEqual(bad, []);
});

test('no style= attributes in html or js', () => {
    const bad = files(['.html', '.js'])
        .filter(f => !SELF_CONTAINED.includes(f))
        .filter(f => /\bstyle=["']/.test(fs.readFileSync(path.join(PUB, f), 'utf8')));
    assert.deepEqual(bad, []);
});

test('js toggles visibility via hidden/.voff, not style.display/visibility', () => {
    const bad = files(['.html', '.js'])
        .filter(f => !SELF_CONTAINED.includes(f))
        .filter(f => /\.style\.(display|visibility)\b/.test(fs.readFileSync(path.join(PUB, f), 'utf8')));
    assert.deepEqual(bad, []);
});

// eslint's no-alert covers .js; .html inline scripts are beyond its reach —
// this is the html half of the same rule.
test('inline scripts never call native dialogs — mpDialog wrappers only', () => {
    const bad = files(['.html'])
        .filter(f => !SELF_CONTAINED.includes(f))
        .filter(f => fs.readFileSync(path.join(PUB, f), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .split('\n')
            .some(l => /\b(alert|confirm|prompt)\s*\(/.test(l.split('//')[0])));
    assert.deepEqual(bad, []);
});

test('colors come from tokens — no literals outside :root defs or data URIs', () => {
    const bad = [];
    for (const f of files(['.css'])) {
        for (const [i, line] of fs.readFileSync(path.join(PUB, f), 'utf8').split('\n').entries()) {
            const code = line.replace(/\/\*.*?\*\//g, '');
            if (/--[\w-]+\s*:/.test(code)) continue;        // token definition line
            if (code.includes('data:image')) continue;      // inlined svg data uri
            if (/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(code)) bad.push(`${f}:${i + 1}`);
        }
    }
    assert.deepEqual(bad, []);
});

test('page-section rules are self-scoped or carry the .pg- prefix', () => {
    // Page sections are delimited by `/* ===== <page>.html ===== */`
    // headers. A rule in one is allowed unprefixed when some class/id in
    // its selector is used only by that page (so it can't match anywhere
    // else); otherwise — bare element leads, shared class/id names,
    // multi-page ids like #editor — it must carry the .pg-* scope.
    const css = fs.readFileSync(path.join(PUB, 'css/layout.css'), 'utf8');
    const shared = css.split('/* ===== ')[0];
    const sharedNames = new Set([...shared.matchAll(/[.#]([\w-]+)/g)].map(m => m[1]));
    // page class -> the html + js files that page alone uses
    const PAGES = {
        'pg-chat': ['index.html', 'js/app.js', 'js/msglist.js', 'js/composer.js',
            'js/debug.js', 'js/roomopt.js', 'js/emoji.js', 'js/tts.js', 'js/stt.js', 'js/badge.js'],
        'pg-chars': ['characters.html', 'js/characters.js', 'js/cardguided.js'],
        'pg-conn': ['connection.html', 'js/connection.js'],
        'pg-world': ['world.html'],
        'pg-profile': ['profile.html'],
        'pg-tools': ['tools.html', 'js/tools.js'],
    };
    const pageFiles = new Set(Object.values(PAGES).flat());
    const sharedText = fs.readFileSync(path.join(PUB, 'js/layout.js'), 'utf8');
    // styleguide.html deliberately borrows every page's class names for
    // its demos — a name appearing there doesn't disqualify uniqueness.
    const otherText = fs.readdirSync(PUB, { recursive: true })
        .map(String).map(f => f.replaceAll('\\', '/'))
        .filter(f => /\.(html|js)$/.test(f) && !pageFiles.has(f)
            && f !== 'js/layout.js' && f !== 'login.html' && f !== 'styleguide.html')
        .map(f => fs.readFileSync(path.join(PUB, f), 'utf8')).join('');
    const usedElsewhere = new Set([...sharedText.matchAll(/[\w-]+/g), ...otherText.matchAll(/[\w-]+/g)]
        .map(m => m[0]));
    const pageUse = {};
    for (const [pg, fl] of Object.entries(PAGES)) {
        pageUse[pg] = new Set([...fl.map(f => {
            try { return fs.readFileSync(path.join(PUB, f), 'utf8'); } catch { return ''; }
        }).join('').matchAll(/[\w-]+/g)].map(m => m[0]));
    }
    const unique = (n, pg) => !sharedNames.has(n) && !usedElsewhere.has(n) && pageUse[pg].has(n);
    const bad = [];
    let pg = null;
    for (const [i, line] of css.split('\n').entries()) {
        const hdr = line.match(/\/\* ===== [\w.]+ — page rules carry the \.([\w-]+) scope ===== \*\//);
        if (hdr) { pg = hdr[1]; continue; }
        if (line.startsWith('/* =====') || line.startsWith('/* -----')) pg = null;
        const open = line.indexOf('{');
        if (!pg || open < 0 || line.trim().startsWith('@')) continue;
        for (const sel of line.slice(0, open).split(',')) {
            const core = sel.replace(/\/\*.*?\*\//g, '').trim();
            if (!core) continue;
            if (core.startsWith('.' + pg + ' ') || core === '.' + pg) continue;
            const names = [...core.matchAll(/[.#]([\w-]+)/g)].map(m => m[1]);
            if (!names.some(n => unique(n, pg))) bad.push(`${i + 1}: ${core}`);
        }
    }
    assert.deepEqual(bad, []);
});

test('custom properties are defined only in :root or data-theme token blocks', () => {
    const css = fs.readFileSync(path.join(PUB, 'css/layout.css'), 'utf8');
    const bad = [];
    let inRoot = false;
    for (const [i, line] of css.split('\n').entries()) {
        if (line.includes(':root') || line.includes('[data-theme')) inRoot = true;
        else if (inRoot && /^\s*}/.test(line)) inRoot = false;
        else if (!inRoot && /--[\w-]+\s*:/.test(line) && !line.includes('var(')) bad.push(`${i + 1}: ${line.trim()}`);
    }
    assert.deepEqual(bad, []);
});

test('THEMES in layout.js and css data-theme blocks stay in sync', () => {
    const css = fs.readFileSync(path.join(PUB, 'css/layout.css'), 'utf8');
    const js = fs.readFileSync(path.join(PUB, 'js/layout.js'), 'utf8');
    const cssThemes = [...new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '')
        .matchAll(/html\[data-theme="([\w-]+)"\]/g)].map(m => m[1]))].sort();
    const jsThemes = [...(js.match(/const THEMES\s*=\s*\{([^}]*)\}/)?.[1] || '')
        .matchAll(/'([\w-]*)'\s*:/g)].map(m => m[1]).filter(Boolean).sort();
    assert.deepEqual(cssThemes, jsThemes);
});
