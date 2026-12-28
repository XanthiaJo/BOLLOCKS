// Ensures the private household ops-notes repo is present as a SIBLING of
// the working tree (../ops — one global copy shared by every repo cloned
// next to this one, with global/ environment notes and per-repo folders).
// Runs automatically from npm's postinstall hook, or manually via
// `npm run ops` (also pulls the latest when present). Best-effort: every
// failure prints a one-line hint and exits 0 — a machine without GitHub
// credentials for the private repo must still install cleanly.
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPS = path.join(ROOT, '..', 'ops');
const REPO = 'https://github.com/XanthiaJo/ops.git';

const git = args => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });

if (existsSync(path.join(OPS, '.git'))) {
    const r = git(['-C', OPS, 'pull', '--ff-only', '-q']);
    if (r.status !== 0) console.log(`[ops] pull skipped: ${(r.stderr || r.stdout || '').trim() || 'failed'}`);
} else if (!existsSync(OPS) || !readdirSync(OPS).length) {
    const r = git(['clone', '-q', REPO, OPS]);
    console.log(r.status === 0
        ? '[ops] cloned private notes repo as sibling ../ops'
        : `[ops] notes repo not cloned (no access?) — clone manually: git clone ${REPO} ../ops`);
}
// A non-empty ../ops without .git is the user's own — leave it alone.
// Pre-global copies nested at ./ops are obsolete — the sibling is canonical.
