// Update-check route against a mock GitHub API (BOLLOCKS_GH_API).
// stable = latest release, beta = newest vX.Y.Z-beta.N prerelease,
// nightly = latest dev commit compared against the running build's sha.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { boot, tmp, pub, asUser } from './helpers.js';
import { cmpVersion, overlayDir, seaAsset, seaSwapScript, stageSeaUpdate, checkStagedTree } from '../src/routes/update.js';
import { unzipEntry } from '../src/lib/unzip.mjs';
import { untarGz } from '../src/lib/untar.mjs';
import { zipStore } from '../scripts/lib/zip.mjs';
import fs from 'node:fs';
import path from 'node:path';

const RUNNING_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// Minimal GitHub API stand-in: canned payloads per path family.
function mockGH({ latest = null, releases = [], commits = [], branches = [], tarball = null, tarballDelay = 0 } = {}) {
    const srv = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url.endsWith('/releases/latest')) {
            if (!latest) { res.statusCode = 404; return res.end('{}'); }
            return res.end(JSON.stringify(latest));
        }
        if (req.url.includes('/releases?')) return res.end(JSON.stringify(releases));
        if (req.url.includes('/branches?')) return res.end(JSON.stringify(branches));
        if (req.url.includes('/commits')) return res.end(JSON.stringify(typeof commits === 'function' ? commits() : commits));
        if (req.url.includes('/tarball/')) {
            if (!tarball) { res.statusCode = 404; return res.end('{}'); }
            if (tarballDelay) return setTimeout(() => res.end(tarball), tarballDelay);
            return res.end(tarball);
        }
        res.statusCode = 404;
        res.end('{}');
    });
    return new Promise(resolve => srv.listen(0, '127.0.0.1', () => resolve({
        url: `http://127.0.0.1:${srv.address().port}`,
        close: () => new Promise(r => srv.close(r)),
    })));
}

const rel = (tag, prerelease = false) => ({
    tag_name: tag, prerelease,
    html_url: `https://github.com/x/r/releases/tag/${tag}`,
    published_at: '2026-01-01T00:00:00Z',
});
const commit = (sha, message = 'feat: latest dev commit') => ({
    sha, html_url: `https://github.com/x/r/commit/${sha}`, commit: { message },
});

test('cmpVersion orders releases and prereleases correctly', () => {
    assert.equal(cmpVersion('v0.1.0', '0.1.0'), 0);
    assert.ok(cmpVersion('0.2.0', '0.1.9') > 0);
    assert.ok(cmpVersion('0.1.0', '0.2.0') < 0);
    // stable beats any prerelease of the same numbers, beta.3 beats beta.2
    assert.ok(cmpVersion('0.2.0', '0.2.0-beta.9') > 0);
    assert.ok(cmpVersion('0.2.0-beta.3', '0.2.0-beta.2') > 0);
    assert.ok(cmpVersion('0.2.0-beta.2', '0.2.0-beta.10') < 0);
    assert.ok(cmpVersion('0.2.0-beta.1', '0.2.0-alpha.1') > 0);
});

test('stable channel: newer release reported as an update', async () => {
    const gh = await mockGH({ latest: rel('v9.9.9') });
    const s = await boot(tmp('update-stable'), { BOLLOCKS_GH_API: gh.url });
    try {
        await s.login('admin');
        const r = await s.get('update?channel=stable');
        assert.equal(r.status, 200);
        assert.equal(r.json.channel, 'stable');
        assert.equal(r.json.latest.tag, 'v9.9.9');
        assert.equal(r.json.update, true);
        assert.equal(r.json.current.version, RUNNING_VERSION);
    } finally { await s.stop(); await gh.close(); }
});

test('stable channel: no release yet → latest null, not an update', async () => {
    const gh = await mockGH({});
    const s = await boot(tmp('update-stable-404'), { BOLLOCKS_GH_API: gh.url });
    try {
        await s.login('admin');
        const r = await s.get('update?channel=stable');
        assert.equal(r.status, 200);
        assert.equal(r.json.latest, null);
        assert.equal(r.json.update, false);
    } finally { await s.stop(); await gh.close(); }
});

