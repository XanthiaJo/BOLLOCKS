// Playwright resolver: prefer an installed package, fall back to the
// newest playwright in the npx cache (npx playwright install works
// without a project dependency).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

async function load() {
    try { return await import('playwright'); } catch { /* not installed */ }
    // npx cache roots — npm's cache dir varies (npm_config_cache env,
    // ~/.npm on POSIX, %LocalAppData%\npm-cache on Windows, or anywhere
    // `npm config set cache` pointed it).
    const roots = [
        process.env.npm_config_cache && path.join(process.env.npm_config_cache, '_npx'),
        path.join(os.homedir(), '.npm', '_npx'),
        os.platform() === 'win32' && path.join(os.homedir(), 'AppData', 'Local', 'npm-cache', '_npx'),
        (() => { try { return path.join(execSync('npm config get cache').toString().trim(), '_npx'); } catch { return null; } })(),
    ].filter(Boolean);
    for (const npx of roots) {
        if (!fs.existsSync(npx)) continue;
        const hits = fs.readdirSync(npx)
            .map(d => path.join(npx, d, 'node_modules', 'playwright', 'index.mjs'))
            .filter(fs.existsSync);
        if (hits.length) return import(pathToFileURL(hits[0]).href);
    }
    // Global installs (npm -g) as last resort
    try {
        const req = createRequire(import.meta.url);
        return req('playwright');
    } catch { /* fall through */ }
    throw new Error('playwright not found — run `npm i -D playwright` or `npx playwright install chromium`');
}
export const { chromium } = await load();
