// Live chat routes: SSE stream, say, generate, delete, genstats.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, activeProfile, AI_MEMBERS, ACP_JOIN, ACP_COLS, aiMembers, personaCard, profileConn } from '../db.js';
import { send, readBody, bodyId, qparams, qnum } from '../lib/util.js';
import { roomMember, roomViewer, roomOwnerOnly, isAdmin } from '../lib/access.js';
import { streams, push, pushMsg, msgById, aiTyping, sayAs } from '../lib/sse.js';
import { rollDice, formatRoll } from '../lib/dice.js';
import { runTool, toolDefsFor } from '../lib/tools.js';
import { generateReply, genStats, memCtxJson } from '../generate.js';
import { kickSummarize, reextractForMessage } from '../memwriter.js';
import { answerPermission, stopAgent } from '../lib/acp.js';
import { MSGIMG_DIR, msgimgPath } from '../lib/files.js';
import { IMG_MIME, describeImage, imgSettings, purgeMsgImgs, visionProfile } from '../lib/vision.js';

// Rooms with a reply chain currently generating — a say arriving mid-chain
// doesn't start a second one; for an LLM multi-pick chain it's already in
// history, so the next pick sees it like any other context. That logic
// fails a single long-running turn though (an ACP agent can work for
// minutes — its prompt was fetched at turn start and never re-reads), so a
// say landing while busy is remembered in `retrigger` and re-evaluated
// when the chain drains instead of going unheard.
export const genBusy = new Set(); // rooms mid-generation — say() chains and the chatsweep both respect it
const retrigger = new Map(); // rooms_id_fk → say texts posted while the room was busy