test('stable channel: apk assets surface for the Android shells', async () => {
    const asset = n => ({ name: n, browser_download_url: `https://x/${n}` });
    const gh = await mockGH({ latest: { ...rel('v9.9.9'), assets: [
        asset('bollocks-client-9.9.9-android.apk'), asset('bollocks-server-9.9.9-android.apk'),
        asset('bollocks-server-9.9.9-linux-x64-console.zip'),
    ] } });
    const s = await boot(tmp('update-apk'), { BOLLOCKS_GH_API: gh.url });
    try {
        await s.login('admin');
        // ?apk= reports the calling shell's versionName → apkUpdate flag.
        const r = await s.get('update?channel=stable&apk=0.1.0');
        assert.equal(r.status, 200);
        assert.equal(r.json.apk.client.url, 'https://x/bollocks-client-9.9.9-android.apk');
        assert.equal(r.json.apk.server.url, 'https://x/bollocks-server-9.9.9-android.apk');
        assert.equal(r.json.apkUpdate, true);
        // Same version as the release → no app update offered.
        const r2 = await s.get('update?channel=stable&apk=9.9.9');
        assert.equal(r2.json.apkUpdate, false);
        // No ?apk= param (browser) → flag is null, assets still listed.
        const r3 = await s.get('update?channel=stable');
        assert.equal(r3.json.apkUpdate, null);
        assert.equal(r3.json.apk.client.name, 'bollocks-client-9.9.9-android.apk');
    } finally { await s.stop(); await gh.close(); }
});

test('beta channel: picks the newest -beta.N prerelease only', async () => {
    const gh = await mockGH({ releases: [rel('v9.9.9-beta.2', true), rel('v0.2.0'), rel('v0.4.0-alpha.1', true)] });
    const s = await boot(tmp('update-beta'), { BOLLOCKS_GH_API: gh.url });
    try {
        await s.login('admin');
        const r = await s.get('update?channel=beta');
        assert.equal(r.status, 200);
        assert.equal(r.json.latest.tag, 'v9.9.9-beta.2');
        assert.equal(r.json.update, true);
    } finally { await s.stop(); await gh.close(); }
});

test('nightly channel: dev tip compared against the running sha', async () => {
    const gh = await mockGH({ commits: [commit('a'.repeat(40))] });
    const s = await boot(tmp('update-nightly'), { BOLLOCKS_GH_API: gh.url });
    try {
        await s.login('admin');
        const r = await s.get('update?channel=nightly');
        assert.equal(r.status, 200);
        assert.equal(r.json.latest.sha, 'aaaaaaa');
        assert.equal(r.json.latest.message, 'feat: latest dev commit');
        // The running build's sha (if any) differs from the mock's → update.
        assert.equal(r.json.update, r.json.current.sha ? true : null);
    } finally { await s.stop(); await gh.close(); }
});

test('branch channel: lists origin branches, then reports a named ref\'s tip', async () => {
    const gh = await mockGH({
        branches: [{ name: 'dev' }, { name: 'feat/thing' }],
        commits: [commit('b'.repeat(40), 'feat: branch tip')],
    });
    const s = await boot(tmp('update-branch'), { BOLLOCKS_GH_API: gh.url });
    try {
        await s.login('admin');
        // No branch param → the picker's list, no tip yet.
        let r = await s.get('update?channel=branch');
        assert.equal(r.status, 200);
        assert.equal(r.json.channel, 'branch');
        assert.deepEqual(r.json.branches, ['dev', 'feat/thing']);
        assert.equal(r.json.branch, null);
        // Named branch → tip + the list rides along so the picker stays.
        r = await s.get('update?channel=branch&branch=' + encodeURIComponent('feat/thing'));
        assert.equal(r.json.branch, 'feat/thing');
        assert.equal(r.json.latest.sha, 'bbbbbbb');
        assert.equal(r.json.latest.message, 'feat: branch tip');
        assert.deepEqual(r.json.branches, ['dev', 'feat/thing']);
        // Junk refs never reach git or the GitHub path.
        for (const bad of ['../x', 'a..b', '-delete', 'a b', 'a@{1}', 'x.lock', 'dev/'])
            assert.equal((await s.get('update?channel=branch&branch=' + encodeURIComponent(bad))).status, 400, bad);
    } finally { await s.stop(); await gh.close(); }
});

