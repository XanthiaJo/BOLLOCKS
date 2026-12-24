// Live chat routes: SSE stream, say, generate, delete, genstats.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, MSG_SQL } from '../db.js';
import { send, readBody } from '../lib/util.js';
import { roomMember, roomOwnerOnly, isAdmin } from '../lib/access.js';
import { streams, push } from '../lib/sse.js';
import { rollDice, formatRoll } from '../lib/dice.js';
import { generateReply, genStats } from '../generate.js';
import { maybeSummarize } from '../memwriter.js';
import { MSGIMG_DIR } from '../lib/files.js';
import { IMG_MIME, describeImage, imgSettings, visionProfile } from '../lib/vision.js';

// Rooms with a reply chain currently generating — a say arriving mid-chain
// doesn't start a second one; it's already in history, so the running
// chain's next pick sees it like any other context.
export const genBusy = new Set(); // rooms mid-generation — say() chains and the chatsweep both respect it

export default {
    'GET /api/genstats': async (req, res, u) => {
        const roomId = Number(new URL(req.url, 'http://x').searchParams.get('room') || 1);
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        send(res, 200, { stats: genStats[roomId] || null });
    },
    'GET /api/promptlog': async (req, res, u) => {
        const q = new URL(req.url, 'http://x').searchParams;
        const roomId = Number(q.get('room') || 1);
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const limit = Math.min(Math.max(Number(q.get('n') || 25), 1), 500);
        const rows = db.prepare('SELECT * FROM prompt_logs WHERE rooms_id_fk=? ORDER BY prompt_logs_id_pk DESC LIMIT ?').all(roomId, limit);
        send(res, 200, { logs: rows.map(r => ({ ...r, request: JSON.parse(r.request) })) });
    },
    'GET /api/stream': (req, res, u) => {
        const roomId = Number(new URL(req.url, 'http://x').searchParams.get('room') || 1);
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        res.flushHeaders(); // writeHead alone buffers until the first write — flush so EventSource connects now
        if (!streams.has(roomId)) streams.set(roomId, new Set());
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
    // Image-upload policy — meta-backed, tuned on /imagesettings.html.
    // GET is open to every member (the composer reads caps for its picker);
    // POST is admin-only since the caps police the host's disk.
    'GET /api/imgsettings': (req, res, u) => send(res, 200, { ...imgSettings(), hasWorker: !!visionProfile(u.users_id_pk) }),
    'POST /api/imgsettings': async (req, res, u) => {
        if (!isAdmin(u)) return send(res, 403, { error: 'admin only' });
        const b = await readBody(req);
        const cfg = imgSettings();
        if (b.on !== undefined) cfg.on = b.on ? 1 : 0;
        if (b.maxMB !== undefined) cfg.maxMB = Math.min(64, Math.max(1, Number(b.maxMB) || 4));
        if (Array.isArray(b.types)) {
            const t = b.types.filter(x => ['.png', '.jpg', '.webp'].includes(x));
            if (!t.length) return send(res, 400, { error: 'keep at least one image type' });
            cfg.types = t;
        }
        if (b.autoDescribe !== undefined) cfg.autoDescribe = b.autoDescribe ? 1 : 0;
        if (b.directAttachN !== undefined) cfg.directAttachN = Math.min(30, Math.max(0, Number(b.directAttachN) || 0));
        if (b.descPrompt !== undefined) cfg.descPrompt = String(b.descPrompt).slice(0, 2000);
        db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
        db.prepare('INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)').run('img_settings', JSON.stringify(cfg));
        send(res, 200, cfg);
    },
    'POST /api/msgimg': async (req, res, u) => {
        const b = await readBody(req);
        const cfg = imgSettings();
        if (!cfg.on) return send(res, 403, { error: 'image uploads are off' });
        // No caption worker bound → every upload would arrive undescribed;
        // refuse before a file lands on the host's disk.
        if (!visionProfile(u.users_id_pk)) return send(res, 403, { error: 'no caption worker — pick one under Tools → Chat images' });
        const ext = ('.' + String(b.ext || '')).toLowerCase().replace(/^\.jpeg$/, '.jpg');
        const buf = Buffer.from(b.img_b64 || '', 'base64');
        if (!IMG_MIME[ext]) return send(res, 400, { error: 'jpeg, png or webp only' });
        const maxB = Math.max(1, Number(cfg.maxMB) || 4) * 1024 * 1024;
        if (!buf.length || buf.length > maxB) return send(res, 400, { error: `image must be ≤${cfg.maxMB}MB` });
        // Magic-byte sniff — the declared ext is just a hint.
        const realExt = buf[0] === 0x89 ? '.png' : buf[0] === 0xFF ? '.jpg' : buf.length >= 12 && buf.readUInt32BE(8) === 0x57454250 ? '.webp' : null;
        if (!realExt) return send(res, 400, { error: 'not a jpeg/png/webp image' });
        if (!cfg.types.includes(realExt)) return send(res, 400, { error: `${realExt.slice(1)} uploads are off` });
        const file = `${crypto.randomBytes(8).toString('hex')}${realExt}`;
        fs.writeFileSync(path.join(MSGIMG_DIR, file), buf);
        send(res, 200, { file });
    },
    // Serve a message's image — room members only.
    'GET /api/msgimg': (req, res, u) => {
        const id = Number(new URL(req.url, 'http://x').searchParams.get('id'));
        const m = db.prepare('SELECT image, rooms_id_fk FROM messages WHERE messages_id_pk=?').get(id);
        const file = m?.image && path.join(MSGIMG_DIR, path.basename(m.image));
        if (!m || !m.image || !fs.existsSync(file)) return send(res, 404, { error: 'no image' });
        if (!roomMember(m.rooms_id_fk, u)) return send(res, 403, { error: 'not a room member' });
        res.writeHead(200, { 'Content-Type': IMG_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'private, max-age=86400' });
        fs.createReadStream(file).pipe(res);
    },
    'POST /api/say': async (req, res, u) => {
        const b = await readBody(req);
        const roomId = b.room || 1;
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const cardId = b.cardId ?? db.prepare('SELECT cards_id_pk FROM cards WHERE owner_users_id_fk=? AND is_persona=1').get(u.users_id_pk)?.cards_id_pk ?? null;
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
            } else return send(res, 400, { error: `unknown command /${cmd[1]}` });
            const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,2)').run(roomId, text);
            msg = db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid);
            b.text = msg.text; // named-trigger matching should see the result
        } else {
            // Image attachment: path must be a basename from /api/msgimg
            // uploads — never trust a caller-supplied path. Attachments
            // also honor the server-wide uploads switch (can't attach a
            // previously uploaded file while uploads are off — and the
            // uploader must still have a caption worker bound.
            const img = imgSettings().on && visionProfile(u.users_id_pk) && b.image && /^[\w-]+\.(png|jpe?g|webp)$/i.test(String(b.image))
                && fs.existsSync(path.join(MSGIMG_DIR, path.basename(b.image))) ? path.basename(b.image) : null;
            const r = db.prepare(`INSERT INTO messages (rooms_id_fk,cards_id_fk,text,image)
                VALUES (?,?,?,?)`).run(roomId, cardId, b.text, img);
            msg = db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid);
            // Caption it now — posts its own grey sys line when the worker
            // answers; fire-and-forget so say doesn't block on the call.
            if (img) describeImage(msg, roomId).catch(() => {});
        }
        push(roomId, { type: 'message', message: msg });
        send(res, 200, msg);
        // AI trigger policy for this room. Picks reply one at a time in a
        // rolled (shuffled) order: each reply is inserted before the next AI
        // prompts, so later speakers see it in history and the group reads
        // as a conversation, not parallel monologues. Extraction waits for
        // the chain to finish so it sees all the replies.
        const roomRow = db.prepare('SELECT ai_trigger FROM rooms WHERE rooms_id_pk=?').get(msg.rooms_id_fk);
        if (roomRow?.ai_trigger && roomRow.ai_trigger !== 'manual' && !genBusy.has(msg.rooms_id_fk)) {
            const ais = db.prepare(`SELECT c.*, c.cards_id_pk AS id, rm.talkativeness FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
                WHERE rm.rooms_id_fk=? AND IFNULL(c.is_persona,0)=0 ORDER BY rm.cards_id_fk`).all(msg.rooms_id_fk);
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
                        .some(n => new RegExp('\\b' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(b.text || ''));
                });
            else if (roomRow.ai_trigger === 'roundrobin') picks = ais.length ? [ais[Math.floor(Math.random() * ais.length)]] : [];
            for (let i = picks.length - 1; i > 0; i--) { // roll for who speaks first
                const j = Math.floor(Math.random() * (i + 1));
                [picks[i], picks[j]] = [picks[j], picks[i]];
            }
            genBusy.add(msg.rooms_id_fk);
            (async () => {
                try {
                    for (const card of picks) {
                        push(msg.rooms_id_fk, { type: 'typing', name: card.name, ai: 1 });
                        try {
                            const text = await generateReply(msg.rooms_id_fk, card);
                            if (!text?.trim()) continue;
                            const r2 = db.prepare(`INSERT INTO messages (rooms_id_fk,cards_id_fk,text) VALUES (?,?,?)`)
                                .run(msg.rooms_id_fk, card.id, text);
                            const m2 = db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r2.lastInsertRowid);
                            push(msg.rooms_id_fk, { type: 'message', message: m2 });
                        } catch (e) { console.error('[gen]', e.message); }
                        finally { push(msg.rooms_id_fk, { type: 'typing', name: card.name, off: 1 }); }
                    }
                } finally {
                    genBusy.delete(msg.rooms_id_fk);
                    maybeSummarize(msg.rooms_id_fk).catch(e => console.error('[mem]', e.message));
                }
            })();
        } else {
            maybeSummarize(msg.rooms_id_fk).catch(e => console.error('[mem]', e.message));
        }
    },
    'POST /api/typing': async (req, res, u) => {
        // Typing presence ping — clients throttle their sends; the event is
        // fanned out with the sender's user id so each client can hide its own.
        const b = await readBody(req);
        const roomId = b.room || 1;
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const name = (b.cardId && db.prepare('SELECT name FROM cards WHERE cards_id_pk=?').get(b.cardId)?.name)
            || db.prepare('SELECT name FROM cards WHERE owner_users_id_fk=? AND is_persona=1').get(u.users_id_pk)?.name
            || u.handle;
        push(roomId, { type: 'typing', name, human: 1, user: u.users_id_pk });
        send(res, 200, { ok: true });
    },
    'POST /api/messages/delete': async (req, res, u) => {
        const b = await readBody(req);
        const m = db.prepare('SELECT rooms_id_fk, image FROM messages WHERE messages_id_pk=?').get(b.id || b.world_books_id_pk);
        if (!m) return send(res, 404, { error: 'no message' });
        if (!roomMember(m.rooms_id_fk, u)) return send(res, 403, { error: 'not a room member' });
        const id = b.id || b.world_books_id_pk;
        const rows = b.after
            ? db.prepare('SELECT messages_id_pk, image FROM messages WHERE rooms_id_fk=? AND messages_id_pk>=?').all(m.rooms_id_fk, id)
            : [{ messages_id_pk: id, image: m.image }];
        const ids = rows.map(r => r.messages_id_pk), q = ids.map(() => '?').join(',');
        db.prepare(`UPDATE messages SET supersedes_messages_id_fk=NULL WHERE supersedes_messages_id_fk IN (${q})`).run(...ids);
        db.prepare(`DELETE FROM messages WHERE messages_id_pk IN (${q})`).run(...ids);
        for (const r of rows) if (r.image) try { fs.unlinkSync(path.join(MSGIMG_DIR, path.basename(r.image))); } catch { /* already gone */ }
        push(m.rooms_id_fk, b.after ? { type: 'delete', after: id } : { type: 'delete', id });
        send(res, 200, { ok: true });
    },
    'POST /api/messages/update': async (req, res, u) => {
        const b = await readBody(req);
        const m = db.prepare('SELECT * FROM messages WHERE messages_id_pk=?').get(b.id);
        if (!m) return send(res, 404, { error: 'no message' });
        if (!roomMember(m.rooms_id_fk, u)) return send(res, 403, { error: 'not a room member' });
        if (m.sys || !m.cards_id_fk) return send(res, 400, { error: 'system lines cannot be edited' });
        const text = String(b.text ?? '').trim();
        if (!text) return send(res, 400, { error: 'empty message' });
        // Keep the active swipe's stored text in sync — editing must not fork it.
        const swipes = m.swipes ? JSON.parse(m.swipes) : null;
        if (swipes?.length) swipes[Math.min(m.swipe_idx || 0, swipes.length - 1)] = text;
        db.prepare('UPDATE messages SET text=?, swipes=? WHERE messages_id_pk=?')
            .run(text, swipes ? JSON.stringify(swipes) : m.swipes, m.messages_id_pk);
        const msg = db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(m.messages_id_pk);
        push(m.rooms_id_fk, { type: 'update', message: msg });
        send(res, 200, msg);
    },
    // ST-style swipes: flip between alternative replies on an AI message.
    // Stepping past the end generates a fresh variant against history as it
    // stood just before this message — the reply being replaced (and
    // everything after it) stays out of the prompt.
    'POST /api/messages/swipe': async (req, res, u) => {
        const b = await readBody(req);
        const m = db.prepare('SELECT * FROM messages WHERE messages_id_pk=?').get(b.id);
        if (!m) return send(res, 404, { error: 'no message' });
        if (!roomMember(m.rooms_id_fk, u)) return send(res, 403, { error: 'not a room member' });
        const card = m.cards_id_fk && db.prepare(`SELECT c.*, c.cards_id_pk AS id FROM cards c
            JOIN room_members rm ON rm.cards_id_fk=c.cards_id_pk AND rm.rooms_id_fk=?
            WHERE c.cards_id_pk=? AND IFNULL(c.is_persona,0)=0`).get(m.rooms_id_fk, m.cards_id_fk);
        if (!card) return send(res, 400, { error: 'only AI member messages can be swiped' });
        const swipes = m.swipes ? JSON.parse(m.swipes) : [m.text];
        const ni = Math.min(m.swipe_idx || 0, swipes.length - 1) + (Number(b.dir) < 0 ? -1 : 1);
        if (ni < 0) return send(res, 400, { error: 'already at the first swipe' });
        const apply = text => {
            if (text !== undefined) swipes.push(text);
            db.prepare('UPDATE messages SET swipes=?, swipe_idx=?, text=? WHERE messages_id_pk=?')
                .run(JSON.stringify(swipes), ni, swipes[ni], m.messages_id_pk);
            const msg = db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(m.messages_id_pk);
            push(m.rooms_id_fk, { type: 'update', message: msg });
            send(res, 200, msg);
        };
        if (ni < swipes.length) return apply();
        if (genBusy.has(m.rooms_id_fk)) return send(res, 409, { error: 'generation in progress' });
        genBusy.add(m.rooms_id_fk);
        push(m.rooms_id_fk, { type: 'typing', name: card.name, ai: 1 });
        try {
            const text = await generateReply(m.rooms_id_fk, card, m.messages_id_pk);
            if (!text?.trim()) return send(res, 502, { error: 'empty AI response' });
            apply(text);
        } catch (err) {
            send(res, 500, { error: String(err?.message || err) });
        } finally {
            push(m.rooms_id_fk, { type: 'typing', name: card.name, off: 1 });
            genBusy.delete(m.rooms_id_fk);
        }
    },
    'POST /api/generate': async (req, res, u) => {
        const b = await readBody(req);
        const roomId = b.room || 1;
        if (!roomMember(roomId, u)) return send(res, 403, { error: 'not a room member' });
        const npc = db.prepare(`SELECT c.*, c.cards_id_pk AS id FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
            WHERE rm.rooms_id_fk=? AND IFNULL(c.is_persona,0)=0 ${b.card ? 'AND c.cards_id_pk=?' : ''} ORDER BY rm.cards_id_fk`).all(roomId, ...(b.card ? [b.card] : []))[0];
        if (!npc) return send(res, 404, { error: 'no AI member' });
        push(roomId, { type: 'typing', name: npc.name, ai: 1 });
        try {
            const text = await generateReply(roomId, npc);
            const r = db.prepare(`INSERT INTO messages (rooms_id_fk,cards_id_fk,text) VALUES (?,?,?)`)
                .run(roomId, npc.id, text);
            const msg = db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid);
            push(roomId, { type: 'message', message: msg });
            send(res, 200, msg);
            maybeSummarize(roomId).catch(e => console.error('[mem]', e.message));
        } catch (err) {
            send(res, 500, { error: String(err?.message || err) });
        } finally {
            push(roomId, { type: 'typing', name: npc.name, off: 1 });
        }
    },
};
