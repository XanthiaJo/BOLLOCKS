// Style contract — the enforcement half of docs/style.md. The frontend's
// styling lives in public/css/*.css; markup and JS-built HTML use the shared
// vocabulary (utilities, components, page files). These tests stop the three
// drift patterns that kept recurring:
//   1. <style> blocks in page markup   → page rules belong in css/<page>.css
//   2. style="..." attributes          → use the utility/component vocabulary
//   3. hardcoded colors                → colors are tokens in layout.css :root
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

// Every page stylesheet other than layout.css must be linked only by the
// pages listed here — that keeps a page's overrides from leaking into
// another page. Adding a page css file means adding its map entry.
const PAGE_CSS = {
    'chat.css': ['index.html'],
    'characters.css': ['characters.html'],
    'connection.css': ['connection.html'],
    'world.css': ['world.html'],
    'profile.css': ['profile.html'],
    'tools.css': ['tools.html'],
};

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

test('custom properties are defined only in layout.css', () => {
    const bad = files(['.css'])
        .filter(f => f !== 'css/layout.css')
        .filter(f => /--[\w-]+\s*:/.test(fs.readFileSync(path.join(PUB, f), 'utf8')));
    assert.deepEqual(bad, []);
});

test('each page stylesheet is linked only by its own page(s)', () => {
    const bad = [];
    for (const f of files(['.html'])) {
        const src = fs.readFileSync(path.join(PUB, f), 'utf8');
        for (const m of src.matchAll(/href="css\/([^"]+\.css)"/g)) {
            const css = m[1];
            if (css === 'layout.css') continue;
            const pages = PAGE_CSS[css];
            if (!pages) bad.push(`${f}: unmapped page stylesheet css/${css}`);
            else if (!pages.includes(f)) bad.push(`${f}: links foreign stylesheet css/${css}`);
        }
    }
    assert.deepEqual(bad, []);
});

test('every page except login links layout.css', () => {
    const bad = files(['.html'])
        .filter(f => !SELF_CONTAINED.includes(f))
        .filter(f => !fs.readFileSync(path.join(PUB, f), 'utf8').includes('href="css/layout.css"'));
    assert.deepEqual(bad, []);
});