test('unknown channel falls back to stable; unauthenticated requests are 401', async () => {
    const gh = await mockGH({ latest: rel('v1.0.0') });
    const s = await boot(tmp('update-gate'), { BOLLOCKS_GH_API: gh.url });
    try {
        await s.login('admin');
        const r = await s.get('update?channel=bogus');
        assert.equal(r.json.channel, 'stable');
        const p = pub(s);
        assert.equal((await p.get('update?channel=stable')).status, 401);
    } finally { await s.stop(); await gh.close(); }
});

// overlayDir mirrors a staged tarball over the install root — the part of
// update/pull that decides which files live and which get deleted.
test('overlayDir: adds, replaces, and deletes to match the staged tree', () => {
    const src = tmp('overlay-src'), dst = tmp('overlay-dst');
    const w = (root, p, s = 'x') => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), s); };
    // dst: stale file/dir to delete, kept file, preserved runtime dirs,
    // and a dir where src ships a file of the same name.
    w(dst, 'src/deleted.js'); w(dst, 'src/kept.js', 'old'); w(dst, 'gone/deep.js');
    w(dst, 'data/app.db'); w(dst, 'node_modules/dep/index.js'); w(dst, '.deploy-sha');
    w(dst, 'flipped/inner.js');
    // src: kept file with new content, a brand-new file, and a dir→file flip.
    w(src, 'src/kept.js', 'new'); w(src, 'src/added.js'); w(src, 'flipped');
    overlayDir(src, dst);
    assert.equal(fs.existsSync(path.join(dst, 'src/deleted.js')), false);
    assert.equal(fs.existsSync(path.join(dst, 'gone')), false);
    assert.equal(fs.readFileSync(path.join(dst, 'src/kept.js'), 'utf8'), 'new');
    assert.equal(fs.existsSync(path.join(dst, 'src/added.js')), true);
    assert.equal(fs.existsSync(path.join(dst, 'flipped')), true);
    assert.equal(fs.statSync(path.join(dst, 'flipped')).isDirectory(), false);
    // Preserved top-level entries survive even though src lacks them.
    assert.equal(fs.existsSync(path.join(dst, 'data/app.db')), true);
    assert.equal(fs.existsSync(path.join(dst, 'node_modules/dep/index.js')), true);
    assert.equal(fs.existsSync(path.join(dst, '.deploy-sha')), true);
});

// pull/update: only refusal paths are exercised — an admin-allowed pull
// would run git against the real checkout, so the happy path stays manual.
    test('branch checks honour fresh=1 — a new tip shows without waiting out the cache', async () => {
        let tip = 'aaaaaaa1111111';
        const gh = await mockGH({ commits: () => [commit(tip)], branches: [{ name: 'feat/thing' }] });
        const s = await boot(tmp('update-fresh'), { BOLLOCKS_GH_API: gh.url });
        try {
            await s.login('admin');
            let r = await s.get('update?channel=branch&branch=feat/thing');
            assert.equal(r.json.latest.sha, 'aaaaaaa');
            // The branch moves: a cached check still sees the old tip,
            // fresh=1 sees the live one.
            tip = 'bbbbbbb2222222';
            r = await s.get('update?channel=branch&branch=feat/thing');
            assert.equal(r.json.latest.sha, 'aaaaaaa');
            r = await s.get('update?channel=branch&branch=feat/thing&fresh=1');
            assert.equal(r.json.latest.sha, 'bbbbbbb');
        } finally { await s.stop(); await gh.close(); }
    });

test('update/pull: admin-only, valid channel required', async () => {
    const gh = await mockGH({});
    const s = await boot(tmp('update-pull'), { BOLLOCKS_GH_API: gh.url });
    try {
        await s.login('admin');
        assert.equal((await s.post('update/pull', { channel: 'bogus' })).status, 400);
        // branch channel: needs a well-formed branch name.
        assert.equal((await s.post('update/pull', { channel: 'branch' })).status, 400);
        assert.equal((await s.post('update/pull', { channel: 'branch', branch: '../x' })).status, 400);
        assert.equal((await s.post('update/pull', { channel: 'branch', branch: 'a b' })).status, 400);
        await asUser(s, 'alice')(async () => {
            const r = await s.post('update/pull', { channel: 'nightly' });
            assert.equal(r.status, 403);
            assert.match(r.json.error, /admin/);
        });

        const p = pub(s);
        assert.equal((await p.post('update/pull', { channel: 'stable' })).status, 401);
    } finally { await s.stop(); await gh.close(); }
});

