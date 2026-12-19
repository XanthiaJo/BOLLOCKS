// Standalone-exe packaging (--build-sea): the store-zip writer the
// vfsArchive is built from, plus the path fallbacks SEA mode relies on.
// The full exe build runs in release tooling, not CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isSea } from 'node:sea';
import { zipStore } from '../scripts/lib/zip.mjs';
import './helpers.js'; // BOLLOCKS_DATA isolation for the transitive db import

test('zipStore emits a readable store-only archive', () => {
    const entries = [
        { name: 'server.js', buf: Buffer.from('console.log(1)') },
        { name: 'public/index.html', buf: Buffer.from('<h1>hi</h1>') },
        { name: 'deep/nested/file.txt', buf: Buffer.from('data') },
    ];
    const zip = zipStore(entries);
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    // Ask an independent reader to list it; fall back to central-directory
    // structure checks when no external unzip tool exists on this host.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
    const file = path.join(tmp, 'app.zip');
    fs.writeFileSync(file, zip);
    try {
        execFileSync('tar', ['-tf', file], { stdio: 'pipe' });
    } catch {
        // no tar on this host — verify central directory manually
        const eocd = zip.length - 22;
        assert.equal(zip.readUInt32LE(eocd), 0x06054b50);
        assert.equal(zip.readUInt16LE(eocd + 8), 3);
        assert.equal(zip.readUInt16LE(eocd + 10), 3);
        const cdOff = zip.readUInt32LE(eocd + 16);
        assert.equal(zip.readUInt32LE(cdOff), 0x02014b50);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('files.js PUB resolves in repo layout (SEA fallback stays valid)', async () => {
    const { PUB } = await import('../src/lib/files.js');
    assert.ok(fs.existsSync(path.join(PUB, 'index.html')));
});

test('node:sea is importable and isSea() is false outside a SEA', () => {
    assert.equal(isSea(), false);
});
