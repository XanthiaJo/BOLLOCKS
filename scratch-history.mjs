// Scratch: exercise the `history` tool against a copy of the LIVE db.
process.env.BOLLOCKS_DATA = '/tmp/bollocks-livedb';
const { db } = await import('./src/db.js');
const { runTool } = await import('./src/lib/tools.js');

// creamms's real binding: history → profile 9.
const conn = { users_id_fk: 1, api_profiles_id_pk: 9 };
const ROOM = 2; // The House — 4221 msgs

console.log('== history {} (plain page) ==');
console.log(await runTool('history', '{}', conn, ROOM));

// search: pick real words from real messages
const sample = db.prepare(`SELECT text FROM messages WHERE rooms_id_fk=? AND sys=0 AND length(text)>30 ORDER BY messages_id_pk DESC LIMIT 8`).all(ROOM);
for (const m of sample) {
    const w = (m.text.match(/[A-Za-z']{5,}/g) || [])[0];
    if (!w) continue;
    console.log(`\n== search "${w}" ==`);
    console.log(await runTool('history', JSON.stringify({ search: w }), conn, ROOM));
}

console.log('\n== search UPPERCASE ==');
console.log(await runTool('history', JSON.stringify({ search: 'KETTLE' }), conn, ROOM));

console.log('\n== search "%" (LIKE wildcard — returns everything?) ==');
console.log((await runTool('history', JSON.stringify({ search: '%', count: 3 }), conn, ROOM)).split('\n').slice(0, 6).join('\n'));

console.log('\n== search with _ wildcard "s_e" ==');
console.log((await runTool('history', JSON.stringify({ search: 's_e', count: 3 }), conn, ROOM)).split('\n').slice(0, 6).join('\n'));

// paging
const last = db.prepare('SELECT MAX(messages_id_pk) id FROM messages WHERE rooms_id_fk=?').get(ROOM).id;
console.log(`\n== before #${last} count 3 ==`);
console.log(await runTool('history', JSON.stringify({ before: last, count: 3 }), conn, ROOM));
console.log(`\n== after #${last - 3} ==`);
console.log(await runTool('history', JSON.stringify({ after: last - 3 }), conn, ROOM));
console.log(`\n== search+page combo: "tea" before #${last} count 5 ==`);
console.log(await runTool('history', JSON.stringify({ search: 'tea', before: last, count: 5 }), conn, ROOM));

// edge inputs
console.log('\n== count 500 → capped 40; line count ==');
const big = await runTool('history', JSON.stringify({ count: 500 }), conn, ROOM);
console.log(big.split('\n').length, 'lines; ends:', big.slice(-90));
console.log('\n== count 0 / negative / garbage ==');
console.log(await runTool('history', '{"count":0}', conn, ROOM) === '' ? '(empty)' : 'ok');
console.log(await runTool('history', '{"count":"abc"}', conn, ROOM) === '' ? '(empty)' : 'ok');
console.log('\n== search no-match ==');
console.log(await runTool('history', '{"search":"zzqqxnever"}', conn, ROOM));
console.log('\n== unbound caller (entropy75, no history bound) ==');
console.log(await runTool('history', '{}', { users_id_fk: 5, api_profiles_id_pk: 3 }, ROOM));
console.log('\n== no room context ==');
console.log(await runTool('history', '{}', conn, null));
