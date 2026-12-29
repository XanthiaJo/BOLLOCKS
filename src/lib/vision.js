// Vision bridge: chat images live as files in data/msgimg; a one-off
// caption from the UPLOADER'S vision profile is cached on the message
// (image_desc), so a character whose model can't see still gets the
// picture as text — and each image costs one describe call, not one per
// reply.
import fs from 'node:fs';
import path from 'node:path';
import { db, MSG_SQL, userSettings, setUserSetting } from '../db.js';
import { msgimgPath } from './files.js';
import { llmCall } from './llm.js';
import { push } from './sse.js';

export const IMG_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
export const IMG_MAX_BYTES = 4 * 1024 * 1024;

export const DESCRIBE = 'Describe this image for a roleplay scene — its intent first: what the sender means to show. When the sender\'s message names a focus — a feature, detail, or part of the image — that named thing IS the subject: describe it specifically, even if it fills only a small part of the frame or is one element in a screenshot. Otherwise lead with the main subject — the person, creature or thing the picture is about — what it looks like and what it is doing. Give the setting, mood and background a brief clause at most, only where it matters to the subject. When the image is of an activity or project — a jigsaw puzzle, a half-built model — describe what is visibly done and what is missing; that progress is the point of the picture. Transcribe any legible text in the image verbatim. Describe only what is visible — never infer when it was taken or whether the work is ongoing or finished. Two to four sentences of neutral prose, no preamble.';

// Server-wide image policy — plain constants now (the Images settings
// page is gone; caps aren't host-tunable until there's a reason).
const IMG_SETTINGS = { on: 1, maxMB: 4, types: ['.png', '.jpg', '.webp'] };
export const imgSettings = () => ({ ...IMG_SETTINGS });

// Read a stored msgimg file as a data URL for an image_url content part.
export const imageDataUrl = file => {
    const ext = path.extname(file || '').toLowerCase();
    const abs = msgimgPath(file);
    if (!IMG_MIME[ext] || !abs || !fs.existsSync(abs)) return null;
    return `data:${IMG_MIME[ext]};base64,${fs.readFileSync(abs).toString('base64')}`;
};

// Per-room image retention (rooms.img_keep, 0 = keep everything). Runs
// when an image attaches or the cap drops: the oldest image'd rows past
// the keep-count lose their file and the image column clears — the row
// degrades to plain text (the 'image →' caption line already said what
// it was).
export function purgeMsgImgs(roomId) {
    const keep = db.prepare('SELECT img_keep FROM rooms WHERE rooms_id_pk=?').get(roomId)?.img_keep || 0;
    if (keep < 1) return;
    const rows = db.prepare('SELECT messages_id_pk AS id, image FROM messages WHERE rooms_id_fk=? AND image IS NOT NULL ORDER BY messages_id_pk DESC').all(roomId);
    for (const r of rows.slice(keep)) {
        const p = msgimgPath(r.image);
        if (p) try { fs.unlinkSync(p); } catch { /* already gone */ }
        db.prepare('UPDATE messages SET image=NULL WHERE messages_id_pk=?').run(r.id);
        push(roomId, { type: 'update', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.id) });
    }
}

// Per-user vision binding in users.settings, edited on the Tools page:
//   img_worker — the profile id that pays for describe calls
//   img_prompt — override for the describe-call prompt (blank = DESCRIBE;
//     img_prompt_append rides it after the default instead of replacing)
// (replaces api_profiles.is_vision, migrated at boot).
export function imgPrefs(uid) {
    const s = userSettings(uid);
    return { worker: s.img_worker || null, prompt: s.img_prompt || '', append: !!s.img_prompt_append };
}
export function setImgPrefs(uid, worker, prompt, append) {
    setUserSetting(uid, 'img_worker', worker || null);
    setUserSetting(uid, 'img_prompt', String(prompt || '').slice(0, 2000));
    setUserSetting(uid, 'img_prompt_append', append ? 1 : 0);
}

// The uploader's bound vision connection (Tools → Chat images).
export const visionProfile = userId => {
    const id = imgPrefs(userId).worker;
    const p = id && db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(id, userId);
    return p?.api_url ? { ...p, apiUrl: p.api_url } : null;
};


// Ensure a caption exists for a message carrying an image. Returns the
// caption or null when there's no usable vision profile — callers then
// degrade to a bare [image] marker. Cached, so only the first generation
// pass over the message spends the call. A returned caption is also
// echoed into the room as a grey sys=1 line — the image's "tool result"
// everyone can see (extraction already gets it via image_desc).
// One describe per image — concurrent callers join the same call rather
// than degrading to a bare [image] marker. The stored promise never
// rejects: joiners get the caption or null on failure.
const inflight = new Map(); // mid → {roomId, promise}
// A failed describe leaves image_desc null → every later reply retries it.
// Post the reason once per message per process, so the room learns *why*
// there's no caption instead of staring at a bare [image] — the 'image →'
// prefix lands it under the same stype/toggle as a real caption.
const failNoted = new Set();
const failNote = (roomId, mid, why) => {
    if (failNoted.has(mid)) return;
    failNoted.add(mid);
    const ins = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
        .run(roomId, `image → describe failed: ${why}`);
    push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(ins.lastInsertRowid) });
};
// A reply pass must not outrun a describe already in flight for its
// room — the caption posts as a sys line the history fetch has to see.
export const pendingDescribes = roomId =>
    Promise.all([...inflight.values()].filter(d => d.roomId === roomId).map(d => d.promise));

export function describeImage(msg, roomId) {
    if (!msg.image) return Promise.resolve(null);
    if (msg.image_desc) return Promise.resolve(msg.image_desc);
    const mid = msg.messages_id_pk || msg.id;
    const pending = inflight.get(mid);
    if (pending) return pending.promise;
    const owner = db.prepare('SELECT owner_users_id_fk AS o FROM cards WHERE cards_id_pk=?').get(msg.cards_id_fk)?.o;
    const prefs = owner ? imgPrefs(owner) : null;
    const conn = owner && visionProfile(owner);
    const dataUrl = imageDataUrl(msg.image);
    if (!conn) { failNote(roomId, mid, 'no caption worker bound (Tools → Chat images)'); return Promise.resolve(null); }
    if (!dataUrl) { failNote(roomId, mid, 'stored image unreadable'); return Promise.resolve(null); }
    const work = (async () => {
        try {
            const ctx = msg.text?.trim()
                ? `\n\nThe sender posted it with the message: "${msg.text.trim().slice(0, 300)}"`
                : '';
            const r = await llmCall(conn, {
                model: conn.model || 'local',
                messages: [{ role: 'user', content: [
                    { type: 'text', text: (!prefs?.prompt ? DESCRIBE
                        : prefs.append ? `${DESCRIBE}\n\n${prefs.prompt}` : prefs.prompt) + ctx },
                    { type: 'image_url', image_url: { url: dataUrl } },
                ] }],
                temperature: 0.2, max_tokens: 300,
            }, { roomId, kind: 'vision' });
            const desc = r.text?.trim();
            if (!desc) failNote(roomId, mid, 'the describe call returned nothing');
            if (desc) {
                db.prepare('UPDATE messages SET image_desc=? WHERE messages_id_pk=?').run(desc, mid);
                const ins = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
                    .run(roomId, `image → ${desc}`);
                push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(ins.lastInsertRowid) });
            }
            return desc || null;
        } finally { inflight.delete(mid); }
    })();
    const promise = work.catch(e => { failNote(roomId, mid, e.message || 'describe call failed'); return null; });
    inflight.set(mid, { roomId, promise });
    return promise;
}