// --- pull happy path + the staged-tree gate ------------------------------
// BOLLOCKS_INSTALL_ROOT points the container branch of pull at a throwaway
// root, so the real checkout is never touched and the tarball overlay is
// end-to-end testable. The gate: a staged tree that doesn't parse must
// refuse BEFORE overlayDir — that brick-looped live for ~30min once.

// A GitHub-shaped tarball fixture: one top-level dir holding the tree.
function tarOf(files) {
    const fix = tmp('pull-tar-src');
    for (const [name, content] of Object.entries(files)) {
        const p = path.join(fix, 'repo-sha', name);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
    }
    return execFileSync('tar', ['-czf', '-', '-C', fix, 'repo-sha'], { encoding: 'buffer', maxBuffer: 1 << 26 });
}

test('checkStagedTree flags files that do not parse', () => {
    const dir = tmp('check-tree');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'good.js'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(dir, 'src', 'bad.js'), 'export const o = { a: (1 || (2),\n');
    const bad = checkStagedTree(dir);
    assert.equal(bad.length, 1);
    assert.match(bad[0], /bad\.js/);
    // And the real tree the suite runs against parses clean.
    assert.deepEqual(checkStagedTree(path.join(import.meta.dirname, '..', 'src')), []);
});

test('update/pull: refuses to overlay a tree that fails node --check', async () => {
    const tarball = tarOf({
        'package.json': '{"name":"x"}',
        'src/server.js': 'export const ok = true;\n',
        'src/broken.js': 'export const o = { a: (1 || (2),\n',
    });
    const gh = await mockGH({ commits: [commit('deadbee0000')], tarball });
    const root = tmp('pull-bad-root');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'server.js'), '// old tree\n');
    const s = await boot(tmp('update-pull-bad'), { BOLLOCKS_GH_API: gh.url, BOLLOCKS_INSTALL_ROOT: root });
    try {
        await s.login('admin');
        const r = await s.post('update/pull', { channel: 'nightly' });
        assert.equal(r.status, 502);
        assert.match(r.json.error, /node --check/);
        assert.match(r.json.error, /broken\.js/);
        // The refusal landed before overlayDir — install root untouched.
        assert.equal(fs.readFileSync(path.join(root, 'src', 'server.js'), 'utf8'), '// old tree\n');
        assert.equal(fs.existsSync(path.join(root, 'package.json')), false);
        assert.equal(fs.existsSync(path.join(root, '.deploy-sha')), false);
    } finally { await s.stop(); await gh.close(); }
});

test('update/pull: overlays a healthy tarball and stamps .deploy-sha', async () => {
    const tarball = tarOf({
        'package.json': '{"name":"x","version":"9.9.9"}',
        'src/server.js': 'export const ok = true;\n',
        'src/newfile.js': 'export const n = 1;\n',
    });
    const gh = await mockGH({ commits: [commit('deadbee0000')], tarball });
    const root = tmp('pull-ok-root');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'server.js'), '// old tree\n');
    fs.writeFileSync(path.join(root, 'src', 'stale.js'), '// deleted upstream\n');
    fs.writeFileSync(path.join(root, 'data', 'keep.txt'), 'keep');
    const s = await boot(tmp('update-pull-ok'), { BOLLOCKS_GH_API: gh.url, BOLLOCKS_INSTALL_ROOT: root });
    try {
        await s.login('admin');
        const r = await s.post('update/pull', { channel: 'nightly' });
        assert.equal(r.status, 200);
        assert.equal(r.json.sha, 'deadbee');
        assert.equal(fs.readFileSync(path.join(root, 'src', 'server.js'), 'utf8'), 'export const ok = true;\n');
        assert.equal(fs.readFileSync(path.join(root, 'src', 'newfile.js'), 'utf8'), 'export const n = 1;\n');
        assert.equal(fs.existsSync(path.join(root, 'src', 'stale.js')), false);
        assert.equal(fs.readFileSync(path.join(root, 'data', 'keep.txt'), 'utf8'), 'keep');
        assert.equal(fs.readFileSync(path.join(root, '.deploy-sha'), 'utf8'), 'deadbee');
    } finally {
        // The server self-exits ~300ms after responding — stop() tolerates it.
        await s.stop(); await gh.close();
    }
});

