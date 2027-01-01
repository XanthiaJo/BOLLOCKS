#!/usr/bin/env node
// Regenerate the issue-tracked regions of docs/roadmap.md from GitHub
// issues. The doc is hand-curated prose with generated regions — an
// issue joins it by carrying a `roadmap:<section>` placement label:
//
//   <!-- roadmap:chat -->…<!-- /roadmap:chat -->        → open issues
//   <!-- roadmap-done:chat -->…<!-- /roadmap-done:chat --> → closed-
//     completed issues, rendered into the section's Shipped details
//     block (the <summary>'s "Shipped (N)" count follows automatically)
//
// Row shape comes from the issue:
//   title           → the bold lead
//   `Roadmap: …`    → a first-line-anywhere blurb appended after the link
//   `- [ ]`/`- [x]` → body task list items render as sub-bullets
//
// `node scripts/gen-roadmap.mjs` rewrites the file; `--check` exits 1
// when the doc is stale (the Roadmap PR check runs it). Issues closed
// as not-planned render nowhere — remove the label to keep them out.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = path.join(ROOT, 'docs/roadmap.md');
const CHECK = process.argv.includes('--check');

// gh has no label-prefix filter — fetch the tracker and keep the
// `roadmap:<section>` carriers.
const issues = JSON.parse(execFileSync('gh', [
    'issue', 'list', '--state', 'all', '--limit', '500',
    '--json', 'number,title,state,stateReason,closedAt,url,body,labels',
], { encoding: 'utf8' }).toString())
    .filter(i => i.labels.some(l => l.name.startsWith('roadmap:')));

// body conventions → { blurb, tasks }
const parseBody = body => {
    let blurb = null;
    const tasks = [];
    for (const line of (body || '').split('\n')) {
        const b = line.match(/^Roadmap:\s*(.+?)\s*$/) || line.match(/^\*\*Roadmap:\*\*\s*(.+?)\s*$/);
        if (b && !blurb) blurb = b[1];
        const t = line.match(/^\s*-\s+\[([ xX])\]\s+(.+?)\s*$/);
        if (t) tasks.push({ done: t[1] !== ' ', text: t[2] });
    }
    return { blurb, tasks };
};

// section label (first 'roadmap:' label wins; extras warn) → rows
const open = {}, done = {};
for (const i of issues) {
    const sec = i.labels.map(l => l.name).find(n => n.startsWith('roadmap:'));
    const key = sec.slice('roadmap:'.length);
    if (i.labels.filter(l => l.name.startsWith('roadmap:')).length > 1)
        console.error(`::warning::#${i.number} "${i.title}" has several roadmap:<section> labels — using ${sec}`);
    const { blurb, tasks } = parseBody(i.body);
    if (i.state === 'OPEN') {
        let row = `- [ ] **${i.title}** ([#${i.number}](${i.url}))`;
        if (blurb) row += ` — ${blurb}`;
        row += tasks.map(t => `\n  - [${t.done ? 'x' : ' '}] ${t.text}`).join('');
        (open[key] ??= []).push(row);
    } else if (i.stateReason !== 'NOT_PLANNED') {
        const date = (i.closedAt || '').slice(0, 10);
        (done[key] ??= []).push({ at: i.closedAt || '', row: `- [x] **${i.title}** ([#${i.number}](${i.url}))${date ? ` *(${date})*` : ''}` });
    }
    // stateReason NOT_PLANNED → renders nowhere (closed without shipping)
}
// Shipped rows read as a timeline — close date order, oldest first.
for (const key of Object.keys(done))
    done[key] = done[key].sort((a, b) => a.at.localeCompare(b.at)).map(x => x.row);

const join = rows => rows?.length ? rows.join('\n') + '\n' : '';

let missing = [];
export function renderDoc(src) {
    const out = src
        .replace(/<!-- roadmap:([\w-]+) -->[\s\S]*?<!-- \/roadmap:\1 -->/g,
            (m, sec) => `<!-- roadmap:${sec} -->\n${join(open[sec])}<!-- /roadmap:${sec} -->`)
        .replace(/<!-- roadmap-done:([\w-]+) -->[\s\S]*?<!-- \/roadmap-done:\1 -->/g,
            (m, sec) => `<!-- roadmap-done:${sec} -->\n${join(done[sec])}<!-- /roadmap-done:${sec} -->`)
        // The Shipped (N) count above a done-region tracks all `- [x]`
        // rows in its details block, generated and hand-written alike.
        .replace(/<summary>Shipped \(\d+\)<\/summary>([\s\S]*?<!-- roadmap-done:[\w-]+ -->[\s\S]*?<!-- \/roadmap-done:[\w-]+ -->[\s\S]*?<\/details>)/g,
            (m, block) => {
                const n = (block.match(/- \[x\]/g) || []).length;
                return `<summary>Shipped (${n})</summary>${block}`;
            });
    // Labeled issues with no marker to land in are a config bug — say so.
    const secs = new Set([...src.matchAll(/<!-- roadmap:([\w-]+) -->/g)].map(m => m[1]));
    const doneSecs = new Set([...src.matchAll(/<!-- roadmap-done:([\w-]+) -->/g)].map(m => m[1]));
    for (const key of Object.keys(open)) if (!secs.has(key)) missing.push(`open:${key}`);
    for (const key of Object.keys(done)) if (!doneSecs.has(key)) missing.push(`done:${key}`);
    return out;
}

const src = fs.readFileSync(DOC, 'utf8');
const out = renderDoc(src);
if (missing.length)
    console.error(`::warning::labeled issues target sections with no roadmap marker in the doc: ${missing.join(', ')}`);
if (CHECK) {
    if (out !== src) {
        console.error('docs/roadmap.md is stale — run `node scripts/gen-roadmap.mjs`');
        process.exit(1);
    }
    console.log('docs/roadmap.md is up to date');
} else {
    if (out !== src) { fs.writeFileSync(DOC, out); console.log('docs/roadmap.md regenerated'); }
    else console.log('docs/roadmap.md already current');
}
