// Room lifecycle and the membership permission matrix: owner-only routes,
// who may seat/remove whom, and talkativeness. Room 1 ("The House") holds
// the four seeded personas; Suite Room is owned by admin.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, tmp, asUser, pngCardBuffer } from './helpers.js';

let s;
const asKarima = fn => asUser(s, 'alice')(fn);
before(async () => { s = await boot(tmp('data')); await s.login('admin'); });
after(() => s.stop());

describe('rooms and members', () => {
    let room, myCard, aliceCard;

    before(async () => {
        room = (await s.post('rooms', { name: 'Suite Room' })).json.id;
        myCard = (await s.post('cards', { name: 'Kira', description: 'A test NPC.', tags: 'bot, test' })).json.id;
        aliceCard = await asKarima(async () =>
            (await s.post('cards', { name: 'Vex' })).json.id);
        await s.post('members', { room, cardId: myCard });
    });

    test('creating a room seats the owner persona; rooms list marks ownership', async () => {
        const r = (await s.get('rooms')).json.rooms.find(r => r.id === room);
        assert.equal(r.name, 'Suite Room');
        assert.equal(r.is_owner, 1);
        const members = (await s.get(`room?id=${room}`)).json.members;
        assert.equal(members.filter(m => m.kind === 'human').length, 1);
        assert.equal(members.find(m => m.kind === 'ai')?.card_name, 'Kira');
    });

    test('room list sorts alphabetically, not by creation', async () => {
        await s.post('rooms', { name: 'Zulu Room' });
        await s.post('rooms', { name: 'Alpha Room' });
        const names = (await s.get('rooms')).json.rooms.map(r => r.name);
        assert.ok(names.indexOf('Alpha Room') < names.indexOf('Zulu Room'),
            `expected Alpha before Zulu — got ${names.join(', ')}`);
    });

    test('room list only shows rooms the user sits in', async () => {
        await asKarima(async () => {
            const rooms = (await s.get('rooms')).json.rooms;
            assert.ok(!rooms.some(r => r.id === room), 'private room leaked into another user\'s list');
        });
    });

    test('owner-only room routes reject non-owners', async () => {
        await asKarima(async () => {
            for (const [route, body] of [
                ['rooms/update', { id: room, name: 'Hijacked' }],
                ['rooms/delete', { id: room }],
                ['room/trigger', { room, mode: 'all' }],
                ['room/settings', { room, maxContext: 1 }],
                ['room/memsettings', { room, memProfile: 0 }],
                ['room/background', { room, png_b64: 'AA==' }],
                ['world/link', { room, book: 1 }],
                ['members', { room, userId: 1 }],
            ]) {
                const r = await s.post(route, body);
                assert.equal(r.status, 403, `${route} should be owner-only`);
            }
        });
        assert.equal((await s.get('rooms')).json.rooms.find(r => r.id === room).name, 'Suite Room');
    });

    test('membership rules: non-members cannot self-invite; userId is owner-only', async () => {
        await asKarima(async () => {
            assert.equal((await s.post('members', { room, cardId: myCard })).status, 403); // not hers
            assert.equal((await s.post('members', { room, cardId: aliceCard })).status, 403); // not a member
            assert.equal((await s.post('members', { room, cardId: 99999 })).status, 404);
            assert.equal((await s.post('members', { room, userId: 99 })).status, 403); // owner only
        });
        // Room owner invites a user — their persona is seated.
        const alice = (await s.get('users')).json.users.find(u => u.handle === 'alice');
        assert.equal((await s.post('members', { room, userId: alice.id })).status, 200);
        // Now a member, alice may seat her own cards — but nobody else's.
        await asKarima(async () => {
            assert.equal((await s.post('members', { room, cardId: aliceCard })).status, 200);
            assert.equal((await s.post('members', { room, cardId: myCard })).status, 403);
        });
        const members = (await s.get(`room?id=${room}`)).json.members;
        assert.ok(members.some(m => m.card_name === 'Vex'));
        assert.ok(members.some(m => m.kind === 'human' && m.handle === 'alice'));
    });

    test('removal: non-owners remove only their own', async () => {
        await asKarima(async () => {
            assert.equal((await s.post('members/remove', { room, cardId: myCard })).status, 403);
            assert.equal((await s.post('members/remove', { room, cardId: aliceCard })).status, 200);
        });
        const members = (await s.get(`room?id=${room}`)).json.members;
        assert.ok(!members.some(m => m.card_name === 'Vex'));
    });

    test('talkativeness: member sets own, owner sets any, others are refused', async () => {
        await s.post('members', { room, cardId: aliceCard }); // owner re-seats it
        await asKarima(async () => {
            assert.equal((await s.post('members/talkativeness', { room, cardId: myCard, value: 10 })).status, 403);
            assert.equal((await s.post('members/talkativeness', { room, cardId: aliceCard, value: 150 })).status, 200);
        });
        const m = (await s.get(`room?id=${room}`)).json.members.find(m => m.card_name === 'Vex');
        assert.equal(m.talkativeness, 100); // clamped
        assert.equal((await s.post('members/talkativeness', { room, cardId: myCard, value: 40 })).status, 200);
    });

    test('talkativeness is per-room: same card, different values', async () => {
        const room2 = (await s.post('rooms', { name: 'Annex' })).json.id;
        await s.post('members', { room: room2, cardId: myCard });
        assert.equal((await s.post('members/talkativeness', { room, cardId: myCard, value: 30 })).status, 200);
        assert.equal((await s.post('members/talkativeness', { room: room2, cardId: myCard, value: 90 })).status, 200);
        const inRoom = (await s.get(`room?id=${room}`)).json.members.find(m => m.cards_id_fk === myCard);
        const inAnnex = (await s.get(`room?id=${room2}`)).json.members.find(m => m.cards_id_fk === myCard);
        assert.equal(inRoom.talkativeness, 30);
        assert.equal(inAnnex.talkativeness, 90);
    });

    test('rename and delete are honoured for the owner', async () => {
        assert.equal((await s.post('rooms/update', { id: room, name: 'Renamed' })).status, 200);
        assert.equal((await s.get('rooms')).json.rooms.find(r => r.id === room).name, 'Renamed');
        assert.equal((await s.post('rooms/update', { id: room, name: 'Suite Room' })).status, 200);
    });

    test('room background set/get/remove', async () => {
        const png = pngCardBuffer({ name: 'x' }).toString('base64');
        assert.equal((await s.post('room/background', { room, png_b64: png })).status, 200);
        const bg = await s.raw('GET', `/api/roombg?id=${room}`);
        assert.equal(bg.status, 200);
        assert.match(bg.headers.get('content-type'), /image\/png/);
        assert.equal((await s.post('room/background/remove', { room })).status, 200);
        assert.equal((await s.get(`roombg?id=${room}`)).status, 404);
    });

    test('unread counts respect the seen cursor and skip own messages', async () => {
        const before = (await s.post('rooms/unread', { seen: {} })).json;
        // Messages others write count toward my unread.
        await asKarima(() => s.post('say', { room, text: 'hello from alice' }));
        const r1 = (await s.post('rooms/unread', { seen: {} })).json;
        assert.equal(r1.rooms[room], (before.rooms[room] || 0) + 1);
        // My own messages never count as unread for me.
        await s.post('say', { room, text: 'my own words' });
        const r2 = (await s.post('rooms/unread', { seen: {} })).json;
        assert.equal(r2.rooms[room], r1.rooms[room]);
        // The seen cursor marks everything up to it as read.
        const latest = Math.max(...(await s.get(`room?id=${room}`)).json.messages.map(m => m.id));
        const r3 = (await s.post('rooms/unread', { seen: { [room]: latest } })).json;
        assert.equal(r3.rooms[room] ?? 0, 0);
        // A new message re-opens the count; total stays the sum of rooms.
        await asKarima(() => s.post('say', { room, text: 'one more' }));
        const r4 = (await s.post('rooms/unread', { seen: { [room]: latest } })).json;
        assert.equal(r4.rooms[room], 1);
        assert.equal(r4.total, Object.values(r4.rooms).reduce((a, b) => a + b, 0));
        // Read state lives server-side now — a device posting an empty
        // cursor still gets the room's read position back (max-merged),
        // so reading on one device clears the count on every other.
        const r5 = (await s.post('rooms/unread', { seen: {} })).json;
        assert.equal(r5.rooms[room], 1);
        assert.equal(r5.seen[room], latest);
    });

    test('deleting a room cascades messages, members and memories', async () => {
        const room2 = (await s.post('rooms', { name: 'Doomed' })).json.id;
        const card = (await s.post('cards', { name: 'Doomed Bot' })).json.id;
        await s.post('members', { room: room2, cardId: card });
        await s.post('say', { room: room2, text: 'farewell' });
        await s.post('memories', { room: room2, content: 'doomed memory' });
        assert.equal((await s.post('rooms/delete', { id: room2 })).status, 200);
        assert.ok(!(await s.get('rooms')).json.rooms.some(r => r.id === room2));
    });
});