// Fire the room's AI trigger policy for a say (or a re-eval after a busy
// chain drains — `trigText` is what 'named' matches against). A call while
// the room is genBusy doesn't evaluate anything: it folds `trigText` into
// the pending retrigger so the drain re-run sees the whole gap.
function fireRoomTrigger(roomId, trigText) {
    if (genBusy.has(roomId)) {
        retrigger.set(roomId, `${retrigger.get(roomId) || ''}\n${trigText || ''}`);
        return;
    }
    const roomRow = db.prepare('SELECT ai_trigger FROM rooms WHERE rooms_id_pk=?').get(roomId);
    if (!roomRow?.ai_trigger || roomRow.ai_trigger === 'manual') return;
    const ais = aiMembers(roomId, `c.*, c.cards_id_pk AS id, rm.talkativeness, ${ACP_COLS}`, 'ORDER BY rm.cards_id_fk');
    // Talkativeness: per-member 0–100% chance to reply (named always fires).
    const roll = c => Math.random() * 100 < (c.talkativeness ?? 50);
    let picks = [];
    if (roomRow.ai_trigger === 'all') {
        picks = ais.filter(roll);
        // 'all' guarantees a reply — when every roll fails, the
        // chattiest member speaks anyway.
        if (!picks.length && ais.length)
            picks = [ais.reduce((a, c) => (c.talkativeness ?? 50) > (a.talkativeness ?? 50) ? c : a)];
    }
    else if (roomRow.ai_trigger === 'named')
        picks = ais.filter(c => {
            let nicks = [];
            try { nicks = JSON.parse(c.nicknames || '[]'); } catch { /* malformed nickname list */ }
            return [c.name, ...nicks].filter(Boolean)
                .some(n => new RegExp('\\b' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(trigText || ''));
        });
    else if (roomRow.ai_trigger === 'roundrobin') picks = ais.length ? [ais[Math.floor(Math.random() * ais.length)]] : [];
    if (!picks.length) return;
    for (let i = picks.length - 1; i > 0; i--) { // roll for who speaks first
        const j = Math.floor(Math.random() * (i + 1));
        [picks[i], picks[j]] = [picks[j], picks[i]];
    }
    genBusy.add(roomId);
    (async () => {
        try {
            for (const card of picks) {
                aiTyping(roomId, card.name);
                try {
                    const rg = {};
                    const text = await generateReply(roomId, card, undefined, undefined, true, rg);
                    if (!text?.trim()) continue;
                    sayAs(roomId, card.id, text, memCtx(rg));
                } catch (e) { console.error('[gen]', e.message); }
                finally { aiTyping(roomId, card.name, true); }
            }
        } finally {
            genBusy.delete(roomId);
            kickSummarize(roomId);
            // Says that arrived mid-chain re-evaluate now — the pending
            // text is consumed first so a say landing during THIS re-run
            // queues the same way instead of recursing forever.
            const pending = retrigger.get(roomId);
            if (pending !== undefined) {
                retrigger.delete(roomId);
                fireRoomTrigger(roomId, pending);
            }
        }
    })();
}

// Swipe variants own their generation's sys lines. A regen pass still
// posts tool echoes/thinking live as rows (so the room watches it work),
// then they fold into the new variant's payload {t, s:[texts]} and the
// rows delete — otherwise they'd pile up at the room tail, after the
// reply they belong to. Variant 0 folds the ORIGINAL pass's sys rows the
// same way on the first regen, so every variant is self-contained.
const foldSys = (roomId, ids) => {
    if (!ids?.length) return [];
    const texts = [];
    for (const id of ids) {
        const r = db.prepare('SELECT text FROM messages WHERE messages_id_pk=?').get(id);
        if (!r) continue;
        texts.push(r.text);
        db.prepare('DELETE FROM messages WHERE messages_id_pk=?').run(id);
        push(roomId, { type: 'delete', id });
    }
    return texts;
};
// The original pass's sys rows for this reply: the contiguous block of
// sys lines carrying this card's generation prefix that sits between it
// and the previous non-sys message.
function foldOrigSys(roomId, msgId, cardName) {
    const rows = db.prepare(`SELECT m.messages_id_pk AS id FROM messages m
        WHERE m.rooms_id_fk=? AND m.messages_id_pk<? AND IFNULL(m.sys,0)>0
        AND instr(m.text, ?)=1 AND m.messages_id_pk > COALESCE(
            (SELECT MAX(messages_id_pk) FROM messages WHERE rooms_id_fk=? AND messages_id_pk<? AND IFNULL(sys,0)=0), 0)
        ORDER BY m.messages_id_pk`).all(roomId, msgId, `${cardName} → `, roomId, msgId);
    return rows.length ? foldSys(roomId, rows.map(r => r.id)) : [];
}
// Variant 0 is the original generation — it may have no row yet (replies
// without context pins stay row-less until first swiped). On the first
// new variant, its pass's sys rows fold in so every variant is
// self-contained; '[]' marks never-folded, and re-folding is a no-op
// (the live rows are already gone) so the fill is safely idempotent.
function foldV0(roomId, msgId, cardName) {
    const v0 = db.prepare('SELECT sys_fold FROM message_swipes WHERE messages_id_fk=? AND swipe_idx=0').get(msgId);
    if (v0?.sys_fold && v0.sys_fold !== '[]') return;
    const s = JSON.stringify(foldOrigSys(roomId, msgId, cardName));
    if (v0) db.prepare('UPDATE message_swipes SET sys_fold=? WHERE messages_id_fk=? AND swipe_idx=0').run(s, msgId);
    else db.prepare(`INSERT INTO message_swipes (messages_id_fk,swipe_idx,text,sys_fold)
        SELECT ?,0,text,? FROM messages WHERE messages_id_pk=?`).run(msgId, s, msgId);
}
// A new variant lands at the next free slot and becomes the live one —
// messages.text caches its text (display + FTS read the pointer target).
function pushVariant(roomId, msgId, cardName, text, gen) {
    foldV0(roomId, msgId, cardName);
    const idx = db.prepare('SELECT COALESCE(MAX(swipe_idx),-1)+1 AS i FROM message_swipes WHERE messages_id_fk=?').get(msgId).i;
    db.prepare(`INSERT INTO message_swipes (messages_id_fk,swipe_idx,text,sys_fold,mem_ids,arc_ids) VALUES (?,?,?,?,?,?)`)
        .run(msgId, idx, text, JSON.stringify(foldSys(roomId, gen?.sysIds)),
            JSON.stringify(gen?.memIds || []), JSON.stringify(gen?.arcIds || []));
    db.prepare('UPDATE messages SET swipe_idx=?, text=? WHERE messages_id_pk=?').run(idx, text, msgId);
    return idx;
}
// Stored per-variant (m/a cols) — the pair names the memory/arc rows the
// generating prompt injected.
const memCtx = memCtxJson;

// Regenerate the run of AI replies after `afterId`, in original speaking
// order — each reply regenerates against history ending just before
// itself, so an earlier regen is part of the next speaker's context.
// New text lands as a fresh active swipe variant (the swipe UI's model).
// A human's message ends the run; sys lines (tool echoes, catch-ups)
// don't regenerate but don't break it either.
async function regenChain(roomId, afterId) {
    const tail = db.prepare(`SELECT m.messages_id_pk AS id, m.cards_id_fk AS cid,
        IFNULL(m.sys,0) AS sys, IFNULL(c.is_persona,0) AS persona
        FROM messages m LEFT JOIN cards c ON c.cards_id_pk=m.cards_id_fk
        WHERE m.rooms_id_fk=? AND m.messages_id_pk>? ORDER BY m.messages_id_pk`).all(roomId, afterId);
    const run = [];
    for (const r of tail) {
        if (r.sys) continue;
        if (!r.cid || r.persona) break;
        run.push(r);
    }
    for (const r of run) {
        const card = db.prepare(`SELECT c.*, c.cards_id_pk AS id, ${ACP_COLS} ${AI_MEMBERS} AND c.cards_id_pk=?`).get(roomId, r.cid);
        if (!card) continue; // member left since — leave the reply be
        aiTyping(roomId, card.name);
        try {
            const gen = { sysIds: [] };
            const text = await generateReply(roomId, card, r.id, undefined, true, gen);
            if (text?.trim()) {
                pushVariant(roomId, r.id, card.name, text, gen);
                pushMsg(roomId, r.id, 'update');
                // Canon rewrite, awaited: the next speaker in the chain must
                // generate against memories distilled from the new text.
                await reextractForMessage(roomId, r.id).catch(e => console.error('[mem-regen]', e.message));
            }
        } catch (e) { console.error('[regen]', e.message); }
        finally { aiTyping(roomId, card.name, true); }
    }
}

// Fetch a message + 404/member gate — heads the write-into-a-message routes.
// cols must include rooms_id_fk — the gate reads it.
const memberMsg = (res, id, u, cols = '*') => {
    const m = db.prepare(`SELECT ${cols} FROM messages WHERE messages_id_pk=?`).get(id);
    if (!m) { send(res, 404, { error: 'no message' }); return null; }
    if (!roomMember(m.rooms_id_fk, u)) { send(res, 403, { error: 'not a room member' }); return null; }
    return m;
};

export default {
    'GET /api/genstats': async (req, res, u) => {
        const roomId = qnum(req,'room',1);
        if (!roomViewer(roomId, u)) return send(res, 403, { error: 'not a room member' });
        send(res, 200, { stats: genStats[roomId] || null });
    },
    'GET /api/promptlog': async (req, res, u) => {
        const q = qparams(req);
        const roomId = Number(q.get('room') || 1);
        if (!roomViewer(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const limit = Math.min(Math.max(Number(q.get('n') || 25), 1), 500);
        const rows = db.prepare('SELECT * FROM prompt_logs WHERE rooms_id_fk=? ORDER BY prompt_logs_id_pk DESC LIMIT ?').all(roomId, limit);
        send(res, 200, { logs: rows.map(r => ({ ...r, request: JSON.parse(r.request) })) });
    },
    'GET /api/stream': (req, res, u) => {
        const roomId = qnum(req,'room',1);
        if (!roomViewer(roomId, u)) return send(res, 403, { error: 'not a room member' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        res.flushHeaders(); // writeHead alone buffers until the first write — flush so EventSource connects now
        if (!streams.has(roomId)) streams.set(roomId, new Set());
        res.mpUserId = u.users_id_pk; // push() filters user-targeted sys lines on this
        streams.get(roomId).add(res);
        // Heartbeat — a real event (a comment would be invisible to the
        // client). The chat page watches for ~75s of silence to catch the
        // zombie-socket case where a suspended app's stream reports OPEN
        // but nothing arrives (Android WebView, sleeping laptops).
        const hb = setInterval(() => { try { res.write('data:{"type":"hb"}\n\n'); } catch { clearInterval(hb); } }, 20000);
        req.on('close', () => { clearInterval(hb); streams.get(roomId)?.delete(res); });
    },
    // Chat-image upload (say attachment) — same shape as card avatars:
    // JSON base64 in, file path out; say references it on the message.
    // Open to every member — the composer reads caps + whether a caption
    // worker is bound (hasWorker) for its attach button.
    'GET /api/imgsettings': (req, res, u) => send(res, 200, { ...imgSettings(), hasWorker: !!visionProfile(u.users_id_pk) }),
    'POST /api/msgimg': async (req, res, u) => {
        const b = await readBody(req);
        const cfg = imgSettings();
        if (!cfg.on) return send(res, 403, { error: 'image uploads are off' });
        // No caption worker bound → every upload would arrive undescribed;
        // refuse before a file lands on the host's disk.
        if (!visionProfile(u.users_id_pk)) return send(res, 403, { error: 'no caption worker — pick one under Tools → Chat images' });
        // Files land in the room's own dir — the uploader must sit in it.
        const roomId = Number(b.room);
        if (!roomId || !roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const ext = ('.' + String(b.ext || '')).toLowerCase().replace(/^\.jpeg$/, '.jpg');
        const buf = Buffer.from(b.img_b64 || '', 'base64');
        if (!IMG_MIME[ext]) return send(res, 400, { error: 'jpeg, png or webp only' });
        const maxB = Math.max(1, Number(cfg.maxMB) || 4) * 1024 * 1024;
        if (!buf.length || buf.length > maxB) return send(res, 400, { error: `image must be ≤${cfg.maxMB}MB` });
        // Magic-byte sniff — the declared ext is just a hint.
        const realExt = buf[0] === 0x89 ? '.png' : buf[0] === 0xFF ? '.jpg' : buf.length >= 12 && buf.readUInt32BE(8) === 0x57454250 ? '.webp' : null;
        if (!realExt) return send(res, 400, { error: 'not a jpeg/png/webp image' });
        if (!cfg.types.includes(realExt)) return send(res, 400, { error: `${realExt.slice(1)} uploads are off` });
        const dir = path.join(MSGIMG_DIR, String(roomId));
        fs.mkdirSync(dir, { recursive: true });
        const file = `${crypto.randomBytes(8).toString('hex')}${realExt}`;
        fs.writeFileSync(path.join(dir, file), buf);
        send(res, 200, { file: `${roomId}/${file}` });
    },
    // Serve a message's image — room members only.
    'GET /api/msgimg': (req, res, u) => {
        const id = Number(qparams(req).get('id'));
        const m = db.prepare('SELECT image, rooms_id_fk FROM messages WHERE messages_id_pk=?').get(id);
        const file = m?.image && msgimgPath(m.image);
        if (!m || !file || !fs.existsSync(file)) return send(res, 404, { error: 'no image' });
        if (!roomViewer(m.rooms_id_fk, u)) return send(res, 403, { error: 'not a room member' });
        res.writeHead(200, { 'Content-Type': IMG_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'private, max-age=86400' });
        fs.createReadStream(file).pipe(res);
    },
    'POST /api/say': async (req, res, u) => {
        const b = await readBody(req);
        const roomId = b.room || 1;
        // The shell may narrate (/sys) into rooms it isn't seated in —
        // the monitor's voice. Every other say path needs a seated card.
        const shellSys = u.shell && /^\/sys(?:\s|$)/.test(String(b.text ?? ''));
        if (!roomMember(roomId, u) && !shellSys) return send(res, 403, { error: 'not a room member' });
        const cardId = b.cardId ?? personaCard(u.users_id_pk)?.cards_id_pk ?? null;
        // Slash commands: resolved server-side and posted as system messages
        // (cards_id_fk NULL) — impartial, deterministic, and readable by
        // memory extraction as authoritative outcomes. The command line
        // itself is never stored.
        const cmd = String(b.text ?? '').match(/^\/(\w+)(?:\s+([\s\S]*))?$/);
        let msg;
        if (cmd) {
            const who = (cardId && db.prepare('SELECT name FROM cards WHERE cards_id_pk=?').get(cardId)?.name) || u.handle;
            let text;
            if (cmd[1] === 'roll') {
                const vs = cmd[2]?.match(/^(.*?)\s+(?:vs|dc)\s+(\d+)\s*$/i);
                const r = rollDice(vs ? vs[1] : cmd[2]);
                if (!r) return send(res, 400, { error: 'usage: /roll NdS±K [vs TARGET]' });
                text = formatRoll(who, r, vs ? Number(vs[2]) : null);
            } else if (cmd[1] === 'ruling') {
                if (!roomOwnerOnly(roomId, u)) return send(res, 403, { error: 'only the room owner can issue rulings' });
                if (!cmd[2]?.trim()) return send(res, 400, { error: 'usage: /ruling <decision>' });
                text = `Ruling: ${cmd[2].trim()}`;
            } else if (cmd[1] === 'sys') {
                // /sys <text> — a narration/system line (sys=1, the generic
                // 'sys' subtype). Room owner or site admin — the system
                // voice can steer the room's AIs, so it isn't communal.
                if (!roomOwnerOnly(roomId, u) && !isAdmin(u)) return send(res, 403, { error: 'only the room owner or an admin can post system lines' });
                if (!cmd[2]?.trim()) return send(res, 400, { error: 'usage: /sys <text>' });
                text = cmd[2].trim();
            } else if (cmd[1] === 'tool') {
                // /tool <name> [<card>] <args> — run a bound function
                // yourself. A leading own-member-card name after the tool
                // runs the call under that card's pinned connection; no
                // card → your active profile. The sys line always names
                // the caller — 'You (as Card) → tool → …'. Args: a JSON
                // object, `name=value` words, or bare words filling
                // params in declared order (extras join the last).
                const tm = String(cmd[2] || '').match(/^(\S+)\s*([\s\S]*)$/) || [];
                const tname = tm[1];
                if (!tname) return send(res, 400, { error: 'usage: /tool <name> [<card>] <args — words, name=value, or {…} JSON>' });
                let rest0 = tm[2] || '', conn, who0 = who;
                const tcard = db.prepare(`SELECT c.* FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
                        WHERE rm.rooms_id_fk=? AND c.owner_users_id_fk=? ORDER BY length(c.name) DESC`)
                    .all(roomId, u.users_id_pk)
                    .find(c => rest0.toLowerCase().startsWith(c.name.toLowerCase() + ' '));
                if (tcard) {
                    rest0 = rest0.slice(tcard.name.length + 1);
                    who0 = tcard.name === who ? who : `${who} (as ${tcard.name})`;
                    conn = profileConn(tcard.api_profiles_id_fk, u.users_id_pk);
                    if (!conn) return send(res, 400, { error: `${tcard.name} has no connection pinned` });
                } else conn = activeProfile(u.users_id_pk);
                const def = tname === 'use_tool' ? null : toolDefsFor(conn).find(d => d.name === tname);
                if (tname !== 'use_tool' && !def) return send(res, 400, { error: `unknown or unbound tool: ${tname} — bind it to ${tcard ? tcard.name + "'s" : 'your active'} connection on the Tools page` });
                const reqd = def?.def.function.parameters?.required || [];
                let rest = rest0.trim(), argsJson;
                if (!rest) {
                    if (reqd.length) return send(res, 400, { error: `usage: /tool ${tname} <${reqd[0]}> or /tool ${tname} {…} — required: ${reqd.join(', ')}` });
                    argsJson = '{}';
                } else if (rest.startsWith('{')) {
                    try { JSON.parse(rest); } catch { return send(res, 400, { error: 'args must be a JSON object' }); }
                    argsJson = rest;
                } else if (tname === 'use_tool') {
                    argsJson = JSON.stringify({ name: rest }); // acts like the model's call
                } else {
                    // `name=value` words go to that param; bare words fill
                    // params in declared order (required first), extras
                    // joining the last — `earl grey` is one query and
                    // `<repo> pulls` reaches action.
                    const props = def.def.function.parameters?.properties || {};
                    const order = [...reqd, ...Object.keys(props).filter(p => !reqd.includes(p))];
                    if (!order.length) return send(res, 400, { error: `${tname} takes named args — /tool ${tname} {"param":"value"}` });
                    const args = {}; let pos = 0;
                    for (const w of rest.split(/\s+/)) {
                        const kv = w.match(/^(\w+)=(\S*)$/);
                        if (kv && props[kv[1]]) { args[kv[1]] = kv[2]; continue; }
                        const p = order[Math.min(pos, order.length - 1)];
                        args[p] = args[p] ? `${args[p]} ${w}` : w;
                        if (pos < order.length - 1) pos++;
                    }
                    argsJson = JSON.stringify(args);
                }
                const out = await runTool(tname, argsJson, conn, roomId, tcard?.cards_id_pk);
                text = `${who0} → ${tname} → ${out}`;
            } else if (cmd[1] === 'continue') {
                // /continue [<card>] — nudge an AI to keep going: retry
                // after a couldn't-reply line or carry a cut-short reply
                // forward. Default target: the card that last tried to
                // speak (a couldn't-reply line counts), else the last AI
                // message's speaker. A marker line posts first so the
                // model reads the nudge in its history, like tool echoes.
                const aisql = `SELECT c.*, c.cards_id_pk AS id, ${ACP_COLS} ${AI_MEMBERS}`;
                let cont;
                if (cmd[2]?.trim()) {
                    cont = db.prepare(`${aisql} AND c.name=?`).get(roomId, cmd[2].trim());
                    if (!cont) return send(res, 400, { error: `no AI member named ${cmd[2].trim()}` });
                } else {
                    const last = db.prepare('SELECT cards_id_fk, text, sys FROM messages WHERE rooms_id_fk=? ORDER BY messages_id_pk DESC LIMIT 1').get(roomId);
                    const failName = last?.sys ? last.text.match(/^(.+?) → couldn't reply/)?.[1] : null;
                    cont = failName && db.prepare(`${aisql} AND c.name=?`).get(roomId, failName);
                    if (!cont && last?.cards_id_fk)
                        cont = db.prepare(`${aisql} AND c.cards_id_pk=?`).get(roomId, last.cards_id_fk);
                    if (!cont) cont = db.prepare(`${aisql} ORDER BY rm.cards_id_fk`).get(roomId);
                    if (!cont) return send(res, 400, { error: 'no AI member to continue' });
                }
                // Only the card's owner may nudge it — in a shared room a
                // continue steers somebody else's character.
                if (cont.owner_users_id_fk !== u.users_id_pk)
                    return send(res, 403, { error: `only ${cont.name}'s owner can nudge them` });
                if (genBusy.has(roomId)) return send(res, 409, { error: 'generation in progress' });
                // Retry after a mid-loop death: tool echoes ('<card> →
                // <tool> → …') newer than the card's last real message mean
                // an operation was in flight when the reply died — the
                // echoes already ride history, so the nudge just names
                // them instead of letting the model apologize and move on.
                const lastReal = db.prepare('SELECT MAX(messages_id_pk) m FROM messages WHERE rooms_id_fk=? AND cards_id_fk=? AND sys=0')
                    .get(roomId, cont.id)?.m || 0;
                const midTool = db.prepare("SELECT text FROM messages WHERE rooms_id_fk=? AND stype='tool' AND messages_id_pk>? ORDER BY messages_id_pk DESC LIMIT 30")
                    .all(roomId, lastReal)
                    .some(m => m.text.startsWith(`${cont.name} → `) && /^.+ → \S+ → /.test(m.text));
                const mark = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys,stype) VALUES (?,NULL,?,1,?)')
                    .run(roomId, `${who} → continue ${cont.name}`, 'tool');
                pushMsg(roomId, mark.lastInsertRowid);
                genBusy.add(roomId);
                aiTyping(roomId, cont.name);
                try {
                    const cg = {};
                    const ctext = await generateReply(roomId, cont, undefined,
                        `(${who} asked you to carry on — continue where you left off, in character.${midTool ? ' Your last attempt was cut off mid function-call — resume it, or answer with what it already gave you.' : ''})`, true, cg);
                    // An agent turn that flushed its whole reply mid-turn
                    // returns '' — its messages are already in the room.
                    if (ctext?.trim()) msg = sayAs(roomId, cont.id, ctext, memCtx(cg));
                    send(res, 200, msg || { ok: true });
                    kickSummarize(roomId);
                } catch (err) {
                    send(res, 500, { error: String(err?.message || err) });
                } finally {
                    aiTyping(roomId, cont.name, true);
                    genBusy.delete(roomId);
                }
                return;
            } else if (cmd[1] === 'allow' || cmd[1] === 'deny') {
                // Answer a room agent's pending ACP permission request —
                // the sys line it posted names what's being approved.
                const label = answerPermission(roomId, cmd[1] === 'allow');
                if (!label) return send(res, 400, { error: 'nothing is waiting for approval' });
                text = `${who} → ${cmd[1]} → ${label}`;
            } else if (cmd[1] === 'stop') {
                // Cancel the room agents' in-flight turns (ACP session/cancel).
                if (!stopAgent(roomId)) return send(res, 400, { error: 'no agent is working in this room' });
                text = `${who} → stop`;
            } else return send(res, 400, { error: `unknown command /${cmd[1]}` });
            const dice = cmd[1] === 'roll' || cmd[1] === 'ruling';
            const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys,stype) VALUES (?,NULL,?,?,?)')
                .run(roomId, text, dice ? 2 : 1, dice ? 'dice' : cmd[1] === 'sys' ? 'sys' : 'tool');
            msg = msgById(r.lastInsertRowid);
            b.text = msg.text; // named-trigger matching should see the result
        } else {
            // Image attachment: '<roomId>/<file>' as the upload route
            // returned it, confined to this room's msgimg dir — never
            // trust a caller-supplied path. Attachments also honor the
            // server-wide uploads switch and a bound caption worker.
            const rel = String(b.image || ''), imgPath = msgimgPath(rel);
            const img = imgSettings().on && visionProfile(u.users_id_pk)
                && imgPath && rel.startsWith(`${roomId}/`) && fs.existsSync(imgPath) ? rel : null;
            const r = db.prepare(`INSERT INTO messages (rooms_id_fk,cards_id_fk,text,image)
                VALUES (?,?,?,?)`).run(roomId, cardId, b.text, img);
            msg = msgById(r.lastInsertRowid);
            // Retention bites on attach (rooms.img_keep), then caption it
            // — posts its own grey sys line when the worker answers;
            // fire-and-forget so say doesn't block on the call.
            if (img) { purgeMsgImgs(roomId); describeImage(msg, roomId).catch(() => {}); }
        }
        push(roomId, { type: 'message', message: msg });
        send(res, 200, msg);
        // AI trigger policy for this room — mid-generation says don't get
        // dropped: fireRoomTrigger folds them into the pending retrigger.
        const roomRow = db.prepare('SELECT ai_trigger FROM rooms WHERE rooms_id_pk=?').get(msg.rooms_id_fk);
        if (roomRow?.ai_trigger && roomRow.ai_trigger !== 'manual') fireRoomTrigger(msg.rooms_id_fk, b.text);
        else kickSummarize(msg.rooms_id_fk);
    },
    'POST /api/typing': async (req, res, u) => {
        // Typing presence ping — clients throttle their sends; the event is
        // fanned out with the sender's user id so each client can hide its own.
        const b = await readBody(req);
        const roomId = b.room || 1;
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const name = (b.cardId && db.prepare('SELECT name FROM cards WHERE cards_id_pk=?').get(b.cardId)?.name)
            || personaCard(u.users_id_pk, 'name')?.name
            || u.handle;
        push(roomId, { type: 'typing', name, human: 1, user: u.users_id_pk });
        send(res, 200, { ok: true });
    },
    'POST /api/messages/delete': async (req, res, u) => {
        const b = await readBody(req);
        const m = memberMsg(res, bodyId(b), u, 'rooms_id_fk, image');
        if (!m) return;
        const id = bodyId(b);
        const rows = b.after
            ? db.prepare('SELECT messages_id_pk, image FROM messages WHERE rooms_id_fk=? AND messages_id_pk>=?').all(m.rooms_id_fk, id)
            : [{ messages_id_pk: id, image: m.image }];
        const ids = rows.map(r => r.messages_id_pk), q = ids.map(() => '?').join(',');
        db.prepare(`DELETE FROM messages WHERE messages_id_pk IN (${q})`).run(...ids);
        for (const r of rows) { const p = r.image && msgimgPath(r.image); if (p) try { fs.unlinkSync(p); } catch { /* already gone */ } }
        push(m.rooms_id_fk, b.after ? { type: 'delete', after: id } : { type: 'delete', id });
        send(res, 200, { ok: true });
    },
    'POST /api/messages/update': async (req, res, u) => {
        const b = await readBody(req);
        const m = memberMsg(res, b.id, u);
        if (!m) return;
        if (m.sys || !m.cards_id_fk) return send(res, 400, { error: 'system lines cannot be edited' });
        const text = String(b.text ?? '').trim();
        if (!text) return send(res, 400, { error: 'empty message' });
        // Keep the active swipe's stored text in sync — editing must not fork it.
        db.prepare(`UPDATE message_swipes SET text=? WHERE messages_id_fk=? AND swipe_idx=
            (SELECT MIN(?, (SELECT MAX(swipe_idx) FROM message_swipes WHERE messages_id_fk=?)))`)
            .run(text, m.messages_id_pk, m.swipe_idx || 0, m.messages_id_pk);
        db.prepare('UPDATE messages SET text=? WHERE messages_id_pk=?')
            .run(text, m.messages_id_pk);
        const msg = msgById(m.messages_id_pk);
        push(m.rooms_id_fk, { type: 'update', message: msg });
        // Canon rewrite: an edited line can sit inside an extraction run's
        // window — retract what the old text produced and re-read it.
        if (text !== m.text) reextractForMessage(m.rooms_id_fk, m.messages_id_pk).catch(e => console.error('[mem-regen]', e.message));
        // Save-and-regen: refresh the AI replies that followed, in their
        // original speaking order — regenChain answers via SSE.
        const regenSkipped = b.regen && genBusy.has(m.rooms_id_fk);
        send(res, 200, b.regen ? { ...msg, regenSkipped } : msg);
        if (b.regen && !regenSkipped) {
            genBusy.add(m.rooms_id_fk);
            (async () => {
                try { await regenChain(m.rooms_id_fk, m.messages_id_pk); }
                finally { genBusy.delete(m.rooms_id_fk); }
            })();
        }
    },
    // ST-style swipes: flip between alternative replies on an AI message.
    // Stepping past the end generates a fresh variant against history as it
    // stood just before this message — the reply being replaced (and
    // everything after it) stays out of the prompt.
    'POST /api/messages/swipe': async (req, res, u) => {
        const b = await readBody(req);
        const m = memberMsg(res, b.id, u);
        if (!m) return;
        const card = m.cards_id_fk && db.prepare(`SELECT c.*, c.cards_id_pk AS id, ${ACP_COLS} FROM cards c
            JOIN room_members rm ON rm.cards_id_fk=c.cards_id_pk AND rm.rooms_id_fk=?
            ${ACP_JOIN}
            WHERE c.cards_id_pk=? AND IFNULL(c.is_persona,0)=0`).get(m.rooms_id_fk, m.cards_id_fk);
        if (!card) return send(res, 400, { error: 'only AI member messages can be swiped' });
        const n = Math.max(db.prepare('SELECT COUNT(*) c FROM message_swipes WHERE messages_id_fk=?').get(m.messages_id_pk).c, 1);
        const ni = Math.min(m.swipe_idx || 0, n - 1) + (Number(b.dir) < 0 ? -1 : 1);
        if (ni < 0) return send(res, 400, { error: 'already at the first swipe' });
        const apply = (text, gen) => {
            const idx = text !== undefined ? pushVariant(m.rooms_id_fk, m.messages_id_pk, card.name, text, gen) : ni;
            const t = db.prepare('SELECT text FROM message_swipes WHERE messages_id_fk=? AND swipe_idx=?').get(m.messages_id_pk, idx)?.text ?? m.text;
            db.prepare('UPDATE messages SET swipe_idx=?, text=? WHERE messages_id_pk=?')
                .run(idx, t, m.messages_id_pk);
            const msg = msgById(m.messages_id_pk);
            push(m.rooms_id_fk, { type: 'update', message: msg });
            // Canon rewrite: the reply being replaced may already be
            // extracted — retract the run that read it and re-read the
            // window (a flip back to extracted text restores it instead).
            if (t !== m.text)
                reextractForMessage(m.rooms_id_fk, m.messages_id_pk).catch(e => console.error('[mem-regen]', e.message));
            send(res, 200, msg);
        };
        if (ni < n) return apply();
        if (genBusy.has(m.rooms_id_fk)) return send(res, 409, { error: 'generation in progress' });
        genBusy.add(m.rooms_id_fk);
        aiTyping(m.rooms_id_fk, card.name);
        let chain = false;
        try {
            const gen = { sysIds: [] };
            const text = await generateReply(m.rooms_id_fk, card, m.messages_id_pk, undefined, true, gen);
            if (!text?.trim()) return send(res, 502, { error: 'empty AI response' });
            apply(text, gen);
            chain = !!b.chain;
        } catch (err) {
            send(res, 500, { error: String(err?.message || err) });
        } finally {
            aiTyping(m.rooms_id_fk, card.name, true);
            genBusy.delete(m.rooms_id_fk);
        }
        // chain:true — the swipe prompt's "regen everything after" — refreshes
        // the contiguous AI run like the edit's save&regen. Detached, answers
        // over SSE, and owns genBusy until done.
        if (chain) {
            genBusy.add(m.rooms_id_fk);
            (async () => {
                try { await regenChain(m.rooms_id_fk, m.messages_id_pk); }
                catch (e) { console.error('[regen]', e.message); }
                finally { genBusy.delete(m.rooms_id_fk); }
            })();
        }
    },
    'POST /api/generate': async (req, res, u) => {
        const b = await readBody(req);
        const roomId = b.room || 1;
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const npc = db.prepare(`SELECT c.*, c.cards_id_pk AS id, ${ACP_COLS} FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
            ${ACP_JOIN}
            WHERE rm.rooms_id_fk=? AND IFNULL(c.is_persona,0)=0 ${b.card ? 'AND c.cards_id_pk=?' : ''} ORDER BY rm.cards_id_fk`).all(roomId, ...(b.card ? [b.card] : []))[0];
        if (!npc) return send(res, 404, { error: 'no AI member' });
        aiTyping(roomId, npc.name);
        try {
            const rg = {};
            const text = await generateReply(roomId, npc, undefined, undefined, true, rg);
            const msg = text?.trim() ? sayAs(roomId, npc.id, text, memCtx(rg)) : null;
            send(res, 200, { ...(msg || { ok: true }), mem_ctx: memCtxJson(rg) });
            kickSummarize(roomId);
        } catch (err) {
            send(res, 500, { error: String(err?.message || err) });
        } finally {
            aiTyping(roomId, npc.name, true);
        }
    },
};
