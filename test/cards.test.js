// Character cards: owner-scoped CRUD, avatars (fallback SVG + upload),
// and ST card import (JSON + PNG with tEXt chunk).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, tmp, asUser, pngCardBuffer } from './helpers.js';

let s;
const asKarima = fn => asUser(s, 'alice')(fn);
before(async () => { s = await boot(tmp('data')); await s.login('admin'); });
after(() => s.stop());

describe('cards and avatars', () => {
    test('card CRUD is owner-scoped', async () => {
        assert.equal((await s.post('cards', {})).status, 400);
        const id = (await s.post('cards', { name: 'Temp', description: 'd' })).json.id;
        assert.equal((await s.post('cards/update', { id, name: 'Temp2' })).status, 200);
        assert.ok((await s.get('cards')).json.cards.some(c => c.id === id && c.name === 'Temp2'));

        await asKarima(async () => {
            assert.equal((await s.post('cards/update', { id, name: 'Stolen' })).status, 200); // silent no-op…
            assert.equal((await s.post('cards/delete', { id })).status, 200); // …same for delete
        });
        assert.ok((await s.get('cards')).json.cards.some(c => c.id === id && c.name === 'Temp2'));

        assert.equal((await s.post('cards/delete', { id })).status, 200);
        assert.ok(!(await s.get('cards')).json.cards.some(c => c.id === id));
    });

    test('cards/update profileId is tri-state: absent keeps, null unpins', async () => {
        const pid = (await s.post('profiles', { name: 'PinProf', apiUrl: 'http://x/v1', model: 'm' })).json.id;
        const id = (await s.post('cards', { name: 'Pinned', profileId: pid })).json.id;
        const pinOf = async () => (await s.get('cards')).json.cards.find(c => c.id === id)?.api_profiles_id_fk;
        assert.equal(await pinOf(), pid);
        assert.equal((await s.post('cards/update', { id, name: 'Pinned2' })).status, 200); // no profileId
        assert.equal(await pinOf(), pid);
        assert.equal((await s.post('cards/update', { id, profileId: null })).status, 200); // explicit unpin
        assert.equal(await pinOf(), null);
        assert.equal((await s.post('cards/delete', { id })).status, 200);
        assert.equal((await s.post('profiles/delete', { id: pid })).status, 200);
    });

    test('avatar: fallback SVG, upload restricted to the owner', async () => {
        const id = (await s.post('cards', { name: 'NoPic' })).json.id;
        const svg = await s.raw('GET', `/api/avatar?id=${id}`);
        assert.equal(svg.status, 200);
        assert.match(svg.headers.get('content-type'), /image\/svg\+xml/);
        assert.match(svg.headers.get('cache-control'), /max-age=3600/);

        await asKarima(async () => {
            assert.equal((await s.post('cards/avatar', { id, png_b64: 'AA==' })).status, 403);
        });
        assert.equal((await s.post('cards/avatar', { id, png_b64: pngCardBuffer({}).toString('base64') })).status, 200);
        const png = await s.raw('GET', `/api/avatar?id=${id}`);
        assert.match(png.headers.get('content-type'), /image\/png/);
        assert.match(png.headers.get('cache-control'), /max-age=3600/);
        await asKarima(async () => {
            assert.equal((await s.post('cards/avatar', { id, del: true })).status, 403);
        });
        assert.equal((await s.post('cards/avatar', { id, del: true })).status, 200);
        const svg2 = await s.raw('GET', `/api/avatar?id=${id}`);
        assert.match(svg2.headers.get('content-type'), /image\/svg\+xml/);
        await s.post('cards/delete', { id });
    });

    test('JSON and PNG card import normalize ST fields', async () => {
        const j = await s.post('cards/import', { card: { spec: 'chara_card_v2', data: { name: 'JsonBot', description: 'dj', tags: ['a'] } } });
        assert.equal(j.status, 200);
        assert.equal(j.json.name, 'JsonBot');
        const p = await s.post('cards/import', { png_b64: pngCardBuffer({ name: 'PngBot', description: 'dp' }).toString('base64') });
        assert.equal(p.status, 200);
        assert.equal(p.json.name, 'PngBot');
        assert.equal((await s.post('cards/import', { png_b64: Buffer.from('notapng').toString('base64') })).status, 400);
        for (const name of ['JsonBot', 'PngBot'])
            await s.post('cards/delete', { id: (await s.get('cards')).json.cards.find(c => c.name === name).id });
    });

    test('refs: every place a character is mentioned', async () => {
        const wren = (await s.get('cards')).json.cards.find(c => c.name === 'Wren');
        const r = await s.get(`cards/refs?id=${wren.id}`);
        assert.equal(r.status, 200);
        assert.ok(r.json.rooms.some(x => x.name === 'The House'));
        // Content mention, trigger word, state_key, and card-scoped pin all surface.
        assert.ok(r.json.memories.some(m => m.content.includes('Wren considers')));
        assert.ok(r.json.memories.some(m => m.state_key === 'Wren'));
        assert.ok(r.json.memories.some(m => m.scoped === wren.id));
        // The seeded constant lorebook entry names her.
        assert.ok(r.json.entries.some(e => e.constant === 1 && e.content.includes('Wren')));
        assert.equal((await s.get('cards/refs?id=99999')).status, 404);
    });

    test('deleting a card with messages and scoped memories works', async () => {
        // Wren is seated in The House, has a message, and a card-scoped
        // memory — previously this 500ed on a FOREIGN KEY constraint.
        const wren = (await s.get('cards')).json.cards.find(c => c.name === 'Wren');
        assert.ok(wren);
        assert.equal((await s.post('cards/delete', { id: wren.id })).status, 200);
        assert.ok(!(await s.get('cards')).json.cards.some(c => c.name === 'Wren'));
        const members = (await s.get('room?id=1')).json.members;
        assert.ok(!members.some(m => m.card_name === 'Wren'));
    });
});
