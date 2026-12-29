// Update check for the sidebar version badge: compares the running version
// against GitHub releases for the chosen channel. Nightly = latest commit on
// dev (the badge can't know what "installed" means for a git pull — it just
// reports the dev tip against the running SHA). GitHub API base/repo are
// overridable via env so tests can point them at a local mock.
import { execFileSync, spawn } from 'node:child_process';
import { isSea } from 'node:sea';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { send, readBody } from '../lib/util.js';
import { isAdmin } from '../lib/access.js';
import { PUB } from '../lib/files.js';
import { VERSION, SHA } from '../lib/version.js';
import { unzipEntry } from '../lib/unzip.mjs';
import { untarGz } from '../lib/untar.mjs';

const REPO = process.env.BOLLOCKS_REPO || 'XanthiaJo/BOLLOCKS';
const GH = process.env.BOLLOCKS_GH_API || 'https://api.github.com';
const CHANNELS = ['stable', 'beta', 'nightly'];
// Which ref each channel pulls: stable tracks master, beta the beta branch,
// nightly dev. The 'branch' pseudo-channel (update-check popover's fourth
// tab) resolves an arbitrary origin branch the caller names instead.
const BRANCHES = { stable: 'master', beta: 'beta', nightly: 'dev' };
// A caller-named branch ref goes into git argv and GitHub API paths — keep
// it to real ref characters, no traversal or ref syntax tricks.
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const branchOk = b => BRANCH_RE.test(b) && !b.includes('..') && !b.includes('//')
    && !b.includes('@{') && !b.endsWith('/') && !b.endsWith('.lock');
const TTL = 5 * 60 * 1000; // anonymous GitHub rate limit is 60/h per IP
const cache = new Map();

/** GET a GitHub API path (cached briefly). 404 → null, other errors throw.
    fresh skips the read — user-initiated checks want the live answer, not
    a tip frozen up to TTL ago; the result still re-fills the cache. */
async function gh(pathname, fresh = false) {
    const hit = cache.get(pathname);
    if (!fresh && hit && Date.now() - hit.at < TTL) return hit.data;
    const r = await fetch(`${GH}/repos/${REPO}/${pathname}`, {
        headers: { 'User-Agent': 'BOLLOCKS', Accept: 'application/vnd.github+json' },
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`GitHub ${pathname}: HTTP ${r.status}`);
    const data = await r.json();
    cache.set(pathname, { at: Date.now(), data });
    return data;
}

// Numeric semver compare with prerelease handling: 0.2.0 > 0.2.0-beta.2 and
// beta.3 > beta.2. Negative if a < b, 0 if equal.
export function cmpVersion(a, b) {
    const [va, pa] = a.replace(/^v/, '').split('-');
    const [vb, pb] = b.replace(/^v/, '').split('-');
    const nums = s => s.split('.').map(Number);
    const [na, nb] = [nums(va), nums(vb)];
    for (let i = 0; i < 3; i++) if ((na[i] || 0) !== (nb[i] || 0)) return (na[i] || 0) - (nb[i] || 0);
    // Same numbers: a stable release beats any prerelease of it.
    if (!!pa !== !!pb) return pa ? -1 : 1;
    if (!pa) return 0;
    const [xa, xb] = [pa.split('.'), pb.split('.')];
    for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
        if (xa[i] === xb[i]) continue;
        if (xa[i] === undefined) return 1;
        if (xb[i] === undefined) return -1;
        const d = Number(xa[i]) - Number(xb[i]);
        if (Number.isNaN(d)) return xa[i] < xb[i] ? -1 : 1; // non-numeric suffixes: lexical
        if (d) return d;
    }
    return 0;
}

