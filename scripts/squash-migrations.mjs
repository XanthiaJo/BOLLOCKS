#!/usr/bin/env node
// Squash the MIGRATIONS registry when it crosses MIGRATION_CAP.
//
// The registry is append-only and ≤ MIGRATION_CAP entries (upgrade.test.js
// enforces it). When a new step crosses the cap this script folds the
// oldest steps after the last baseline into a NEW `v<version>-baseline`
// entry — the baseline runs each folded step's function, which is safe
// because every step is idempotent (a DB that already applied them just
// no-ops through the re-run). Never run folded steps under a name a DB
// may already have logged: the baseline name is always fresh.
//
// Runs from `npm run migrations:squash` and the migration-squash workflow
// (which commits the result). No-op when the registry is within the cap.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_FILE = path.join(ROOT, 'src', 'db.js');
const PKG_FILE = path.join(ROOT, 'package.json');

const capOf = src => Number(src.match(/\bMIGRATION_CAP\s*=\s*(\d+)/)?.[1] || 30);

// Split the MIGRATIONS array into top-level ['name', fn] entries.
// String/comment/template-literal aware so brackets inside step bodies
// don't confuse the entry matching. Entry spans include their leading
// comment block (orphaning it would leave floating docs behind).
export function splitEntries(src) {
    const arrMatch = src.match(/export const MIGRATIONS\s*=\s*\[/);
    if (!arrMatch) throw new Error('export const MIGRATIONS array not found');
    const arrOpen = arrMatch.index + arrMatch[0].length - 1;

    const entries = [];
    let sq = 1, br = 0, mode = 'code';
    const tplDepths = []; // brace depths where a ${} region ends
    let i = arrOpen + 1, entryOpen = -1, lastEnd = i;
    while (i < src.length) {
        const c = src[i], c2 = src[i + 1];
        if (mode === 'line') { if (c === '\n') mode = 'code'; i++; continue; }
        if (mode === 'block') { if (c === '*' && c2 === '/') { mode = 'code'; i += 2; } else i++; continue; }
        if (mode === 'sq') { if (c === '\\') i += 2; else { if (c === "'") mode = 'code'; i++; } continue; }
        if (mode === 'dq') { if (c === '\\') i += 2; else { if (c === '"') mode = 'code'; i++; } continue; }
        if (mode === 'tpl') {
            if (c === '\\') i += 2;
            else if (c === '`') { mode = 'code'; i++; }
            else if (c === '$' && c2 === '{') { tplDepths.push(br + 1); mode = 'code'; i += 2; }
            else i++;
            continue;
        }
        // code
        if (c === '/' && c2 === '/') { mode = 'line'; i += 2; continue; }
        if (c === '/' && c2 === '*') { mode = 'block'; i += 2; continue; }
        if (c === "'") { mode = 'sq'; i++; continue; }
        if (c === '"') { mode = 'dq'; i++; continue; }
        if (c === '`') { mode = 'tpl'; i++; continue; }
        if (c === '{') { br++; i++; continue; }
        if (c === '}') {
            br--;
            if (tplDepths.length && br < tplDepths[tplDepths.length - 1]) { tplDepths.pop(); mode = 'tpl'; }
            i++; continue;
        }
        if (tplDepths.length) { i++; continue; }
        if (c === '[') {
            sq++;
            if (sq === 2) {
                entryOpen = i;
                const gap = src.slice(lastEnd, i);
                const comment = gap.search(/\/\/|\/\*/);
                entries.push({ start: comment >= 0 ? lastEnd + comment : i, open: i });
            }
            i++; continue;
        }
        if (c === ']') {
            sq--;
            if (sq === 1 && entryOpen >= 0) {
                const e = entries[entries.length - 1];
                e.end = i + 1; lastEnd = e.end; entryOpen = -1;
            }
            if (sq === 0) return { entries, arrEnd: i + 1 };
            i++; continue;
        }
        i++;
    }
    throw new Error('MIGRATIONS array is unterminated');
}

const entryName = inner => inner.match(/^\s*['"]([a-z0-9.-]+)['"]\s*,/i);

// Extract {name, fn} per entry — fn is the arrow/function source after the
// name comma, verbatim (it still closes over db.js's helpers).
export function parseEntries(src, entries) {
    for (const e of entries) {
        const inner = src.slice(e.open + 1, e.end - 1);
        const m = entryName(inner);
        if (!m) throw new Error(`unparseable migration entry at offset ${e.open}`);
        e.name = m[1];
        e.fn = inner.slice(m[0].length).trim();
    }
    return entries;
}

/** Rewritten db.js source with the oldest steps folded, or null if within cap. */
export function squashSource(src, version) {
    const cap = capOf(src);
    const { entries } = splitEntries(src);
    parseEntries(src, entries);
    if (entries.length <= cap) return null;

    const lastBase = entries.reduce((idx, e, i) => /-baseline$/.test(e.name) ? i : idx, -1);
    const foldCount = entries.length - cap + 1; // +1: the baseline itself is a new entry
    const fold = entries.slice(lastBase + 1, lastBase + 1 + foldCount);
    if (fold.length < foldCount)
        throw new Error(`need to fold ${foldCount} steps but only ${fold.length} sit after the last baseline`);

    const taken = new Set(entries.map(e => e.name));
    let name = `v${version}-baseline`;
    for (let n = 2; taken.has(name); n++) name = `v${version}-baseline-${n}`;

    const fns = fold.map(e => `            // ${e.name}\n            ${e.fn.replace(/\n/g, '\n            ')}`);
    const entry =
        `    // Squashed by scripts/squash-migrations.mjs — these steps ran as\n` +
        `    // ${fold.map(e => e.name).join(', ')}. The baseline re-runs them so\n` +
        `    // DBs that missed any still apply them; idempotence makes the re-run\n` +
        `    // a no-op on DBs already past them.\n` +
        `    ['${name}', () => {\n` +
        `        const squashed = [\n${fns.join(',\n')}\n        ];\n` +
        `        for (const run of squashed) run();\n` +
        `    }]`;

    return src.slice(0, fold[0].start) + entry + src.slice(fold[fold.length - 1].end);
}

// Write the rewrite, then boot-import db.js against a throwaway data dir —
// proves the file parses, the registry is back under cap, and the folded
// baseline actually executes against a real DB. Restores on failure.
function verify() {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'bollocks-squash-'));
    execFileSync(process.execPath, [
        '--input-type=module', '-e',
        `const m = await import(${JSON.stringify(pathToFileURL(DB_FILE).href)});` +
        `if (m.MIGRATIONS.length > m.MIGRATION_CAP) throw new Error('still over cap');` +
        `m.migrateSchema(); console.log('verified:', m.MIGRATIONS.length, 'entries');`,
    ], { env: { ...process.env, BOLLOCKS_DATA: data }, stdio: 'inherit' });
    fs.rmSync(data, { recursive: true, force: true });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const src = fs.readFileSync(DB_FILE, 'utf8');
    const version = JSON.parse(fs.readFileSync(PKG_FILE, 'utf8')).version || '0.0.0';
    const out = squashSource(src, version);
    if (!out) { console.log('[squash] MIGRATIONS within cap — nothing to do'); process.exit(0); }
    fs.writeFileSync(DB_FILE, out);
    try { verify(); }
    catch (e) {
        fs.writeFileSync(DB_FILE, src);
        console.error('[squash] verification failed — db.js restored:', e.message);
        process.exit(1);
    }
    console.log('[squash] folded oldest steps into a new baseline');
}
