// Vision bridge: chat images live as files in data/msgimg; a one-off
// caption from the UPLOADER'S vision profile is cached on the message
// (image_desc), so a character whose model can't see still gets the
// picture as text — and each image costs one describe call, not one per
// reply.
import fs from 'node:fs';
import path from 'node:path';
import { db, MSG_SQL, userSettings, setUserSetting } from '../db.js';
import { MSGIMG_DIR } from './files.js';
import { llmCall } from './llm.js';
import { push } from './sse.js';

export const IMG_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
export const IMG_MAX_BYTES = 4 * 1024 * 1024;

const DESCRIBE = 'Describe this image for a roleplay scene — who or what is in it, the setting, mood, notable details. Two to four sentences of neutral prose, no preamble.';

// Server-wide image policy — one JSON blob in meta (`img_settings`),
// host-tuned on /imagesettings.html. Defaults match the original caps.
const IMG_DEFAULTS = { on: 1, maxMB: 4, types: ['.png', '.jpg', '.webp'], autoDescribe: 1, directAttachN: 3, descPrompt: DESCRIBE };
export function imgSettings() {
    try {
        return { ...IMG_DEFAULTS, ...(JSON.parse(db.prepare('SELECT value FROM meta WHERE key=?').get('img_settings')?.value || '{}')) };
    } catch { return { ...IMG_DEFAULTS }; }
}

// Read a stored msgimg file as a data URL for an image_url content part.
export const imageDataUrl = file => {
    const ext = path.extname(file || '').toLowerCase();
    const abs = file && path.join(MSGIMG_DIR, path.basename(file));
    if (!IMG_MIME[ext] || !abs || !fs.existsSync(abs)) return null;
    return `data:${IMG_MIME[ext]};base64,${fs.readFileSync(abs).toString('base64')}`;
};

// Per-user vision bindings in users.settings, edited on the Tools page:
//   img_worker  — the profile id that pays for describe calls
//   img_capable — [profile ids] whose models see images directly
// (replaces api_profiles.is_vision, migrated at boot).
export function imgPrefs(uid) {
    const s = userSettings(uid);
    return { worker: s.img_worker || null, capable: Array.isArray(s.img_capable) ? s.img_capable : [] };
}
export function setImgPrefs(uid, worker, capable) {
    setUserSetting(uid, 'img_worker', worker || null);
    setUserSetting(uid, 'img_capable', Array.isArray(capable) ? capable : []);
}

// The uploader's bound vision connection (Tools → Chat images).
export const visionProfile = userId => {
    const id = imgPrefs(userId).worker;
    const p = id && db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?').get(id, userId);
    return p?.api_url ? { ...p, apiUrl: p.api_url } : null;
};

// A connection is image-capable when its owner lists it in img_capable.
export const imgCapable = conn =>
    !!(conn?.users_id_fk && conn?.api_profiles_id_pk && imgPrefs(conn.users_id_fk).capable.includes(conn.api_profiles_id_pk));

// Ensure a caption exists for a message carrying an image. Returns the
// caption or null when there's no usable vision profile — callers then
// degrade to a bare [image] marker. Cached, so only the first generation
// pass over the message spends the call. A returned caption is also
// echoed into the room as a grey sys=1 line — the image's "tool result"
// everyone can see (extraction already gets it via image_desc).
const inflight = new Set();
export async function describeImage(msg, roomId) {
    if (!msg.image) return null;
    if (msg.image_desc) return msg.image_desc;
    const mid = msg.messages_id_pk || msg.id;
    if (inflight.has(mid)) return null;
    const cfg = imgSettings();
    if (!cfg.autoDescribe) return null;
    const owner = db.prepare('SELECT owner_users_id_fk AS o FROM cards WHERE cards_id_pk=?').get(msg.cards_id_fk)?.o;
    const conn = owner && visionProfile(owner);
    const dataUrl = imageDataUrl(msg.image);
    if (!conn || !dataUrl) return null;
    inflight.add(mid);
    try {
        const r = await llmCall(conn, {
            model: conn.model || 'local',
            messages: [{ role: 'user', content: [
                { type: 'text', text: cfg.descPrompt || DESCRIBE },
                { type: 'image_url', image_url: { url: dataUrl } },
            ] }],
            temperature: 0.2, max_tokens: 300,
        }, { roomId, kind: 'vision' });
        const desc = r.text?.trim();
        if (desc) {
            db.prepare('UPDATE messages SET image_desc=? WHERE messages_id_pk=?').run(desc, mid);
            const ins = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
                .run(roomId, `image → ${desc}`);
            push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(ins.lastInsertRowid) });
        }
        return desc || null;
    } finally { inflight.delete(mid); }
}