// Top-level install-root entries the tarball overlay must never remove —
// runtime state and deploy-layer artifacts that aren't in the repo tree.
const PRESERVE = new Set(['data', 'node_modules', '.deploy-sha']);
// The directory a pull writes to / restarts from — the repo root in a
// checkout, the install dir in a container. Env-overridable so tests can
// point the tarball path at a throwaway root.
const INSTALL_ROOT = process.env.BOLLOCKS_INSTALL_ROOT || path.join(PUB, '..');
// One pull at a time — concurrent pulls would interleave tar fetches,
// overlays and exit timers unpredictably.
let pulling = false;

// Parse-check every .js/.mjs in a tree about to become the install root —
// a ref carrying a file that doesn't parse bricks the deploy into a
// supervisor crash-loop the API can no longer answer (observed on live:
// the container restart-looped ~30min on a PR tip whose generate.js had a
// syntax error CI had reported green). `node --check` can't do this job:
// on Node 22 it silently exits 0 on ESM .js files without parsing them
// (module detection short-circuits) — exactly the files a real tree is
// made of. One child spawn instead: SourceTextModule constructs
// parse-only — nothing executes — and behaves the same on 22 and 24.
const CHECK_SRC = `
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
const root = process.env.BOLLOCKS_CHECK_DIR;
const bad = [];
(function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
        if (!/\\.m?js$/.test(e.name)) continue;
        try { new vm.SourceTextModule(fs.readFileSync(p, 'utf8'), { identifier: p }); }
        catch (err) { bad.push(path.relative(root, p) + ': ' + String(err && err.message || err).split('\\n')[0]); }
    }
})(root);
process.stdout.write(bad.join('\\n'));
`;
export function checkStagedTree(dir) {
    let out;
    try {
        out = execFileSync(process.execPath,
            ['--experimental-vm-modules', '--input-type=module', '--eval', CHECK_SRC],
            { env: { ...process.env, BOLLOCKS_CHECK_DIR: dir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 22 });
    } catch (e) {
        throw new Error(`staged-tree syntax check unavailable: ${e?.message || e}`);
    }
    return out.trim() ? out.trim().split('\n') : [];
}

// Mirror src into dst: copy new/changed files, delete dst entries src
// lacks, prune emptied dirs. tar overlays but never deletes, so files
// removed upstream would linger — this makes the install root honest.
export function overlayDir(src, dst, top = true) {
    const want = new Map(fs.readdirSync(src, { withFileTypes: true }).map(e => [e.name, e]));
    for (const e of fs.readdirSync(dst, { withFileTypes: true })) {
        if (top && PRESERVE.has(e.name)) continue;
        const s = want.get(e.name), d = path.join(dst, e.name);
        if (!s) { fs.rmSync(d, { recursive: true, force: true }); continue; }
        if (e.isDirectory() && s.isDirectory()) overlayDir(path.join(src, e.name), d, false);
        else if (e.isDirectory() !== s.isDirectory()) fs.rmSync(d, { recursive: true, force: true });
    }
    for (const [, e] of want) {
        const s = path.join(src, e.name), d = path.join(dst, e.name);
        if (e.isDirectory()) { fs.mkdirSync(d, { recursive: true }); overlayDir(s, d, false); }
        else fs.copyFileSync(s, d);
    }
}

// --- Standalone-exe self-update -------------------------------------------
// A --build-sea exe can't overlay source into its read-only VFS, but it can
// swap the binary itself: download this platform's release asset beside the
// exe, spawn a detached swap script, exit — the script waits for the
// process to die, moves <exe>.new over <exe>, and relaunches. The running
// process writes the file itself, so macOS never applies a quarantine attr
// (self-updates bypass Gatekeeper's downloaded-file warning entirely).

// Pick the release asset matching this platform/arch, or null. The bare
// binary ships as -<platform>-console.<ext>; pre-rename releases used
// -<platform>.<ext> — match either so old releases stay updatable.
export function seaAsset(release) {
    const re = process.platform === 'win32' ? /-windows-x64(-console)?\.exe$/
        : process.platform === 'linux' ? /-linux-x64(-console)?\.zip$/
        : process.platform === 'darwin' ? new RegExp(`-macos-${process.arch}(-console)?\\.zip$`)
        : null;
    return (re ? (release?.assets || []).find(a => re.test(a.name)) : null) || null;
}

// The swap script text for this platform. Windows can't overwrite a
// running exe, so it retries the move until the old process exits.
export function seaSwapScript(exe, pid) {
    if (process.platform === 'win32') return [
        '@echo off', ':wait',
        `move /y "${exe}.new" "${exe}" >nul 2>&1 && goto run`,
        'ping -n 2 127.0.0.1 >nul',
        'goto wait', ':run',
        `start "" "${exe}"`,
        'del "%~f0"', '',
    ].join('\r\n');
    return [
        '#!/bin/sh',
        `while kill -0 ${pid} 2>/dev/null; do sleep 1; done`,
        `mv -f "${exe}.new" "${exe}"`,
        `chmod +x "${exe}"`,
        'rm -f -- "$0"',
        `nohup "${exe}" >/dev/null 2>&1 &`,
        '',
    ].join('\n');
}

// Download the asset, extract the binary if it ships in a zip, and stage
// <exe>.new + the swap script beside `exe`. Exported for tests — the
// route adds the spawn-and-exit step.
export async function stageSeaUpdate(asset, exe = process.execPath) {
    const r = await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'BOLLOCKS' } });
    if (!r.ok) throw new Error(`download: HTTP ${r.status}`);
    let bin = Buffer.from(await r.arrayBuffer());
    if (asset.name.endsWith('.zip')) {
        bin = unzipEntry(bin, 'bollocks');
        if (!bin) throw new Error('bollocks binary missing from the zip');
    }
    fs.writeFileSync(exe + '.new', bin, { mode: 0o755 });
    const file = `${exe}-update.${process.platform === 'win32' ? 'cmd' : 'sh'}`;
    fs.writeFileSync(file, seaSwapScript(exe, process.pid));
    return { file };
}

