// GET /api/sysinfo — the Info page's admin-gated status route.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, tmp, asUser } from './helpers.js';

let s;
before(async () => { s = await boot(tmp('data')); await s.login('admin'); });
after(async () => { await s.stop(); });

describe('sysinfo', () => {
    test('returns build, storage and counts for the admin', async () => {
        const r = await s.get('sysinfo');
        assert.equal(r.status, 200);
        assert.match(r.json.version, /^\d+\.\d+\.\d+/);
        assert.ok(r.json.repo.includes('/'));
        assert.ok(r.json.sizes.data >= r.json.sizes.db && r.json.sizes.db > 0);
        if (r.json.disk) assert.ok(r.json.disk.total > r.json.disk.free);
        for (const k of ['users', 'rooms', 'cards', 'messages', 'memories'])
            assert.ok(Number.isInteger(r.json.counts[k]), k);
        assert.ok(r.json.counts.users >= 1); // admin exists
    });

    test('non-admins get 403', async () => {
        await asUser(s, 'alice')(async () => {
            assert.equal((await s.get('sysinfo')).status, 403);
        });
    });
});