test('update/pull: a second pull while one runs gets 409', async () => {
    const tarball = tarOf({ 'package.json': '{}', 'src/server.js': 'export const ok = true;\n' });
    const gh = await mockGH({ commits: [commit('deadbee0000')], tarball, tarballDelay: 800 });
    const s = await boot(tmp('update-pull-409'), { BOLLOCKS_GH_API: gh.url, BOLLOCKS_INSTALL_ROOT: tmp('pull-409-root') });
    try {
        await s.login('admin');
        const p1 = s.post('update/pull', { channel: 'nightly' });
        const r2 = await s.post('update/pull', { channel: 'nightly' });
        assert.equal(r2.status, 409);
        assert.match(r2.json.error, /in progress/);
        assert.equal((await p1).status, 200);
    } finally { await s.stop(); await gh.close(); }
});

// --- Standalone-exe self-update -------------------------------------------
// seaAsset picks the platform binary from a release's asset list;
// stageSeaUpdate downloads it (unzipping when the binary ships in one) and
// stages <exe>.new + the swap script. The spawn-and-exit step is route-only.

test('unzipEntry reads store entries from a zip', () => {
    const zip = zipStore([
        { name: 'bollocks', buf: Buffer.from('#!fake-binary\x00\x01') },
        { name: 'README.txt', buf: Buffer.from('hi') },
    ]);
    assert.equal(unzipEntry(zip, 'bollocks').toString('binary'), '#!fake-binary\x00\x01');
    assert.equal(unzipEntry(zip, 'nope'), null);
    assert.equal(unzipEntry(Buffer.from('not a zip'), 'bollocks'), null);
});

test('unzipEntry reads deflated entries', async () => {
    // Hand-roll a one-entry deflate zip: local header + raw-deflate data +
    // central directory + EOCD (mirrors what Info-ZIP writes for artifacts).
    const { deflateRawSync } = await import('node:zlib');
    const { crc32 } = await import('node:zlib');
    const raw = Buffer.from('deflated binary payload');
    const def = deflateRawSync(raw), nm = Buffer.from('bollocks');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);                       // method: deflate
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(def.length, 18); local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nm.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10); cd.writeUInt32LE(crc32(raw), 16);
    cd.writeUInt32LE(def.length, 20); cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nm.length, 28);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cd.length + nm.length, 12);
    eocd.writeUInt32LE(30 + nm.length + def.length, 16);
    const zip = Buffer.concat([local, nm, def, cd, nm, eocd]);
    assert.equal(unzipEntry(zip, 'bollocks').toString(), 'deflated binary payload');
});

test('untarGz extracts a GitHub-shaped tarball with strip=1', () => {
    // Build a fixture the way GitHub's /tarball endpoint shapes it: one
    // top-level dir containing the tree, a subdir, an exec file, and a
    // symlink (materialized as a copy — the overlay wants real files).
    const fix = tmp('untar-src'), out = tmp('untar-out');
    fs.mkdirSync(path.join(fix, 'repo-abc123', 'src'), { recursive: true });
    fs.writeFileSync(path.join(fix, 'repo-abc123', 'package.json'), '{"name":"x"}');
    fs.writeFileSync(path.join(fix, 'repo-abc123', 'src', 'run.sh'), '#!/bin/sh\necho hi\n');
    fs.chmodSync(path.join(fix, 'repo-abc123', 'src', 'run.sh'), 0o755);
    fs.symlinkSync('package.json', path.join(fix, 'repo-abc123', 'pkg-link.json'));
    const tgz = execFileSync('tar', ['-czf', '-', '-C', fix, 'repo-abc123'], { encoding: 'buffer', maxBuffer: 1 << 26 });
    fs.mkdirSync(out, { recursive: true });
    untarGz(tgz, out, { strip: 1 });
    assert.equal(fs.readFileSync(path.join(out, 'package.json'), 'utf8'), '{"name":"x"}');
    assert.equal(fs.readFileSync(path.join(out, 'src', 'run.sh'), 'utf8'), '#!/bin/sh\necho hi\n');
    assert.equal(fs.statSync(path.join(out, 'src', 'run.sh')).mode & 0o111, 0o111);
    // Symlink lands as a real copy.
    assert.equal(fs.readFileSync(path.join(out, 'pkg-link.json'), 'utf8'), '{"name":"x"}');
    assert.ok(!fs.lstatSync(path.join(out, 'pkg-link.json')).isSymbolicLink());
});

