// BOLLOCKS_REMOTE remote/monitor mode — a second binary instance that
// serves the static UI locally while proxying every /api/* call upstream
// (JSON calls, uploads, and the SSE stream alike).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import { boot, tmp } from './helpers.js';

describe('remote mode (BOLLOCKS_REMOTE)', () => {
    let remote, mon, room;
    before(async () => {
        remote = await boot(tmp('remote-host'));
        await remote.login('admin');
        room = (await remote.post('rooms', { name: 'Upstream Room' })).json.id;
        mon = await boot(tmp('remote-mon'), { BOLLOCKS_REMOTE: remote.base });
    });
    after(async () => { await mon.stop(); await remote.stop(); });

    test('pages serve unauthenticated; the app 401s itself to login', async () => {
        const page = await mon.raw('GET', '/', { creds: false, drain: false });
        assert.equal(page.status, 200); // no local session check in remote mode
        assert.match(await page.text(), /<html/i);
        // /api is never answered locally — unauthenticated proxies upstream.
        const anon = await mon.get('rooms', { creds: false });
        assert.equal(anon.status, 401);
    });

    test('login + reads + writes pass through to the remote', async () => {
        const login = await mon.post('login', { handle: 'admin', password: 'changeme' }, { creds: false });
        assert.equal(login.status, 200);
        mon.useCreds(login.json.token, '');
        const rooms = await mon.get('rooms');
        assert.equal(rooms.status, 200);
        assert.ok(rooms.json.rooms.some(r => r.id === room));
        const said = await mon.post('say', { room, text: 'hello through the proxy' });
        assert.equal(said.status, 200);
        const upstream = await remote.get(`room?id=${room}`);
        assert.ok(upstream.json.messages.some(m => m.text === 'hello through the proxy'));
    });

    test('the SSE stream proxies too', async () => {
        const res = await fetch(`${mon.base}/api/stream?room=${room}`, { headers: { Authorization: `Bearer ${mon.token}` } });
        assert.equal(res.status, 200);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        const deadline = Date.now() + 4000;
        let buf = '';
        try {
            await mon.post('say', { room, text: 'stream me upstream' });
            while (Date.now() < deadline && !buf.includes('stream me upstream')) {
                const r = await Promise.race([reader.read(), new Promise(x => setTimeout(() => x(null), 300))]);
                if (r === null) continue;
                if (r.done) break;
                buf += dec.decode(r.value);
            }
            assert.ok(buf.includes('stream me upstream'), `SSE got: ${buf.slice(-200)}`);
        } finally { reader.cancel().catch(() => {}); }
    });

    test('/api/version reports the remote build', async () => {
        assert.equal((await mon.get('version')).json.version, (await remote.get('version')).json.version);
    });
});
