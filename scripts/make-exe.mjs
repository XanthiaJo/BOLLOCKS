#!/usr/bin/env node
// Build a standalone BOLLOCKS executable via Node's single-executable
// application support (node --build-sea). The app is bundled into a
// store-only ZIP mounted as a read-only VFS at runtime ("useVfs" +
// "vfsArchive"); node:sqlite and every other dependency are builtin, so
// the output is a single self-contained binary — no npm install, no Node
// prerequisite for the end user.
//
//   node scripts/make-exe.mjs [--out dist/bollocks] [--node /path/to/node]
//
// --node selects the binary the app is injected into — point it at a
// downloaded node.org binary for another OS/arch to cross-build (the VFS
// build uses no code cache or snapshot, so the blob is portable).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { zipStore } from './lib/zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const outBase = arg('--out', 'dist/bollocks');
const nodeBin = arg('--node', process.execPath);
// The target platform is the injected binary's, not the builder's —
// node.exe targets get .exe, unix `node` binaries get no extension.
const OUT = path.resolve(ROOT, outBase + (/\.exe$/i.test(nodeBin) && !/\.exe$/i.test(outBase) ? '.exe' : ''));

const walk = (dir, base, prefix) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap(d => d.isDirectory()
        ? walk(path.join(dir, d.name), base, `${prefix}${d.name}/`)
        : [{ name: `${prefix}${d.name}`, file: path.join(dir, d.name) }]);

// The SEA mounts the archive at a virtual root and places the main script
// at that root — so src/ flattens to / (its imports resolve beside it) and
// public/ + package.json keep the layout files.js/version.js resolve.
const entries = [
    ...walk(path.join(ROOT, 'src'), 'src', ''),
    ...walk(path.join(ROOT, 'public'), 'public', 'public/'),
    { name: 'package.json', file: path.join(ROOT, 'package.json') },
].map(e => ({ name: e.name, buf: fs.readFileSync(e.file) }));

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const zip = path.join(path.dirname(OUT), 'bollocks-app.zip');
fs.writeFileSync(zip, zipStore(entries));

const config = {
    main: 'src/server.js',
    mainFormat: 'module',
    executable: nodeBin,
    output: OUT,
    useVfs: true,
    vfsArchive: zip,
    disableExperimentalSEAWarning: true,
    execArgv: ['--no-warnings'],
};
const cfgPath = path.join(path.dirname(OUT), 'sea-config.json');
fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2));

execFileSync(process.execPath, ['--build-sea', cfgPath], { cwd: ROOT, stdio: 'inherit' });
console.log(`\nBuilt ${OUT} (${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB)`);