test('seaAsset matches the platform binary among release assets', () => {
    const asset = n => ({ name: n, browser_download_url: `https://x/${n}` });
    const release = { assets: [
        asset('bollocks-server-0.9.9-docker-bundle.zip'), asset('bollocks-server-0.9.9-source.zip'),
        asset('bollocks-client-0.9.9-android.apk'), asset('bollocks-server-0.9.9-android.apk'),
        asset('bollocks-server-0.9.9-windows-x64-console.exe'), asset('bollocks-server-0.9.9-windows-desktop.zip'),
        asset('bollocks-server-0.9.9-linux-x64-console.zip'), asset('bollocks-server-0.9.9-linux-desktop.zip'),
        asset('bollocks-server-0.9.9-macos-arm64-console.zip'), asset('bollocks-server-0.9.9-macos-arm64-desktop.zip'),
        asset('bollocks-server-0.9.9-macos-x64-console.zip'), asset('bollocks-server-0.9.9-macos-x64-desktop.zip'),
    ]};
    const want = process.platform === 'win32' ? 'bollocks-server-0.9.9-windows-x64-console.exe'
        : process.platform === 'linux' ? 'bollocks-server-0.9.9-linux-x64-console.zip'
        : `bollocks-server-0.9.9-macos-${process.arch}-console.zip`;
    assert.equal(seaAsset(release)?.name, want);
    // Pre-rename releases used -<platform>.<ext> without -console — still
    // matched so old releases stay updatable.
    const oldWant = process.platform === 'win32' ? 'bollocks-0.9.9-windows-x64.exe'
        : process.platform === 'linux' ? 'bollocks-0.9.9-linux-x64.zip'
        : `bollocks-0.9.9-macos-${process.arch}.zip`;
    assert.equal(seaAsset({ assets: [asset(oldWant)] })?.name, oldWant);
    assert.equal(seaAsset({ assets: [] }), null);
    assert.equal(seaAsset({}), null);
});

test('seaSwapScript moves <exe>.new over the exe and relaunches it', () => {
    const s = seaSwapScript('/dir/my exe', 1234);
    assert.match(s, /my exe/);
    assert.match(s, /\.new/);
    if (process.platform === 'win32') assert.match(s, /start "" ".*my exe"/);
    else { assert.match(s, /kill -0 1234/); assert.match(s, /mv -f/); assert.match(s, /nohup/); }
});

test('stageSeaUpdate downloads the asset and stages exe.new + swap script', async () => {
    const bin = Buffer.from('FAKE-NEW-EXE\x00');
    const zipped = process.platform !== 'win32';   // linux/macos assets are zips
    const payload = zipped ? zipStore([{ name: 'bollocks', buf: bin }]) : bin;
    const srv = http.createServer((req, res) => res.end(payload));
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    try {
        const exe = path.join(tmp('sea-stage'), 'bollocks' + (process.platform === 'win32' ? '.exe' : ''));
        fs.mkdirSync(path.dirname(exe), { recursive: true });
        const asset = { name: `bollocks-0.9.9-x${zipped ? '.zip' : '.exe'}`, browser_download_url: `http://127.0.0.1:${srv.address().port}/asset` };
        const sw = await stageSeaUpdate(asset, exe);
        assert.deepEqual(fs.readFileSync(exe + '.new'), bin);
        assert.match(fs.readFileSync(sw.file, 'utf8'), /\.new/);
    } finally { srv.close(); }
});
