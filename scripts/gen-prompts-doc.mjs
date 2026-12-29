#!/usr/bin/env node
// Regenerate the prompt quotes in docs/prompts.md from the constants the
// server actually ships. The doc is hand-edited prose with generated
// regions — markers wrap each verbatim quote:
//
//   <!-- prompt:NAME -->        → a ```text fenced block of the constant
//   <!-- prompt-inline:NAME --> → an inline `code span` (table cells)
//   both closed by <!-- /prompt… --> matching the opener
//
// `node scripts/gen-prompts-doc.mjs` rewrites the file; `--check` prints
// stale regions and exits 1 (test/promptsdoc.test.js runs it, so a prompt
// edit without a regen fails the suite).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = path.join(ROOT, 'docs/prompts.md');

// Importing src modules opens data/app.db — point at a scratch dir first.
process.env.BOLLOCKS_DATA ??= fs.mkdtempSync(path.join(os.tmpdir(), 'bollocks-promptdoc-'));

const mp = await import('../src/lib/memprompts.js');
const tc = await import('../src/lib/toolcfg.js');
const gen = await import('../src/generate.js');
const tldr = await import('../src/tldr.js');
const vis = await import('../src/lib/vision.js');

// Region name → the exact text the doc quotes. Functions get called with
// the doc's placeholder tokens; stored affixes are trimmed to the body.
const REGIONS = {
    TOOL_USE_DEFAULT: () => tc.TOOL_USE_DEFAULT,
    REPLY_INSTRUCTIONS: () => gen.REPLY_INSTRUCTIONS('<name>'),
    MEM_EXTRACT_PROMPT: () => mp.MEM_EXTRACT_PROMPT,
    MEM_ARCS_SUFFIX: () => mp.MEM_ARCS_SUFFIX.trim(),
    MEM_SUPERSEDE_SUFFIX: () => mp.MEM_SUPERSEDE_SUFFIX.trim(),
    MEM_STATE_PROMPT: () => mp.MEM_STATE_PROMPT,
    MEM_STATE_AUDIT_PROMPT: () => mp.MEM_STATE_AUDIT_PROMPT,
    MEM_STATE_LAPSE: () => mp.MEM_STATE_LAPSE('<gap>').trim(),
    MEM_SWEEP_PROMPT: () => mp.MEM_SWEEP_PROMPT,
    MEM_SWEEP_ARCS_SUFFIX: () => mp.MEM_SWEEP_ARCS_SUFFIX.trim(),
    MEM_CLOSE_PROMPT: () => mp.MEM_CLOSE_PROMPT,
    MEM_ARC_MEMBERS_PROMPT: () => mp.MEM_ARC_MEMBERS_PROMPT,
    TLDR_PROMPT: () => tldr.TLDR_PROMPT('{handle}', '{ask}'),
    TLDR_LEN: () => Object.entries(tldr.TLDR_LEN).map(([k, v]) => `\`${k}\` "${v}"`).join(', '),
    DESCRIBE: () => vis.DESCRIBE,
    PROC_DEFAULT: () => tc.PROC_DEFAULT,
};

// Returns { out, stale } — out is the doc with every marked region
// rewritten; stale names the regions whose text changed.
export function renderDoc(src) {
    const stale = [];
    let regions = 0;
    const out = src.replace(
        /<!-- prompt(-inline)?:([A-Z_]+) -->[\s\S]*?<!-- \/prompt\1 -->/g,
        (m, inl, name) => {
            const resolve = REGIONS[name];
            if (!resolve) throw new Error(`prompts.md region "${name}" has no source in gen-prompts-doc.mjs`);
            regions++;
            const rep = inl
                ? `<!-- prompt-inline:${name} -->\`${resolve()}\`<!-- /prompt-inline -->`
                : `<!-- prompt:${name} -->\n\`\`\`text\n${resolve()}\n\`\`\`\n<!-- /prompt -->`;
            if (rep !== m) stale.push(name);
            return rep;
        });
    if (!regions) throw new Error('prompts.md: no prompt regions found — markers lost?');
    return { out, stale };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { out, stale } = renderDoc(fs.readFileSync(DOC, 'utf8'));
    if (process.argv.includes('--check')) {
        if (stale.length) {
            console.error('docs/prompts.md is stale — run scripts/gen-prompts-doc.mjs:');
            for (const s of stale) console.error('  ' + s);
            process.exit(1);
        }
        console.log('docs/prompts.md is in sync.');
    } else {
        fs.writeFileSync(DOC, out);
        console.log(stale.length ? `updated ${stale.length} region(s): ${stale.join(', ')}` : 'already in sync');
    }
}
