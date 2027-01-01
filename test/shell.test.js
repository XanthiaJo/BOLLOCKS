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

    test('monitoring rides the shell auth path — key + shell-login tokens see every room', async () => {
        const aliceRoom = await asUser(s, 'alice')(async () =>
            (await s.post('rooms', { name: 'Alice Only' })).json.id);
        const monitor = async (get, post) => {
            assert.ok((await get('rooms')).json.rooms.some(r => r.id === aliceRoom));
            assert.equal((await get(`room?id=${aliceRoom}`)).status, 200);
            const stream = await post.stream(aliceRoom);
            assert.equal(stream.status, 200);
            await stream.body.cancel();
            // ...can narrate into it via /sys, but normal speech stays member-gated
            assert.equal((await post('say', { room: aliceRoom, text: 'shell talk' })).status, 403);
            const sys = await post('say', { room: aliceRoom, text: '/sys a hush falls' });
            assert.equal(sys.status, 200);
            assert.equal(sys.json.text, 'a hush falls');
        };
        // Path 1: the loopback key.
        const keyH = { 'x-bollocks-shell': 'test-shell-key' };
        await monitor(
            p => s.get(p, { creds: false, headers: keyH }),
            Object.assign(
                (p, b) => s.post(p, b, { creds: false, headers: keyH }),
                { stream: room => fetch(`${s.base}/api/stream?room=${room}`, { headers: keyH }) }));

        // Path 2: a /api/shell/login token — sessions.shell marks it.
        const { json: { token: shellTok } } =
            await pub(s).post('shell/login', { handle: 'admin', password: 'changeme' });
        const tokH = { Authorization: `Bearer ${shellTok}` };
        await monitor(
            p => s.get(p, { creds: false, headers: tokH }),
            Object.assign(
                (p, b) => s.post(p, b, { creds: false, headers: tokH }),
                { stream: room => fetch(`${s.base}/api/stream?room=${room}`, { headers: tokH }) }));

        // Path 3: a plain web login as the SAME admin — not a monitor
        // (#498). It sees only its own rooms, can't view/stream/sys
        // alice's, exactly like any non-member.
        await s.login('admin');
        assert.ok(!(await s.get('rooms')).json.rooms.some(r => r.id === aliceRoom));
        assert.equal((await s.get(`room?id=${aliceRoom}`)).status, 403);
        const adminStream = await fetch(`${s.base}/api/stream?room=${aliceRoom}`,
            { headers: { Authorization: `Bearer ${s.token}` } });
        assert.equal(adminStream.status, 403);
        await adminStream.body.cancel().catch(() => {});
        assert.equal((await s.post('say', { room: aliceRoom, text: '/sys a hush falls' })).status, 403);
        // non-admins stay gated too, of course
        await s.post('register', { handle: 'mallory', password: 'changeme' });
        await asUser(s, 'mallory')(async () => {
            assert.equal((await s.get(`room?id=${aliceRoom}`)).status, 403);
            assert.ok(!(await s.get('rooms')).json.rooms.some(r => r.id === aliceRoom));
        });
        await asUser(s, 'alice')(() => s.post('rooms/delete', { id: aliceRoom }));
    });
});
