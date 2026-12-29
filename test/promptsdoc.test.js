// Prompt-doc drift guard — docs/prompts.md quotes every shipped LLM
// prompt inside <!-- prompt:… --> generated regions
// (scripts/gen-prompts-doc.mjs). A prompt edit that doesn't regenerate
// the doc fails here, so the doc can never lag the constants again.
// Importing the generator sets a scratch BOLLOCKS_DATA before its src
// imports — the real data dir is never opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderDoc } from '../scripts/gen-prompts-doc.mjs';

const DOC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs/prompts.md');

test('docs/prompts.md generated regions match the shipped prompt constants', () => {
    const src = fs.readFileSync(DOC, 'utf8');
    const { out, stale } = renderDoc(src);
    assert.equal(out, src, `stale regions — run node scripts/gen-prompts-doc.mjs: ${stale.join(', ')}`);
});
