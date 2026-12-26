// Desktop-shell auth — BOLLOCKS_SHELL_KEY loopback trust, the
// /api/shell/login admin-password gate for remote/attached servers, and
// the admin monitor's see-every-room reads (roomViewer).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import { boot, tmp, asUser, pub } from './helpers.js';

describe('desktop shell auth', () => {
    let s;
    before(async () => {
        s = await boot(tmp('shell'), { BOLLOCKS_SHELL_KEY: 'test-shell-key' });
    });
    after(async () => { await s.stop(); });

    test('x-bollocks-shell authenticates loopback as the admin — no session', async () => {
        assert.equal((await s.get('me', { creds: false })).status, 401);
        assert.equal((await s.get('me', { creds: false, headers: { 'x-bollocks-shell': 'nope' } })).status, 401);
        const r = await s.get('me', { creds: false, headers: { 'x-bollocks-shell': 'test-shell-key' } });
        assert.equal(r.status, 200);
        assert.equal(r.json.handle, 'admin');
        assert.equal(r.json.admin, true);
    });

    test('/api/shell/login is the admin gate — handle+password, admins only', async () => {
        assert.equal((await pub(s).post('shell/login', {})).status, 400);
        assert.equal((await pub(s).post('shell/login', { handle: 'admin', password: 'wrong' })).status, 401);
        // a non-admin's valid credentials still fail — the monitor is an admin console
        assert.equal((await pub(s).post('shell/login', { handle: 'alice', password: 'changeme' })).status, 401);
        const r = await pub(s).post('shell/login', { handle: 'admin', password: 'changeme' });
        assert.equal(r.status, 200);
        assert.ok(r.json.token);
        // The token is a real admin session.
        const me = await s.get('me', { creds: false, headers: { Authorization: `Bearer ${r.json.token}` } });
        assert.equal(me.status, 200);
        assert.equal(me.json.handle, 'admin');
    });

    test('admins monitor every room — list, view, stream; non-members stay gated', async () => {
        await s.login('admin');
        const aliceRoom = await asUser(s, 'alice')(async () =>
            (await s.post('rooms', { name: 'Alice Only' })).json.id);
        // admin isn't seated in alice's room — still lists + views + streams it
        assert.ok((await s.get('rooms')).json.rooms.some(r => r.id === aliceRoom));
        assert.equal((await s.get(`room?id=${aliceRoom}`)).status, 200);
        const stream = await fetch(`${s.base}/api/stream?room=${aliceRoom}`,
            { headers: { Authorization: `Bearer ${s.token}` } });
        assert.equal(stream.status, 200);
        await stream.body.cancel();
        // ...and can narrate into it via /sys, but normal speech stays
        // member-gated, and non-admins can't watch either
        assert.equal((await s.post('say', { room: aliceRoom, text: 'admin talk' })).status, 403);
        const sys = await s.post('say', { room: aliceRoom, text: '/sys a hush falls' });
        assert.equal(sys.status, 200);
        assert.equal(sys.json.text, 'a hush falls');
        await s.post('register', { handle: 'mallory', password: 'changeme' });
        await asUser(s, 'mallory')(async () => {
            assert.equal((await s.get(`room?id=${aliceRoom}`)).status, 403);
            assert.ok(!(await s.get('rooms')).json.rooms.some(r => r.id === aliceRoom));
        });
        await s.post('rooms/delete', { id: aliceRoom });
    });
});