// The release assets the Android shells update from: releases ship
// bollocks-client-<ver>-android.apk + bollocks-server-<ver>-android.apk.
// The WebView app gets the client URL via the update popover's bridge;
// the server-host app checks GitHub itself but matches the same names.
export function apkAssets(release) {
    const out = {};
    for (const a of release?.assets || []) {
        const m = /^bollocks-(client|server)-.+-android\.apk$/.exec(a.name);
        if (m) out[m[1]] = { name: a.name, url: a.browser_download_url };
    }
    return Object.keys(out).length ? out : null;
}

export default {
    'GET /api/update': async (req, res) => {
        const q = new URL(req.url, 'http://x').searchParams;
        const ch = q.get('channel');
        const fresh = q.get('fresh') === '1'; // user-initiated check — bypass the 5min GitHub cache
        const channel = ch === 'branch' ? 'branch' : (CHANNELS.includes(ch) ? ch : 'stable');
        // ?apk=<version> — the calling Android shell's own versionName, so
        // apkUpdate can flag a newer APK release independently of the
        // server's version. Only meaningful on release channels.
        const apkVer = q.get('apk') || null;
        const current = { version: VERSION, sha: SHA || null };
        try {
            // The branch tab: with no branch it answers the remote's branch
            // list for the picker; with one it reports that ref's tip like
            // nightly does (branches list rides along so the picker stays).
            if (channel === 'branch') {
                const branches = ((await gh('branches?per_page=100', fresh)) || []).map(b => b.name);
                const name = q.get('branch') || '';
                if (name && !branchOk(name)) return send(res, 400, { error: 'bad branch name' });
                let latest = null, update = false;
                if (name) {
                    const [c] = await gh(`commits?sha=${encodeURIComponent(name)}&per_page=1`, fresh) || [];
                    if (c) {
                        latest = { sha: c.sha.slice(0, 7), message: c.commit.message.split('\n')[0], url: c.html_url };
                        update = SHA ? latest.sha !== SHA.slice(0, 7) : null;
                    }
                }
                return send(res, 200, { channel, branch: name || null, branches, current, latest, update });
            }
            let latest = null, update = false, apk = null, apkUpdate = null;
            if (channel === 'nightly') {
                const [c] = await gh('commits?sha=dev&per_page=1', fresh) || [];
                if (c) {
                    latest = { sha: c.sha.slice(0, 7), message: c.commit.message.split('\n')[0], url: c.html_url };
                    // update: true/false, or null when the running build has no SHA to compare.
                    update = SHA ? latest.sha !== SHA.slice(0, 7) : null;
                }
            } else if (channel === 'stable') {
                const r = await gh('releases/latest', fresh);
                if (r) {
                    latest = { tag: r.tag_name, url: r.html_url, published: r.published_at };
                    update = cmpVersion(r.tag_name, VERSION) > 0;
                    apk = apkAssets(r);
                    apkUpdate = apkVer ? cmpVersion(r.tag_name, apkVer) > 0 : null;
                }
            } else {
                const rels = await gh('releases?per_page=30', fresh) || [];
                const r = rels.find(x => x.prerelease && /-beta\.\d+$/.test(x.tag_name));
                if (r) {
                    latest = { tag: r.tag_name, url: r.html_url, published: r.published_at };
                    update = cmpVersion(r.tag_name, VERSION) > 0;
                    apk = apkAssets(r);
                    apkUpdate = apkVer ? cmpVersion(r.tag_name, apkVer) > 0 : null;
                }
            }
            send(res, 200, { channel, current, latest, update, apk, apkUpdate });
        } catch (e) {
            send(res, 502, { error: `update check failed: ${e?.message || e}` });
        }
    },

    // Admin-only: fast-forward the checkout to the chosen channel's ref and
    // restart so the pulled code takes over. Refuses a dirty working tree —
    // checkout -B + fetch are safe only when nothing local is at risk.
    'POST /api/update/pull': async (req, res, u) => {
        const b = await readBody(req);
        const isBranch = b.channel === 'branch';
        const channel = isBranch ? 'branch' : (CHANNELS.includes(b.channel) ? b.channel : '');
        const branch = isBranch ? String(b.branch || '') : BRANCHES[channel];
        if (!channel) return send(res, 400, { error: 'channel must be stable, beta, nightly or branch' });
        if (isBranch && !branchOk(branch)) return send(res, 400, { error: 'bad branch name' });
        if (!isAdmin(u)) return send(res, 403, { error: 'admin only' });
        if (pulling) return send(res, 409, { error: 'an update is already in progress' });
        pulling = true;
        try {
            // Standalone exe: binary-swap self-update — fetch the platform
            // asset, stage <exe>.new + swap script, then exit and let it swap.
            if (isSea()) {
                if (channel !== 'stable' && channel !== 'beta') return send(res, 400, { error: 'only release channels ship a prebuilt binary' });
                const release = channel === 'stable'
                    ? await gh('releases/latest')
                    : (await gh('releases?per_page=30') || []).find(x => x.prerelease && /-beta\.\d+$/.test(x.tag_name));
                if (!release) return send(res, 404, { error: `no ${channel} release found` });
                const asset = seaAsset(release);
                if (!asset) return send(res, 404, { error: `${release.tag_name} ships no ${process.platform}-${process.arch} binary` });
                try {
                    const sw = await stageSeaUpdate(asset);
                    send(res, 200, { ok: true, branch: channel, sha: release.tag_name });
                    setTimeout(() => {
                        globalThis.mpServer?.close();
                        // shell:true — an explicit `cmd /c "<path>"` dies silently
                        // when the script path contains spaces (verified).
                        const p = process.platform === 'win32'
                            ? spawn(sw.file, [], { detached: true, stdio: 'ignore', shell: true, windowsHide: true })
                            : spawn('sh', [sw.file], { detached: true, stdio: 'ignore' });
                        p.unref();
                        setTimeout(() => process.exit(0), 400);
                    }, 200);
                } catch (e) {
                    send(res, 500, { error: `update failed: ${e?.message || e}` });
                }
                return;
            }
            const root = INSTALL_ROOT;
            // Managed/container deploy — no checkout to pull. Extract the
            // channel's tarball to staging, mirror it over the install root
            // (deleting files removed upstream), stamp the resolved sha for
            // version.js, then exit: the supervisor (docker restart policy,
            // systemd, pm2) brings the new code up.
            if (!fs.existsSync(path.join(root, '.git'))) {
                const [c] = await gh(`commits?sha=${encodeURIComponent(branch)}&per_page=1`) || [];
                if (!c) return send(res, 404, { error: `no ${channel} ref on origin` });
                const sha = c.sha.slice(0, 7);
                // The tarball ref is the resolved sha — a branch name can
                // carry slashes that make a literal ref segment ambiguous.
                const t = await fetch(`${GH}/repos/${REPO}/tarball/${sha}`, { headers: { 'User-Agent': 'BOLLOCKS' } });
                if (!t.ok) return send(res, 502, { error: `tarball fetch: HTTP ${t.status}` });
                const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'bollocks-up-'));
                try {
                    // Pure-JS extract — no tar binary on Android hosts (and
                    // PATH there is only rt/node/bin anyway).
                    untarGz(Buffer.from(await t.arrayBuffer()), stage, { strip: 1 });
                    // Parse-check the staged tree BEFORE it touches the
                    // install root — overlaying a syntax-broken commit
                    // brick-loops the process with no API left to undo it.
                    if (!fs.existsSync(path.join(stage, 'src', 'server.js'))) {
                        return send(res, 502, { error: 'staged tarball has no src/server.js — refusing to overlay' });
                    }
                    const bad = checkStagedTree(stage);
                    if (bad.length) {
                        return send(res, 502, { error: `staged tree fails syntax check — refusing to overlay:\n${bad.join('\n')}` });
                    }
                    overlayDir(stage, root);
                    fs.writeFileSync(path.join(root, '.deploy-sha'), sha);
                } finally {
                    fs.rmSync(stage, { recursive: true, force: true });
                }
                send(res, 200, { ok: true, branch, sha });
                setTimeout(() => process.exit(0), 300);
                return;
            }
            const git = (...args) => execFileSync('git', args, { cwd: root }).toString().trim();
            if (git('status', '--porcelain')) return send(res, 409, { error: 'working tree not clean — refusing to update' });
            git('fetch', 'origin', branch);
            git('checkout', '-B', branch, `origin/${branch}`);
            const sha = git('rev-parse', '--short', 'HEAD');
            // Same gate as the tarball path — a broken ref must not be
            // restarted into. The checkout moved, but the running process
            // still has the old code loaded, so refusing the respawn leaves
            // a live server.
            const bad = fs.existsSync(path.join(root, 'src', 'server.js')) ? checkStagedTree(root) : ['src/server.js missing'];
            if (bad.length) {
                return send(res, 502, { error: `pulled ${sha} fails syntax check — not restarting:\n${bad.join('\n')}` });
            }
            send(res, 200, { ok: true, branch, sha });
            // Self-restart: release the port, then respawn a detached twin so
            // the pulled code takes over — `npm start` shells need no
            // supervisor. Respond first; the client polls /api/version.
            setTimeout(() => {
                globalThis.mpServer?.close();
                spawn(process.execPath, ['src/server.js'], {
                    cwd: root, detached: true, stdio: 'ignore', windowsHide: true, env: process.env,
                }).unref();
                setTimeout(() => process.exit(0), 500);
            }, 200);
        } catch (e) {
            send(res, 500, { error: `update failed: ${e?.message || e}` });
        } finally {
            pulling = false;
        }
    },
};
