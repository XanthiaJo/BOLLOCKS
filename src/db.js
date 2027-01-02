import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isSea } from 'node:sea';
import { identiconPng } from './lib/identicon.js';

// Portable-exe builds (node --build-sea) run their code inside a read-only
// virtual filesystem — data must live on the real FS, next to the binary.
export const DATA_DIR = path.resolve(process.env.BOLLOCKS_DATA || (isSea()
    ? path.join(path.dirname(process.execPath), 'data')
    : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data')));
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
// Declared REFERENCES clauses are enforced — they're the safety net behind
// the route-ordered delete cascades (see lib/cascade.js).
db.exec('PRAGMA foreign_keys=ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
    users_id_pk INTEGER PRIMARY KEY, handle TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL, salt TEXT NOT NULL,
    settings TEXT DEFAULT '{}', email TEXT DEFAULT '', admin INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
    sessions_token_pk TEXT PRIMARY KEY,
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk),
    created TEXT DEFAULT (datetime('now')),
    shell INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rooms (
    rooms_id_pk INTEGER PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    ai_trigger TEXT DEFAULT 'manual',
    bg TEXT DEFAULT '',
    mem_last_messages_id_fk INTEGER DEFAULT 0, -- stale-tolerant pointer; deliberately no REFERENCES
    mem_refresh_count INTEGER DEFAULT 0,
    mem_extract_count INTEGER DEFAULT 0,
    mem_profiles_id_fk INTEGER REFERENCES mem_profiles(mem_profiles_id_pk) ON DELETE SET NULL,
    chat_profiles_id_fk INTEGER REFERENCES chat_profiles(chat_profiles_id_pk) ON DELETE SET NULL,
    max_context INTEGER DEFAULT 0,
    img_keep INTEGER DEFAULT 0,
    tool_msgs INTEGER DEFAULT 0,
    owner_users_id_fk INTEGER REFERENCES users(users_id_pk)
);
CREATE TABLE IF NOT EXISTS room_members (
    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk),
    cards_id_fk INTEGER NOT NULL REFERENCES cards(cards_id_pk),
    talkativeness INTEGER DEFAULT 50,
    PRIMARY KEY (rooms_id_fk, cards_id_fk)
);
CREATE TABLE IF NOT EXISTS cards (
    cards_id_pk INTEGER PRIMARY KEY,
    owner_users_id_fk INTEGER REFERENCES users(users_id_pk),
    name TEXT NOT NULL, description TEXT DEFAULT '',
    first_message TEXT DEFAULT '',
    personality TEXT DEFAULT '', scenario TEXT DEFAULT '', mes_example TEXT DEFAULT '',
    system_prompt TEXT DEFAULT '', post_history_instructions TEXT DEFAULT '',
    alternate_greetings TEXT DEFAULT '[]', tags TEXT DEFAULT '[]', nicknames TEXT DEFAULT '[]', creator TEXT DEFAULT '',
    creatorcomment TEXT DEFAULT '', character_version TEXT DEFAULT '', avatar TEXT DEFAULT '',
    card_json TEXT DEFAULT '', is_persona INTEGER DEFAULT 0,
    api_profiles_id_fk INTEGER REFERENCES api_profiles(api_profiles_id_pk)
);
CREATE TABLE IF NOT EXISTS card_acp (
    -- ACP agent subtype of cards: row presence = the card is an agent
    -- (LLM fields like api_profiles_id_fk stay on cards but are dead
    -- while a row exists here).
    cards_id_fk INTEGER PRIMARY KEY REFERENCES cards(cards_id_pk) ON DELETE CASCADE,
    command TEXT NOT NULL,
    cwd TEXT NOT NULL DEFAULT '',
    perms TEXT NOT NULL DEFAULT 'ask'
);
CREATE TABLE IF NOT EXISTS messages (
    messages_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk),
    cards_id_fk INTEGER REFERENCES cards(cards_id_pk),
    text TEXT NOT NULL,
    send_date TEXT DEFAULT (datetime('now')),
    -- supersedes_messages_id_fk: pre-swipe remnant, never held a value —
    -- dropped by 'drop-dead-cols' on upgraded DBs; absent from baseline.
    swipe_idx INTEGER DEFAULT 0,
    sys INTEGER DEFAULT 0,
    image TEXT,
    image_desc TEXT,
    for_users_id_fk INTEGER REFERENCES users(users_id_pk),
    stype TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(rooms_id_fk, messages_id_pk);
-- FTS5 shadow of messages.text for history's search — term matching +
-- porter stemming where a LIKE %q% substring misses inflected forms
-- ("fell over" vs "falling over"). Triggers keep it in sync.
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content, tokenize='porter');
CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, content) VALUES (new.messages_id_pk, new.text);
END;
CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid=old.messages_id_pk;
END;
CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF text ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid=old.messages_id_pk;
    INSERT INTO messages_fts(rowid, content) VALUES (new.messages_id_pk, new.text);
END;
-- ST-style swipe variants: one row per alternative reply on an AI message
-- (#531 — was a JSON array on messages.swipes). swipe_idx on messages picks
-- the live variant; messages.text caches its text (the FTS + display path).
-- sys_fold packs the generation pass's own sys lines (tool echoes, thinking)
-- for variant replay; mem_ids/arc_ids pin what the prompt injected —
-- variant-0 rows also absorb the retired messages.mem_ctx column.
CREATE TABLE IF NOT EXISTS message_swipes (
    messages_id_fk INTEGER NOT NULL REFERENCES messages(messages_id_pk) ON DELETE CASCADE,
    swipe_idx INTEGER NOT NULL,
    text TEXT NOT NULL,
    sys_fold TEXT NOT NULL DEFAULT '[]',
    mem_ids TEXT NOT NULL DEFAULT '[]',
    arc_ids TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (messages_id_fk, swipe_idx)
);
-- Arc beat history (#531 — was a newline-packed list on room_arcs.beats):
-- each row is a dated outgoing summary ("YYYY-MM-DD: text" on the wire),
-- ordered by insertion. room_arcs.summary stays the live head; the cap
-- (ARC_BEATS_MAX) is a writer policy, not a storage shape.
CREATE TABLE IF NOT EXISTS arc_beats (
    arc_beats_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    room_arcs_id_fk INTEGER NOT NULL REFERENCES room_arcs(room_arcs_id_pk) ON DELETE CASCADE,
    day TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS world_books (
    world_books_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_users_id_fk INTEGER REFERENCES users(users_id_pk),
    name TEXT NOT NULL,
    created TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS book_entries (
    world_books_id_fk INTEGER NOT NULL REFERENCES world_books(world_books_id_pk),
    world_entries_id_fk INTEGER NOT NULL REFERENCES world_entries(world_entries_id_pk),
    UNIQUE(world_books_id_fk, world_entries_id_fk)
);
CREATE TABLE IF NOT EXISTS world_entries (
    world_entries_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    content TEXT DEFAULT '',
    constant INTEGER DEFAULT 0,
    enabled INTEGER DEFAULT 1,
    ord INTEGER DEFAULT 0,
    comment TEXT DEFAULT '',
    place INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS world_entry_keys (
    world_entries_id_fk INTEGER NOT NULL REFERENCES world_entries(world_entries_id_pk),
    word TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'primary' CHECK(kind IN ('primary','secondary')),
    UNIQUE(world_entries_id_fk, word, kind)
);
CREATE TABLE IF NOT EXISTS room_books (
    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk),
    world_books_id_fk INTEGER NOT NULL REFERENCES world_books(world_books_id_pk),
    UNIQUE(rooms_id_fk, world_books_id_fk)
);
CREATE TABLE IF NOT EXISTS memories (
    memories_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    content TEXT NOT NULL,
    created TEXT DEFAULT (datetime('now')),
    type TEXT DEFAULT 'fact',
    origin TEXT NOT NULL DEFAULT 'user' CHECK(origin IN ('user','smart')),
    room_arcs_id_fk INTEGER REFERENCES room_arcs(room_arcs_id_pk) ON DELETE SET NULL,
    state_key TEXT,
    superseded_by_memories_id_fk INTEGER REFERENCES memories(memories_id_pk) ON DELETE SET NULL,
    last_fired_messages_id_fk INTEGER,
    last_fired_at TEXT,
    user_sorted INTEGER DEFAULT 0,
    updated TEXT,
    owner_users_id_fk INTEGER REFERENCES users(users_id_pk)
);
CREATE TABLE IF NOT EXISTS memory_triggers (
    memories_id_fk INTEGER NOT NULL REFERENCES memories(memories_id_pk) ON DELETE CASCADE,
    word TEXT NOT NULL,
    PRIMARY KEY (memories_id_fk, word)
);
CREATE TABLE IF NOT EXISTS memory_cards (
    memories_id_fk INTEGER NOT NULL REFERENCES memories(memories_id_pk) ON DELETE CASCADE,
    cards_id_fk INTEGER NOT NULL REFERENCES cards(cards_id_pk),
    PRIMARY KEY (memories_id_fk, cards_id_fk)
);
CREATE TABLE IF NOT EXISTS room_memories (
    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk),
    memories_id_fk INTEGER NOT NULL REFERENCES memories(memories_id_pk) ON DELETE CASCADE,
    PRIMARY KEY (rooms_id_fk, memories_id_fk)
);
-- FTS5 shadow of memories.content for memory_search's ranked recall
-- (bm25 + porter stemming). The triggers keep it in sync for every
-- write path — inserts, content edits, cascade deletes, seeds.
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(content, tokenize='porter');
CREATE TRIGGER IF NOT EXISTS memories_fts_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, content) VALUES (new.memories_id_pk, new.content);
END;
CREATE TRIGGER IF NOT EXISTS memories_fts_ad AFTER DELETE ON memories BEGIN
    DELETE FROM memories_fts WHERE rowid=old.memories_id_pk;
END;
CREATE TRIGGER IF NOT EXISTS memories_fts_au AFTER UPDATE OF content ON memories BEGIN
    DELETE FROM memories_fts WHERE rowid=old.memories_id_pk;
    INSERT INTO memories_fts(rowid, content) VALUES (new.memories_id_pk, new.content);
END;
CREATE TABLE IF NOT EXISTS room_arcs (
    room_arcs_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk),
    title TEXT NOT NULL,
    summary TEXT DEFAULT '',
    status TEXT DEFAULT 'open' CHECK(status IN ('open','resolved','dropped')),
    origin TEXT DEFAULT 'user' CHECK(origin IN ('user','smart')),
    opened_messages_id_fk INTEGER REFERENCES messages(messages_id_pk) ON DELETE SET NULL,
    closed_messages_id_fk INTEGER REFERENCES messages(messages_id_pk) ON DELETE SET NULL,
    created TEXT DEFAULT (datetime('now')),
    updated TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS api_profiles (
    api_profiles_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk),
    name TEXT NOT NULL,
    api_url TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL DEFAULT '',
    active INTEGER DEFAULT 0,
    strip_prefix INTEGER DEFAULT 1,
    headers TEXT DEFAULT '{}',
    context_size INTEGER DEFAULT 0,
    max_response INTEGER DEFAULT 2048,
    extra_body TEXT DEFAULT '',
    tools TEXT DEFAULT '',          -- dropped by 'drop-dead-cols' (kept: 'tool-conns' step reads it)
    grp TEXT DEFAULT '',
    is_vision INTEGER DEFAULT 0,    -- dropped by 'drop-dead-cols' (kept: 'tool-conns' step reads it)
    sampling TEXT NOT NULL DEFAULT '{}',  -- chat-completion knobs {temperature, top_p, …}
    chat TEXT NOT NULL DEFAULT '{}',      -- reply budgets {context, response}
    tool_direct INTEGER NOT NULL DEFAULT 0, -- ships real function defs (no use_tool envelope)
    img_worker INTEGER NOT NULL DEFAULT 0   -- this user's caption/vision worker
);
CREATE TABLE IF NOT EXISTS mem_profiles (
    mem_profiles_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk),
    name TEXT NOT NULL,
    mem_every INTEGER DEFAULT 10,
    mem_budget INTEGER DEFAULT 800,
    mem_max INTEGER DEFAULT 50,
    mem_max_fact INTEGER DEFAULT 15,
    mem_max_event INTEGER DEFAULT 15,
    mem_max_relationship INTEGER DEFAULT 15,
    mem_max_preference INTEGER DEFAULT 15,
    mem_extraction_prompt TEXT DEFAULT '',
    mem_context_threshold INTEGER DEFAULT 80,
    mem_response_length INTEGER DEFAULT 2000,
    mem_gen_budget INTEGER DEFAULT 2000,
    mem_unlimited INTEGER DEFAULT 0,
    mem_unified INTEGER DEFAULT 1,
    mem_triggers INTEGER DEFAULT 1,
    mem_autotune INTEGER DEFAULT 0,
    mem_refresh INTEGER DEFAULT 1,
    mem_activity_detail INTEGER DEFAULT 0,
    mem_act_extract TEXT DEFAULT 'summary',
    mem_act_state TEXT DEFAULT 'summary',
    mem_act_sweep TEXT DEFAULT 'summary',
    mem_act_audit TEXT DEFAULT 'summary',
    mem_act_arc TEXT DEFAULT 'off',
    extraction_api_profiles_id_fk INTEGER REFERENCES api_profiles(api_profiles_id_pk) ON DELETE SET NULL,
    mem_canon_budget INTEGER DEFAULT 800,
    mem_max_arcs INTEGER DEFAULT 10,
    mem_arc_budget INTEGER DEFAULT 700,
    arc_api_profiles_id_fk INTEGER REFERENCES api_profiles(api_profiles_id_pk) ON DELETE SET NULL,
    mem_state INTEGER DEFAULT 0,
    mem_state_every INTEGER DEFAULT 1,
    mem_max_state INTEGER DEFAULT 30,
    mem_state_budget INTEGER DEFAULT 400,
    mem_state_prompt TEXT DEFAULT '',
    mem_readonly INTEGER DEFAULT 0,
    mem_prune_messages INTEGER DEFAULT 0,
    mem_sweep INTEGER DEFAULT 0,
    mem_sweep_every INTEGER DEFAULT 5,
    sweep_api_profiles_id_fk INTEGER REFERENCES api_profiles(api_profiles_id_pk) ON DELETE SET NULL,
    mem_sweep_prompt TEXT DEFAULT '',
    mem_close_prompt TEXT DEFAULT '',
    mem_arc_members_prompt TEXT DEFAULT '',
    mem_prompt_append TEXT DEFAULT '[]',
    mem_recent INTEGER DEFAULT 3
);
CREATE TABLE IF NOT EXISTS chat_profiles (
    chat_profiles_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk),
    name TEXT NOT NULL,
    chat_after INTEGER DEFAULT 300,
    chat_jitter INTEGER DEFAULT 120,
    chat_max_chain INTEGER DEFAULT 3
);
CREATE TABLE IF NOT EXISTS user_tldr (
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk) ON DELETE CASCADE,
    api_profiles_id_fk INTEGER REFERENCES api_profiles(api_profiles_id_pk) ON DELETE SET NULL,
    len TEXT DEFAULT 'short',
    max_tokens INTEGER DEFAULT 0,
    min_msgs INTEGER DEFAULT 6,
    last_tldr_messages_id_fk INTEGER DEFAULT 0,
    PRIMARY KEY (users_id_fk, rooms_id_fk)
);
CREATE TABLE IF NOT EXISTS prompt_profiles (
    prompt_profiles_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk),
    name TEXT NOT NULL,
    prompt_order TEXT,
    active INTEGER DEFAULT 0,
    include_time INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS custom_tools (
    tool_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    parameters TEXT NOT NULL DEFAULT '{}',
    config TEXT NOT NULL DEFAULT '{}',
    UNIQUE(users_id_fk, name)
);
-- Tool↔connection invocation gate (#531 — was settings.tool_conns, a
-- {name:[profileId]} map). One row per bound pair; a profile delete
-- cascades its bindings away instead of leaving dangling ids.
CREATE TABLE IF NOT EXISTS tool_conns (
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    api_profiles_id_fk INTEGER NOT NULL REFERENCES api_profiles(api_profiles_id_pk) ON DELETE CASCADE,
    PRIMARY KEY (users_id_fk, tool_name, api_profiles_id_fk)
);
-- Ordered web_search backends (#531 — was settings.search_backends, a
-- JSON list). spec holds the optional generic-runner map (JSON); empty
-- means the entry is a SearXNG base url.
CREATE TABLE IF NOT EXISTS search_backends (
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL DEFAULT '',
    spec TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (users_id_fk, ord)
);
-- Per-tool processor config (#531 — was settings.tool_cfg): a cheap
-- model distills the raw tool result before the calling AI sees it.
CREATE TABLE IF NOT EXISTS tool_cfg (
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    proc_api_profiles_id_fk INTEGER REFERENCES api_profiles(api_profiles_id_pk) ON DELETE SET NULL,
    proc_prompt TEXT NOT NULL DEFAULT '',
    proc_append INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (users_id_fk, tool_name)
);
-- Per-tool parameter overrides (#531 — was settings.tool_params): retune
-- a built-in param's type/required/description; names are locked.
CREATE TABLE IF NOT EXISTS tool_params (
    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    param_name TEXT NOT NULL,
    ord INTEGER NOT NULL DEFAULT 0,
    type TEXT NOT NULL DEFAULT 'string',
    required INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (users_id_fk, tool_name, param_name)
);
CREATE TABLE IF NOT EXISTS prompt_logs (
    prompt_logs_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk),
    cards_id_fk INTEGER REFERENCES cards(cards_id_pk),
    kind TEXT NOT NULL DEFAULT 'reply',
    request TEXT NOT NULL,
    response TEXT DEFAULT '',
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    reasoning_tokens INTEGER,
    warn TEXT,
    created TEXT DEFAULT (datetime('now'))
);
-- Migration ledger: one row per MIGRATIONS step a DB has applied — the
-- chain log that lets upgrades from any era apply every step in order.
CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT DEFAULT (datetime('now'))
);
`);


export const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
    ({ salt, hash: crypto.scryptSync(pw, salt, 64).toString('hex') });
export const verify = (pw, salt, h) =>
    crypto.timingSafeEqual(crypto.scryptSync(pw, salt, 64), Buffer.from(h, 'hex'));

export function createUser(handle, password) {
    const { salt, hash: h } = hash(password);
    const first = !db.prepare('SELECT 1 FROM users LIMIT 1').get();
    const id = db.prepare('INSERT INTO users (handle,password_hash,salt,admin) VALUES (?,?,?,?)')
        .run(handle, h, salt, first ? 1 : 0).lastInsertRowid;
    db.prepare("INSERT INTO prompt_profiles (users_id_fk,name,active) VALUES (?,'Default',1)").run(id);
    return id;
}
export function login(handle, password) {
    const u = db.prepare('SELECT *, users_id_pk AS id FROM users WHERE handle = ? COLLATE NOCASE').get(handle);
    if (!u || !verify(password, u.salt, u.password_hash)) return null;
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (sessions_token_pk,users_id_fk) VALUES (?,?)').run(token, u.users_id_pk);
    return { token, user: u };
}
export const MSG_SQL = `SELECT m.*, m.messages_id_pk AS id,
    COALESCE(c.name, 'sys') name,
    CASE WHEN m.sys>0 OR m.cards_id_fk IS NULL THEN 'sys'
         WHEN c.is_persona=1 THEN 'say'
         ELSE 'ai' END kind,
    -- sys subtype for the chat page's per-type display toggles — stored
    -- at write time (#491): dice rolls sys=2, sys lines carry
    -- tldr/image/mem_*/thinking/tool/'sys' (plain). The 'Name → x → y'
    -- text shape is still the display convention but is no longer the
    -- type itself — a producer that forgets stype lands NULL, which the
    -- frontend reads like 'sys'.
    m.stype,
    -- Variants reassembled into the wire shape the chat page has always
    -- consumed (NULL when a message was never swiped). The table is the
    -- truth; this is a read convenience for MSG_SQL consumers.
    (SELECT NULLIF(json_group_array(json(j)), '[]') FROM (
        SELECT json_object('t', s.text, 's', json(s.sys_fold),
            'm', json(s.mem_ids), 'a', json(s.arc_ids)) j
        FROM message_swipes s WHERE s.messages_id_fk=m.messages_id_pk
        ORDER BY s.swipe_idx)) AS swipes
FROM messages m
LEFT JOIN cards c ON c.cards_id_pk=m.cards_id_fk`;

// Canonical WHERE fragments — the arg is the caller's table prefix
// ('m.', 'n.', '' for a bare column). for_users_id_fk targets a sys
// line at one user (catch-up recaps): other members must never see it
// in views, streams, history or search — VISIBLE_MSGS is the per-viewer
// view, PUBLIC_MSGS the shared (generation) view.
export const VISIBLE_MSGS = a => `(${a}for_users_id_fk IS NULL OR ${a}for_users_id_fk=?)`;
export const PUBLIC_MSGS = a => `${a}for_users_id_fk IS NULL`;
// A live memory was never superseded — retracted/tombstoned rows must
// not inject, search as current, or be edited into. Trigger words live
// in memory_triggers; CARD_VISIBLE is "room-shared or scoped to ? (card)".
export const LIVE_MEMS = a => `${a}superseded_by_memories_id_fk IS NULL`;
export const TRIG_SQL = a => `(SELECT GROUP_CONCAT(mt.word,',') FROM memory_triggers mt WHERE mt.memories_id_fk=${a}memories_id_pk)`;
export const HAS_TRIG = a => `EXISTS (SELECT 1 FROM memory_triggers mt WHERE mt.memories_id_fk=${a}memories_id_pk)`;
export const MEM_SHARED = a => `NOT EXISTS (SELECT 1 FROM memory_cards mc WHERE mc.memories_id_fk=${a}memories_id_pk)`;
export const CARD_VISIBLE = a => `(${MEM_SHARED(a)}
    OR EXISTS (SELECT 1 FROM memory_cards mc WHERE mc.memories_id_fk=${a}memories_id_pk AND mc.cards_id_fk=?))`;

// ACP-agent subtype join — cards live in `c`; ACP_COLS re-projects the
// moved columns under their old names so `card.acp_command` truthiness
// (the generateReply dispatch) and the API keys are unchanged.
export const ACP_JOIN = `LEFT JOIN card_acp ca ON ca.cards_id_fk=c.cards_id_pk`;
export const ACP_COLS = `ca.command AS acp_command, ca.cwd AS acp_cwd, ca.perms AS acp_perms`;

// Non-persona room members — the cards that can speak. Binds roomId.
export const AI_MEMBERS = `FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
    ${ACP_JOIN}
    WHERE rm.rooms_id_fk=? AND IFNULL(c.is_persona,0)=0`;
export const aiMembers = (roomId, cols = `c.*, c.cards_id_pk AS id, rm.talkativeness, ${ACP_COLS}`, extra = '') =>
    db.prepare(`SELECT ${cols} ${AI_MEMBERS} ${extra}`).all(roomId);

/** The user's persona card — null until one exists. */
export const personaCard = (uid, cols = 'cards_id_pk') =>
    db.prepare(`SELECT ${cols} FROM cards WHERE owner_users_id_fk=? AND is_persona=1`).get(uid);

/** A pinned profile becomes a callable conn ({...p, apiUrl}) — null
 *  unless it exists, has a url, and (when uid given) belongs to uid.
 *  Borrowed profiles are ignored, never used. */
export const profileConn = (pid, uid) => {
    const p = pid && db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(pid);
    return (p?.api_url && (uid === undefined || p.users_id_fk === uid)) ? { ...p, apiUrl: p.api_url } : null;
};

export const userForToken = t =>
    t && db.prepare('SELECT u.*, u.users_id_pk AS id, s.shell FROM sessions s JOIN users u ON u.users_id_pk=s.users_id_fk WHERE s.sessions_token_pk=?').get(t);

/** The caller's active connection profile (the 'drop-dead-cols' step
 *  imported every legacy settings apiUrl/model/key triple, so no user is
 *  connection-less-but-profiled anymore — no settings fallback needed). */
export function activeProfile(userId) {
    const p = db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE users_id_fk=? AND active=1').get(userId);
    return p ? { ...p, apiUrl: p.api_url } : null;
}

/** users.settings is one JSON blob — the read/write pair every settings
 *  sub-key shares (tool_cfg, search_backends, conn_groups…). */
export function userSettings(userId) {
    try {
        return JSON.parse(db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(userId)?.settings || '{}') || {};
    } catch { return {}; }
}
export function setUserSetting(userId, key, value) {
    const s = userSettings(userId);
    s[key] = value;
    db.prepare('UPDATE users SET settings=? WHERE users_id_pk=?').run(JSON.stringify(s), userId);
}


/** Schema touch-ups for existing DBs as a named-step chain.
 *  The CREATE TABLE block above is the baseline for fresh installs;
 *  MIGRATIONS carries every change an existing DB might need. Each step
 *  runs once, in order, and logs itself in `schema_migrations` —
 *  `SELECT name, applied_at FROM schema_migrations` shows exactly which
 *  upgrades a DB has walked, so a DB from any era applies every step
 *  between then and now.
 *
 *  Rules:
 *   - APPEND-ONLY: new steps go at the end; never reorder, rename or
 *     edit an existing step (a DB that logged the old name would drift).
 *   - Steps must be idempotent (guarded ALTERs / existence checks) — a
 *     crash mid-step re-runs it cleanly on the next boot. That includes
 *     reads: a step reading a column a LATER step drops must colsOf-guard
 *     the read — a squashed baseline replays it on DBs where the column
 *     is already gone (the fold only proves the step name is unrecorded,
 *     not that the DB predates every later step).
 *   - CAP: keep the list ≤ MIGRATION_CAP entries. Squashing is
 *     AUTOMATIC — don't run it by hand: the Migration Squash workflow
 *     runs scripts/squash-migrations.mjs on any push touching this file
 *     (PR branches too) and commits the fold back; the Stable Release
 *     workflow squashes again at version-bump. The squash folds the
 *     oldest non-baseline steps into a NEW `v<x.y>-baseline` entry
 *     placed after the previous baseline and deletes the folded
 *     entries. Never merge into a baseline name a DB may already have
 *     logged — the folded steps would be skipped there. */
const colsOf = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
const addCol = (t, c, decl) => { if (!colsOf(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${decl}`); };

export const MIGRATION_CAP = 30;
export const MIGRATIONS = [
    ['v8-baseline', () => {
        if (Number(db.prepare('PRAGMA user_version').get().user_version) < 8)
            db.exec('PRAGMA user_version=8');
    }],
        // Squashed by scripts/squash-migrations.mjs — these steps ran as
    // legacy-connection-import, memory-firing-cols. The baseline re-runs them so
    // DBs that missed any still apply them; idempotence makes the re-run
    // a no-op on DBs already past them.
    ['v0.10.0-baseline', () => {
        const squashed = [
            // legacy-connection-import
            () => {
                    for (const u of db.prepare('SELECT *, users_id_pk AS id FROM users').all()) {
                        const s = JSON.parse(u.settings || '{}');
                        if (!s.apiUrl) continue;
                        const exists = db.prepare('SELECT 1 FROM api_profiles WHERE users_id_fk=?').get(u.users_id_pk);
                        if (exists) continue;
                        db.prepare(`INSERT INTO api_profiles (users_id_fk,name,api_url,model,key,active)
                            VALUES (?,?,?,?,?,1)`).run(u.users_id_pk, 'Default', s.apiUrl, s.model || '', s.key || '');
                        console.log(`[db] imported connection profile for ${u.handle}`);
                    }
                },
            // memory-firing-cols
            () => {
                    addCol('memories', 'last_fired_messages_id_fk', 'INTEGER');
                    addCol('memories', 'last_fired_at', 'TEXT');
                    addCol('memories', 'user_sorted', 'INTEGER DEFAULT 0');
                }
        ];
        for (const run of squashed) run();
    }],
            // Squashed by scripts/squash-migrations.mjs — these steps ran as
    // v0.10.0-baseline-2, prompt-log-warn. The baseline re-runs them so
    // DBs that missed any still apply them; idempotence makes the re-run
    // a no-op on DBs already past them.
    ['v0.11.0-beta.1-baseline', () => {
        const squashed = [
            // v0.10.0-baseline-2
            () => {
                    const squashed = [
                        // memprofile-sweep-cols
                        () => {
                                addCol('mem_profiles', 'mem_prune_messages', 'INTEGER DEFAULT 0');
                                addCol('mem_profiles', 'mem_sweep', 'INTEGER DEFAULT 0');
                                addCol('mem_profiles', 'mem_sweep_every', 'INTEGER DEFAULT 5');
                                addCol('mem_profiles', 'sweep_api_profiles_id_fk', 'INTEGER REFERENCES api_profiles(api_profiles_id_pk)');
                                addCol('mem_profiles', 'mem_recent', 'INTEGER DEFAULT 3');
                            },
                        // message-swipe-cols
                        () => {
                                addCol('messages', 'swipes', 'TEXT');
                                addCol('messages', 'swipe_idx', 'INTEGER DEFAULT 0');
                            }
                    ];
                    for (const run of squashed) run();
                },
            // prompt-log-warn
            () => addCol('prompt_logs', 'warn', 'TEXT')
        ];
        for (const run of squashed) run();
    }],
                        // Squashed by scripts/squash-migrations.mjs — these steps ran as
    // v0.11.0-beta.1-baseline-3, world-place. The baseline re-runs them so
    // DBs that missed any still apply them; idempotence makes the re-run
    // a no-op on DBs already past them.
    ['v0.11.0-beta.3-baseline', () => {
        const squashed = [
            // v0.11.0-beta.1-baseline-3
            () => {
                    const squashed = [
                        // v0.11.0-beta.1-baseline-2
                        () => {
                                const squashed = [
                                    // v0.11.0-beta.1-baseline-3
                                    () => {
                                            const squashed = [
                                                // v0.11.0-beta.1-baseline-2
                                                () => {
                                                        const squashed = [
                                                            // apiprofile-extra-body
                                                            () => addCol('api_profiles', 'extra_body', "TEXT DEFAULT ''"),
                                                            // apiprofile-tools
                                                            () => addCol('api_profiles', 'tools', "TEXT DEFAULT ''")
                                                        ];
                                                        for (const run of squashed) run();
                                                    },
                                                // search-backends-port
                                                () => {
                                                        if (!colsOf('api_profiles').includes('kind')) return;
                                                        const searchRows = db.prepare("SELECT * FROM api_profiles WHERE kind='search'").all();
                                                        for (const r of searchRows) {
                                                            const row = db.prepare('SELECT settings FROM users WHERE users_id_pk=?').get(r.users_id_fk);
                                                            let s = {}; try { s = JSON.parse(row?.settings || '{}'); } catch { /* fall through */ }
                                                            const list = Array.isArray(s.search_backends) ? s.search_backends : [];
                                                            list.push({ name: r.name, url: r.api_url, key: r.key });
                                                            s.search_backends = list;
                                                            db.prepare('UPDATE users SET settings=? WHERE users_id_pk=?').run(JSON.stringify(s), r.users_id_fk);
                                                        }
                                                        if (searchRows.length) {
                                                            const ids = searchRows.map(r => r.api_profiles_id_pk);
                                                            const q = ids.map(() => '?').join(',');
                                                            db.prepare(`UPDATE cards SET api_profiles_id_fk=NULL WHERE api_profiles_id_fk IN (${q})`).run(...ids);
                                                            db.prepare(`UPDATE mem_profiles SET extraction_api_profiles_id_fk=NULL WHERE extraction_api_profiles_id_fk IN (${q})`).run(...ids);
                                                            db.prepare(`UPDATE mem_profiles SET arc_api_profiles_id_fk=NULL WHERE arc_api_profiles_id_fk IN (${q})`).run(...ids);
                                                            db.prepare(`UPDATE mem_profiles SET sweep_api_profiles_id_fk=NULL WHERE sweep_api_profiles_id_fk IN (${q})`).run(...ids);
                                                            db.prepare(`DELETE FROM api_profiles WHERE api_profiles_id_pk IN (${q})`).run(...ids);
                                                        }
                                                        db.exec('ALTER TABLE api_profiles DROP COLUMN kind');
                                                    }
                                            ];
                                            for (const run of squashed) run();
                                        },
                                    // apiprofile-grp
                                    () => addCol('api_profiles', 'grp', "TEXT DEFAULT ''")
                                ];
                                for (const run of squashed) run();
                            },
                        // card-nicknames
                        () => addCol('cards', 'nicknames', "TEXT DEFAULT '[]'")
                    ];
                    for (const run of squashed) run();
                },
            // world-place
            () => addCol('world_entries', 'place', 'INTEGER DEFAULT 0')
        ];
        for (const run of squashed) run();
    }],
        // Squashed by scripts/squash-migrations.mjs — these steps ran as
    // room-chatprofile, room-tool-msgs. The baseline re-runs them so
    // DBs that missed any still apply them; idempotence makes the re-run
    // a no-op on DBs already past them.
    ['v0.11.0-beta.4-baseline', () => {
        const squashed = [
            // room-chatprofile
            () => addCol('rooms', 'chat_profiles_id_fk', 'INTEGER REFERENCES chat_profiles(chat_profiles_id_pk)'),
            // room-tool-msgs
            () => addCol('rooms', 'tool_msgs', 'INTEGER DEFAULT 0')
        ];
        for (const run of squashed) run();
    }],
        // Squashed by scripts/squash-migrations.mjs — these steps ran as
    // messages-sys-flag, messages-image, apiprofile-vision, user-tldr, user-tldr-tokens. The baseline re-runs them so
    // DBs that missed any still apply them; idempotence makes the re-run
    // a no-op on DBs already past them.
    ['v0.11.0-baseline', () => {
        const squashed = [
            // messages-sys-flag
            () => {
                    addCol('messages', 'sys', 'INTEGER DEFAULT 0');
                    db.exec('UPDATE messages SET sys=1 WHERE cards_id_fk IS NULL');
                    db.exec("UPDATE messages SET sys=2 WHERE cards_id_fk IS NULL AND (text LIKE 'Ruling:%' OR text LIKE '% rolls %')");
                },
            // messages-image
            () => {
                    addCol('messages', 'image', 'TEXT');
                    addCol('messages', 'image_desc', 'TEXT');
                },
            // apiprofile-vision
            () => addCol('api_profiles', 'is_vision', 'INTEGER DEFAULT 0'),
            // user-tldr
            () => db.exec(`CREATE TABLE IF NOT EXISTS user_tldr (
                    users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
                    rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk) ON DELETE CASCADE,
                    api_profiles_id_fk INTEGER REFERENCES api_profiles(api_profiles_id_pk) ON DELETE SET NULL,
                    len TEXT DEFAULT 'short',
                    max_tokens INTEGER DEFAULT 0,
                    min_msgs INTEGER DEFAULT 6,
                    last_tldr_messages_id_fk INTEGER DEFAULT 0,
                    PRIMARY KEY (users_id_fk, rooms_id_fk))`),
            // user-tldr-tokens
            () => addCol('user_tldr', 'max_tokens', 'INTEGER DEFAULT 0')
        ];
        for (const run of squashed) run();
    }],
                // Squashed by scripts/squash-migrations.mjs — these steps ran as
    // v0.11.0-baseline-3, room-img-keep. The baseline re-runs them so
    // DBs that missed any still apply them; idempotence makes the re-run
    // a no-op on DBs already past them.
    ['v0.11.0-baseline-2', () => {
        const squashed = [
            // v0.11.0-baseline-3
            () => {
                    const squashed = [
                        // v0.11.0-baseline-2
                        () => {
                                const squashed = [
                                    // tldr-min-msgs
                                    () => addCol('user_tldr', 'min_msgs', 'INTEGER DEFAULT 6'),
                                    // memories-audit
                                    () => {
                                            addCol('memories', 'updated', 'TEXT');
                                            addCol('memories', 'owner_users_id_fk', 'INTEGER REFERENCES users(users_id_pk)');
                                            db.exec('UPDATE memories SET updated=created WHERE updated IS NULL');
                                            db.exec(`UPDATE memories SET owner_users_id_fk=COALESCE(
                                                (SELECT r.owner_users_id_fk FROM room_memories rm JOIN rooms r ON r.rooms_id_pk=rm.rooms_id_fk WHERE rm.memories_id_fk=memories.memories_id_pk LIMIT 1),
                                                (SELECT c.owner_users_id_fk FROM memory_cards mc JOIN cards c ON c.cards_id_pk=mc.cards_id_fk WHERE mc.memories_id_fk=memories.memories_id_pk LIMIT 1))
                                                WHERE owner_users_id_fk IS NULL`);
                                        },
                                    // memprofile-prompt-dials
                                    () => {
                                            addCol('mem_profiles', 'mem_sweep_prompt', "TEXT DEFAULT ''");
                                            addCol('mem_profiles', 'mem_close_prompt', "TEXT DEFAULT ''");
                                            addCol('mem_profiles', 'mem_arc_members_prompt', "TEXT DEFAULT ''");
                                        },
                                    // tool-conns
                                    () => {
                                            // Reads columns 'drop-dead-cols' removes — on a DB that
                                            // already applied both, their absence means the
                                            // inversion already ran.
                                            if (!colsOf('api_profiles').includes('tools')) return;
                                            const byUser = new Map();
                                            for (const p of db.prepare('SELECT users_id_fk, api_profiles_id_pk AS id, tools, is_vision, active FROM api_profiles').all()) {
                                                const e = byUser.get(p.users_id_fk) || { conns: {}, worker: 0, rank: -1 };
                                                let names = []; try { names = JSON.parse(p.tools || '[]'); } catch { /* fall through */ }
                                                if (Array.isArray(names)) for (const n of names) (e.conns[n] ||= []).push(p.id);
                                                if (p.is_vision && p.active > e.rank) { e.worker = p.id; e.rank = p.active; }
                                                byUser.set(p.users_id_fk, e);
                                            }
                                            for (const [uid, e] of byUser) {
                                                const s = userSettings(uid);
                                                if (Object.keys(e.conns).length && !s.tool_conns) s.tool_conns = e.conns;
                                                if (e.worker && !s.img_worker) s.img_worker = e.worker;
                                                db.prepare('UPDATE users SET settings=? WHERE users_id_pk=?').run(JSON.stringify(s), uid);
                                            }
                                        },
                                    // mem-prompt-append
                                    () => {
                                            addCol('mem_profiles', 'mem_prompt_append', "TEXT DEFAULT '[]'");
                                        }
                                ];
                                for (const run of squashed) run();
                            },
                        // msg-for-user
                        () => {
                                addCol('messages', 'for_users_id_fk', 'INTEGER REFERENCES users(users_id_pk)');
                            }
                    ];
                    for (const run of squashed) run();
                },
            // room-img-keep
            () => addCol('rooms', 'img_keep', 'INTEGER DEFAULT 0')
        ];
        for (const run of squashed) run();
    }],
    // Chat images move under msgimg/<roomId>/ — messages.image stores the
    // relative path '<roomId>/<file>'; leftover top-level files nothing
    // references drop into msgimg/_/ rather than being silently unlinked.
    // #145 — arc beats timeline: prior advance notes move here instead of
    // being overwritten by the next summary.
    ['arc-beats', () => addCol('room_arcs', 'beats', "TEXT NOT NULL DEFAULT ''")],
    ['msgimg-room-tree', () => {
        const dir = path.join(DATA_DIR, 'msgimg');
        fs.mkdirSync(dir, { recursive: true });
        for (const m of db.prepare('SELECT messages_id_pk AS id, rooms_id_fk AS room, image FROM messages WHERE image IS NOT NULL').all()) {
            const rel = String(m.image);
            if (!/^[\w-]+\.[a-z0-9]+$/i.test(rel)) continue; // treed or untrusted — leave it
            const src = path.join(dir, rel), dst = path.join(dir, String(m.room), rel);
            try {
                if (fs.existsSync(src)) {
                    fs.mkdirSync(path.join(dir, String(m.room)), { recursive: true });
                    fs.renameSync(src, dst);
                }
            } catch { /* the column still rewrites — the file may be gone */ }
            db.prepare('UPDATE messages SET image=? WHERE messages_id_pk=?').run(`${m.room}/${rel}`, m.id);
        }
        for (const f of fs.readdirSync(dir)) {
            const p = path.join(dir, f);
            if (!fs.statSync(p).isFile()) continue;
            fs.mkdirSync(path.join(dir, '_'), { recursive: true });
            try { fs.renameSync(p, path.join(dir, '_', f)); } catch { /* leave it */ }
        }
    }],
    // Thinking-model usage: providers report it under
    // completion_tokens_details.reasoning_tokens (OpenAI shape) or a flat
    // usage.reasoning_tokens — stored apart so the Log tab can show the
    // thinking share of a reply's cost instead of hiding it in completion.
    ['promptlog-reasoning-tokens', () => addCol('prompt_logs', 'reasoning_tokens', 'INTEGER')],
    ['mem-activity-detail', () => addCol('mem_profiles', 'mem_activity_detail', 'INTEGER DEFAULT 0')],
    // Full-text recall for memory_search: a porter-stemmed FTS5 shadow of
    // memories.content ranked via bm25() — rare words weigh heavy, so a
    // name used constantly can't flood results. SQL triggers keep it in
    // sync across every write path (extraction, sweeps, state rows,
    // manual edits, cascade deletes, seeds) — no code path can forget it.
    ['memories-fts', () => {
        db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(content, tokenize='porter')`);
        db.exec(`INSERT INTO memories_fts(rowid, content)
            SELECT m.memories_id_pk, m.content FROM memories m
            WHERE NOT EXISTS (SELECT 1 FROM memories_fts f WHERE f.rowid=m.memories_id_pk)`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS memories_fts_ai AFTER INSERT ON memories BEGIN
            INSERT INTO memories_fts(rowid, content) VALUES (new.memories_id_pk, new.content); END`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS memories_fts_ad AFTER DELETE ON memories BEGIN
            DELETE FROM memories_fts WHERE rowid=old.memories_id_pk; END`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS memories_fts_au AFTER UPDATE OF content ON memories BEGIN
            DELETE FROM memories_fts WHERE rowid=old.memories_id_pk;
            INSERT INTO memories_fts(rowid, content) VALUES (new.memories_id_pk, new.content); END`);
    }],
    // The same FTS5 shadow for history's search over messages.text —
    // term matching + stemming where LIKE %q% missed inflected forms.
    ['messages-fts', () => {
        db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content, tokenize='porter')`);
        db.exec(`INSERT INTO messages_fts(rowid, content)
            SELECT m.messages_id_pk, m.text FROM messages m
            WHERE NOT EXISTS (SELECT 1 FROM messages_fts f WHERE f.rowid=m.messages_id_pk)`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
            INSERT INTO messages_fts(rowid, content) VALUES (new.messages_id_pk, new.text); END`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
            DELETE FROM messages_fts WHERE rowid=old.messages_id_pk; END`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF text ON messages BEGIN
            DELETE FROM messages_fts WHERE rowid=old.messages_id_pk;
            INSERT INTO messages_fts(rowid, content) VALUES (new.messages_id_pk, new.text); END`);
    }],
    // Per-pass activity levels (#439): replaces the all-or-nothing
    // mem_activity_detail flag — a profile that had detail on keeps it by
    // landing every pass at its top level; the flag column stays (unused).
    ['mem-act-levels', () => {
        addCol('mem_profiles', 'mem_act_extract', "TEXT DEFAULT 'summary'");
        addCol('mem_profiles', 'mem_act_state', "TEXT DEFAULT 'summary'");
        addCol('mem_profiles', 'mem_act_sweep', "TEXT DEFAULT 'summary'");
        addCol('mem_profiles', 'mem_act_audit', "TEXT DEFAULT 'summary'");
        addCol('mem_profiles', 'mem_act_arc', "TEXT DEFAULT 'off'");
        // 'drop-dead-cols' removes mem_activity_detail — a replayed baseline
        // on a DB that already applied both has nothing left to convert.
        if (colsOf('mem_profiles').includes('mem_activity_detail'))
            db.exec(`UPDATE mem_profiles SET mem_act_extract='detail', mem_act_state='detail',
                mem_act_sweep='detail', mem_act_audit='detail', mem_act_arc='detail'
                WHERE mem_activity_detail=1`);
    }],
    // Extraction-run provenance for swipe/edit canon rewrites: each pass
    // records the exact message window it read plus a hash of those texts,
    // and each stored memory points back at its run. A swiped/edited
    // message rehashes its containing window — mismatch retracts the run's
    // memories (self-supersede + `retracted` bookkeeping flag, so a
    // flip-back restores exactly what that variant produced and lifecycle
    // tombstones are never revived).
    ['mem-runs', () => {
        db.exec(`CREATE TABLE IF NOT EXISTS mem_runs (
            mem_runs_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
            rooms_id_fk INTEGER NOT NULL REFERENCES rooms(rooms_id_pk) ON DELETE CASCADE,
            lo_messages_id_fk INTEGER NOT NULL,
            hi_messages_id_fk INTEGER NOT NULL,
            texts_hash TEXT NOT NULL,
            created TEXT DEFAULT (datetime('now'))
        )`);
        db.exec('CREATE INDEX IF NOT EXISTS idx_mem_runs_room ON mem_runs(rooms_id_fk, lo_messages_id_fk, hi_messages_id_fk)');
        addCol('memories', 'mem_runs_id_fk', 'INTEGER');
        addCol('memories', 'retracted', 'INTEGER DEFAULT 0');
    }],

    // memories.invalidated_at_msg: the story-position where a retired
    // claim stopped being true (message-id axis — the world-time half of
    // the pair, `updated` is the system-time half). Written by the
    // memories_inv_set trigger on any supersede/retract — every write
    // path covered without per-site plumbing.
    ['mem-invalidated', () => {
        addCol('memories', 'invalidated_at_msg', 'INTEGER');
        db.exec(`CREATE TRIGGER IF NOT EXISTS memories_inv_set AFTER UPDATE OF superseded_by_memories_id_fk ON memories
            WHEN NEW.superseded_by_memories_id_fk IS NOT NULL BEGIN
                UPDATE memories SET invalidated_at_msg = (SELECT MAX(m2.messages_id_pk) FROM messages m2
                    JOIN room_memories rm ON rm.rooms_id_fk = m2.rooms_id_fk
                    WHERE rm.memories_id_fk = NEW.memories_id_pk)
                WHERE memories_id_pk = NEW.memories_id_pk;
            END`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS memories_inv_clr AFTER UPDATE OF superseded_by_memories_id_fk ON memories
            WHEN NEW.superseded_by_memories_id_fk IS NULL AND OLD.superseded_by_memories_id_fk IS NOT NULL BEGIN
                UPDATE memories SET invalidated_at_msg = NULL WHERE memories_id_pk = NEW.memories_id_pk;
            END`);
    }],

    // messages.mem_ctx: the reply-context pin — JSON {"m":[memory ids],
    // "a":[arc ids]} naming every memory/arc row injected into that
    // reply's prompt. "What did the model see" stays answerable after
    // prompt_logs' 500-row cap rolls past; swipe variants carry the same
    // pair as m/a keys in their payload.
    ['msg-mem-ctx', () => addCol('messages', 'mem_ctx', 'TEXT')],

    // ACP agent cards: a card carrying an Agent Client Protocol spawn
    // command is a live agent, not an LLM character — generation routes to
    // a session with that subprocess instead of /chat/completions.
    // acp_perms: 'ask' (in-chat /allow + /deny) or 'auto' (approve all).
    ['card-acp', () => {
        addCol('cards', 'acp_command', "TEXT DEFAULT ''");
        addCol('cards', 'acp_cwd', "TEXT DEFAULT ''");
        addCol('cards', 'acp_perms', "TEXT DEFAULT 'ask'");
    }],

    // Monitor scope lives on the session, not the user: /api/shell/login
    // flags its token so the desktop shell watches every room while a
    // plain web login as the same admin sees only their own (issue #498).
    ['shell-sessions', () => addCol('sessions', 'shell', 'INTEGER DEFAULT 0')],

    // messages.stype (#491): the sys subtype stops being a text LIKE-parse
    // in MSG_SQL and becomes a stored column producers write. Backfill
    // runs the exact CASE it replaces — zero classification drift by
    // construction (same precedent as the dice sys=2 backfill above).
    ['messages-stype', () => {
        addCol('messages', 'stype', 'TEXT');
        db.exec(`UPDATE messages SET stype = CASE WHEN sys=2 THEN 'dice'
            WHEN sys>0 OR cards_id_fk IS NULL THEN CASE
                WHEN text LIKE 'Catch-up for%' THEN 'tldr'
                WHEN text LIKE 'image →%' THEN 'image'
                WHEN text LIKE 'memory →%' THEN CASE
                    WHEN text LIKE 'memory → extraction%' THEN 'mem_extract'
                    WHEN text LIKE 'memory → scene state%' THEN 'mem_state'
                    WHEN text LIKE 'memory → state audit%' THEN 'mem_audit'
                    WHEN text LIKE 'memory → sweep%' THEN 'mem_sweep'
                    WHEN text LIKE 'memory → arc%' THEN 'mem_arc'
                    ELSE 'mem' END
                WHEN text LIKE '% → thinking →%' THEN 'thinking'
                WHEN text LIKE '% → %' THEN 'tool'
                ELSE 'sys' END
            END WHERE stype IS NULL`);
    }],

    // message_swipes (#531): the messages.swipes JSON array and the
    // messages.mem_ctx reply-context pin normalize into a child table —
    // one row per variant (t/text, s/sys_fold, m/mem_ids, a/arc_ids).
    // A bare-string variant 0 gets the message's mem_ctx merged the way
    // v0Fold did at first regen; mem_ctx-only replies become a variant-0
    // row carrying the pins. messages.text + swipe_idx stay — the cache
    // and the pointer.
    ['msg-swipes-table', () => {
        db.exec(`CREATE TABLE IF NOT EXISTS message_swipes (
            messages_id_fk INTEGER NOT NULL REFERENCES messages(messages_id_pk) ON DELETE CASCADE,
            swipe_idx INTEGER NOT NULL,
            text TEXT NOT NULL,
            sys_fold TEXT NOT NULL DEFAULT '[]',
            mem_ids TEXT NOT NULL DEFAULT '[]',
            arc_ids TEXT NOT NULL DEFAULT '[]',
            PRIMARY KEY (messages_id_fk, swipe_idx)
        )`);
        const cols = colsOf('messages');
        if (!cols.includes('swipes') && !cols.includes('mem_ctx')) return;
        const ins = db.prepare(`INSERT OR REPLACE INTO message_swipes
            (messages_id_fk,swipe_idx,text,sys_fold,mem_ids,arc_ids) VALUES (?,?,?,?,?,?)`);
        const wh = [cols.includes('swipes') && "swipes IS NOT NULL AND swipes!='[]'",
            cols.includes('mem_ctx') && "mem_ctx IS NOT NULL AND mem_ctx!=''"].filter(Boolean).join(' OR ');
        const src = db.prepare(`SELECT messages_id_pk AS id, text,
                ${cols.includes('swipes') ? 'swipes' : 'NULL swipes'},
                ${cols.includes('mem_ctx') ? 'mem_ctx' : 'NULL mem_ctx'}
            FROM messages WHERE ${wh}`).all();
        for (const m of src) {
            let sw = null, ctx = null;
            try { sw = m.swipes ? JSON.parse(m.swipes) : null; } catch { /* fall through */ }
            try { ctx = m.mem_ctx ? JSON.parse(m.mem_ctx) : null; } catch { /* fall through */ }
            if (sw?.length) {
                sw.forEach((v, i) => {
                    // string variant 0: mem_ctx folds in (v0Fold order);
                    // object variant 0 keeps its own pins, ctx backfills gaps.
                    const o = typeof v === 'string' ? { t: v, ...(i === 0 ? ctx : null) }
                        : { ...(i === 0 ? ctx : null), ...v };
                    ins.run(m.id, i, String(o.t ?? ''), JSON.stringify(o.s || []),
                        JSON.stringify(o.m || []), JSON.stringify(o.a || []));
                });
            } else if (ctx) {
                ins.run(m.id, 0, m.text, '[]', JSON.stringify(ctx.m || []), JSON.stringify(ctx.a || []));
            }
        }
        if (cols.includes('swipes')) db.exec('ALTER TABLE messages DROP COLUMN swipes');
        if (cols.includes('mem_ctx')) db.exec('ALTER TABLE messages DROP COLUMN mem_ctx');
    }],

    // arc_beats (#531): the '\n'-packed dated-summary list on
    // room_arcs.beats normalizes into a child table — one row per beat,
    // day/text split at the "YYYY-MM-DD: " prefix.
    ['arc-beats-table', () => {
        db.exec(`CREATE TABLE IF NOT EXISTS arc_beats (
            arc_beats_id_pk INTEGER PRIMARY KEY AUTOINCREMENT,
            room_arcs_id_fk INTEGER NOT NULL REFERENCES room_arcs(room_arcs_id_pk) ON DELETE CASCADE,
            day TEXT NOT NULL DEFAULT '',
            text TEXT NOT NULL
        )`);
        if (!colsOf('room_arcs').includes('beats')) return;
        const ins = db.prepare('INSERT INTO arc_beats (room_arcs_id_fk,day,text) VALUES (?,?,?)');
        for (const a of db.prepare("SELECT room_arcs_id_pk AS id, beats FROM room_arcs WHERE beats IS NOT NULL AND beats!=''").all())
            for (const line of a.beats.split('\n').filter(Boolean)) {
                const m = line.match(/^(\d{4}-\d{2}-\d{2}): (.*)$/s);
                ins.run(a.id, m?.[1] || '', m?.[2] ?? line);
            }
        db.exec('ALTER TABLE room_arcs DROP COLUMN beats');
    }],

    // tool_conns (#531): settings.tool_conns {name:[profileIds]} was a
    // JSON relation — no FK, dangling ids possible. Rows now, cascading
    // with their user and profile. Stale ids (profile gone) drop here.
    ['tool-conns-table', () => {
        db.exec(`CREATE TABLE IF NOT EXISTS tool_conns (
            users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
            tool_name TEXT NOT NULL,
            api_profiles_id_fk INTEGER NOT NULL REFERENCES api_profiles(api_profiles_id_pk) ON DELETE CASCADE,
            PRIMARY KEY (users_id_fk, tool_name, api_profiles_id_fk)
        )`);
        const rows = db.prepare(`SELECT users_id_pk AS uid, json_extract(settings,'$.tool_conns') AS m
            FROM users WHERE json_type(settings,'$.tool_conns')='object'`).all();
        if (!rows.length) return;
        const ins = db.prepare(`INSERT OR IGNORE INTO tool_conns (users_id_fk,tool_name,api_profiles_id_fk)
            SELECT ?,?,api_profiles_id_pk FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?`);
        for (const r of rows) {
            let m = {};
            try { m = JSON.parse(r.m || '{}'); } catch { /* malformed map — nothing to carry */ }
            for (const [name, ids] of Object.entries(m))
                if (Array.isArray(ids)) for (const id of ids) ins.run(r.uid, name, id, r.uid);
        }
        db.exec(`UPDATE users SET settings=json_remove(settings,'$.tool_conns') WHERE json_type(settings,'$.tool_conns')='object'`);
    }],

    // Dead columns + legacy creds (#531): supersedes_messages_id_fk never
    // held a value (pre-swipe remnant — only cascade NULL-writes ever
    // touched it); api_profiles.tools/is_vision went dormant when the
    // 'tool-conns' step inverted them into settings; mem_activity_detail
    // was superseded by the mem_act_* levels. The settings apiUrl/model/
    // key triple is the pre-profiles connection — activeProfile still
    // falls back to it, so a user whose only connection IS the triple
    // gets it imported as an active 'Default' profile before the strip.
    ['drop-dead-cols', () => {
        const drop = (t, c) => { if (colsOf(t).includes(c)) db.exec(`ALTER TABLE ${t} DROP COLUMN ${c}`); };
        drop('messages', 'supersedes_messages_id_fk');
        drop('api_profiles', 'tools');
        drop('api_profiles', 'is_vision');
        drop('mem_profiles', 'mem_activity_detail');
        for (const u of db.prepare(`SELECT users_id_pk AS uid, settings FROM users
            WHERE json_type(settings,'$.apiUrl') IS NOT NULL`).all()) {
            const s = JSON.parse(u.settings || '{}');
            if (!s.apiUrl) continue;
            const hasActive = db.prepare('SELECT 1 FROM api_profiles WHERE users_id_fk=? AND active=1').get(u.uid);
            if (!hasActive)
                db.prepare('INSERT INTO api_profiles (users_id_fk,name,api_url,model,key,active) VALUES (?,?,?,?,?,1)')
                    .run(u.uid, 'Default', s.apiUrl, s.model || '', s.key || '');
            db.prepare(`UPDATE users SET settings=json_remove(settings,'$.apiUrl','$.model','$.key') WHERE users_id_pk=?`).run(u.uid);
        }
    }],

    // Profile-scoped config onto api_profiles (#531 3NF): conn_sampling
    // and conn_chat were {profileId:{…}} maps — attributes OF the
    // profile, so they're columns on it; tool_direct [pids] and
    // img_worker pid were lists/pointers, now flags on the row —
    // a deleted connection takes its config with it instead of
    // dangling in settings.
    ['conn-attrs', () => {
        addCol('api_profiles', 'sampling', "TEXT NOT NULL DEFAULT '{}'");
        addCol('api_profiles', 'chat', "TEXT NOT NULL DEFAULT '{}'");
        addCol('api_profiles', 'tool_direct', 'INTEGER NOT NULL DEFAULT 0');
        addCol('api_profiles', 'img_worker', 'INTEGER NOT NULL DEFAULT 0');
        const setCol = (col, val, pid, uid) =>
            db.prepare(`UPDATE api_profiles SET ${col}=? WHERE api_profiles_id_pk=? AND users_id_fk=?`).run(val, pid, uid);
        for (const u of db.prepare('SELECT users_id_pk AS uid, settings FROM users').all()) {
            const s = JSON.parse(u.settings || '{}');
            for (const [key, col] of [['conn_sampling', 'sampling'], ['conn_chat', 'chat']]) {
                if (!s[key] || typeof s[key] !== 'object' || Array.isArray(s[key])) continue;
                for (const [pid, v] of Object.entries(s[key]))
                    if (v && typeof v === 'object' && Object.keys(v).length)
                        setCol(col, JSON.stringify(v), Number(pid), u.uid);
            }
            if (Array.isArray(s.tool_direct))
                for (const pid of s.tool_direct) setCol('tool_direct', 1, Number(pid), u.uid);
            if (s.img_worker) setCol('img_worker', 1, Number(s.img_worker), u.uid);
        }
        db.exec(`UPDATE users SET settings=json_remove(settings,
            '$.conn_sampling','$.conn_chat','$.tool_direct','$.img_worker')`);
    }],

    // search_backends (#531 3NF): the ordered [{name,url,key,spec}] list
    // in settings is a real entity table — order kept in `ord`.
    ['search-backends-table', () => {
        db.exec(`CREATE TABLE IF NOT EXISTS search_backends (
            users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
            ord INTEGER NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            url TEXT NOT NULL DEFAULT '',
            key TEXT NOT NULL DEFAULT '',
            spec TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (users_id_fk, ord)
        )`);
        const ins = db.prepare('INSERT OR REPLACE INTO search_backends (users_id_fk,ord,name,url,key,spec) VALUES (?,?,?,?,?,?)');
        for (const u of db.prepare(`SELECT users_id_pk AS uid, json_extract(settings,'$.search_backends') AS l
            FROM users WHERE json_type(settings,'$.search_backends')='array'`).all()) {
            let list = [];
            try { list = JSON.parse(u.l || '[]'); } catch { /* malformed — nothing to carry */ }
            list.forEach((b, i) => ins.run(u.uid, i, String(b?.name || ''), String(b?.url || ''),
                String(b?.key || ''), b?.spec ? JSON.stringify(b.spec) : ''));
        }
        db.exec(`UPDATE users SET settings=json_remove(settings,'$.search_backends')`);
    }],

    // tool_cfg (#531 3NF): {tool:{proc_profile_id,proc_prompt,proc_append}}
    // is a (user,tool)→config relation. proc_profile FK's SET NULL so a
    // deleted processor profile degrades the tool to raw output instead
    // of dangling.
    ['tool-cfg-table', () => {
        db.exec(`CREATE TABLE IF NOT EXISTS tool_cfg (
            users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
            tool_name TEXT NOT NULL,
            proc_api_profiles_id_fk INTEGER REFERENCES api_profiles(api_profiles_id_pk) ON DELETE SET NULL,
            proc_prompt TEXT NOT NULL DEFAULT '',
            proc_append INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (users_id_fk, tool_name)
        )`);
        const owns = db.prepare('SELECT 1 FROM api_profiles WHERE api_profiles_id_pk=? AND users_id_fk=?');
        const ins = db.prepare('INSERT OR REPLACE INTO tool_cfg (users_id_fk,tool_name,proc_api_profiles_id_fk,proc_prompt,proc_append) VALUES (?,?,?,?,?)');
        for (const u of db.prepare(`SELECT users_id_pk AS uid, json_extract(settings,'$.tool_cfg') AS m
            FROM users WHERE json_type(settings,'$.tool_cfg')='object'`).all()) {
            let map = {};
            try { map = JSON.parse(u.m || '{}'); } catch { /* malformed — nothing to carry */ }
            for (const [name, c] of Object.entries(map))
                if (c && typeof c === 'object')
                    ins.run(u.uid, name,
                        c.proc_profile_id && owns.get(c.proc_profile_id, u.uid) ? c.proc_profile_id : null,
                        String(c.proc_prompt || ''), c.proc_append ? 1 : 0);
        }
        db.exec(`UPDATE users SET settings=json_remove(settings,'$.tool_cfg')`);
    }],

    // tool_params (#531 3NF): {tool:[{name,type,required,description}]}
    // is (user,tool,param)→override rows. `ord` keeps the saved order.
    ['tool-params-table', () => {
        db.exec(`CREATE TABLE IF NOT EXISTS tool_params (
            users_id_fk INTEGER NOT NULL REFERENCES users(users_id_pk) ON DELETE CASCADE,
            tool_name TEXT NOT NULL,
            param_name TEXT NOT NULL,
            ord INTEGER NOT NULL DEFAULT 0,
            type TEXT NOT NULL DEFAULT 'string',
            required INTEGER NOT NULL DEFAULT 0,
            description TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (users_id_fk, tool_name, param_name)
        )`);
        const ins = db.prepare('INSERT OR REPLACE INTO tool_params (users_id_fk,tool_name,param_name,ord,type,required,description) VALUES (?,?,?,?,?,?,?)');
        for (const u of db.prepare(`SELECT users_id_pk AS uid, json_extract(settings,'$.tool_params') AS m
            FROM users WHERE json_type(settings,'$.tool_params')='object'`).all()) {
            let map = {};
            try { map = JSON.parse(u.m || '{}'); } catch { /* malformed — nothing to carry */ }
            for (const [tool, params] of Object.entries(map))
                if (Array.isArray(params))
                    params.forEach((p, i) => p?.name && ins.run(u.uid, tool, String(p.name), i,
                        String(p.type || 'string'), p.required ? 1 : 0, String(p.description || '')));
        }
        db.exec(`UPDATE users SET settings=json_remove(settings,'$.tool_params')`);
    }],

    // card_acp (#531 3NF): acp_command/acp_cwd/acp_perms are attributes of
    // the ACP-agent subtype — a card with a command dispatches to acpReply
    // and never reads its conn pin, so the three sparse columns become a
    // child table whose row presence is the discriminator. The pin left on
    // an agent card was already dead — clearing it makes the either/or
    // honest.
    ['card-acp-table', () => {
        db.exec(`CREATE TABLE IF NOT EXISTS card_acp (
            cards_id_fk INTEGER PRIMARY KEY REFERENCES cards(cards_id_pk) ON DELETE CASCADE,
            command TEXT NOT NULL,
            cwd TEXT NOT NULL DEFAULT '',
            perms TEXT NOT NULL DEFAULT 'ask'
        )`);
        // The acp_* read survives a folded replay only while the columns
        // exist — this same step drops them at the end.
        if (colsOf('cards').includes('acp_command'))
            db.exec(`INSERT INTO card_acp (cards_id_fk,command,cwd,perms)
                SELECT cards_id_pk, acp_command, IFNULL(acp_cwd,''), IFNULL(acp_perms,'ask')
                FROM cards WHERE IFNULL(acp_command,'') != ''`);
        db.exec(`UPDATE cards SET api_profiles_id_fk=NULL
            WHERE cards_id_pk IN (SELECT cards_id_fk FROM card_acp)`);
        for (const c of ['acp_command', 'acp_cwd', 'acp_perms'])
            if (colsOf('cards').includes(c)) db.exec(`ALTER TABLE cards DROP COLUMN ${c}`);
    }],
    // The emit-side master toggle is gone — a single checkbox muting every
    // room sharing a profile turned out to be a footgun (#479). Per-pass
    // 'off' is the mute; per-device sys toggles cover "don't show me".
    ['drop-mem-activity', () => {
        if (colsOf('mem_profiles').includes('mem_activity'))
            db.exec('ALTER TABLE mem_profiles DROP COLUMN mem_activity');
    }],
];

export function migrateSchema() {
    const done = new Set(db.prepare('SELECT name FROM schema_migrations').all().map(r => r.name));
    const mark = db.prepare('INSERT INTO schema_migrations (name) VALUES (?)');
    for (const [name, run] of MIGRATIONS) {
        if (done.has(name)) continue;
        db.exec('BEGIN');
        try { run(); mark.run(name); db.exec('COMMIT'); }
        catch (e) { db.exec('ROLLBACK'); throw e; }
        console.log(`[db] migrated: ${name}`);
    }
    // Prune ledger rows for steps no longer in the chain (squashed or from a
    // diverged branch) — what ran stays applied; the ledger just reflects the
    // current chain so `SELECT name FROM schema_migrations` reads true.
    const stale = db.prepare(`SELECT name FROM schema_migrations
        WHERE name NOT IN (${MIGRATIONS.map(() => '?').join(',')})`)
        .all(...MIGRATIONS.map(([n]) => n));
    if (stale.length) {
        const del = db.prepare('DELETE FROM schema_migrations WHERE name=?');
        for (const r of stale) del.run(r.name);
        console.log(`[db] pruned ${stale.length} stale migration row(s)`);
    }
}

// Deterministic identicon avatar for a card — files land in data/cards and
// the column stores the api-facing path, same shape as an uploaded avatar.
function seedAvatar(cardId, name) {
    const file = `cards/${cardId}.png`;
    fs.mkdirSync(path.join(DATA_DIR, 'cards'), { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, file), identiconPng(`${name}:${cardId}`));
    db.prepare('UPDATE cards SET avatar=? WHERE cards_id_pk=?').run(file, cardId);
}

export function seed() {
    // Test users — every account gets membership in room 1.
    const room = db.prepare('SELECT rooms_id_pk AS id FROM rooms ORDER BY rooms_id_pk LIMIT 1').get()?.id
        || db.prepare(`INSERT INTO rooms (name,mem_profiles_id_fk) VALUES ('The House',(SELECT mem_profiles_id_pk FROM mem_profiles ORDER BY mem_profiles_id_pk LIMIT 1))`).run().lastInsertRowid;
    for (const h of ['admin', 'alice', 'bob', 'carol']) {
        if (!db.prepare('SELECT users_id_pk AS id FROM users WHERE handle=?').get(h))
            createUser(h, 'changeme');
    }
    // The seeded room needs an owner or nobody can touch its settings.
    db.prepare('UPDATE rooms SET owner_users_id_fk=(SELECT users_id_pk FROM users ORDER BY users_id_pk LIMIT 1) WHERE owner_users_id_fk IS NULL').run();
    // Only auto-join the test users on a fresh install (no humans anywhere).
    const memberFor = (uid, handle) => {
        let pc = personaCard(uid)?.cards_id_pk;
        if (!pc) {
            pc = db.prepare('INSERT INTO cards (owner_users_id_fk,name,is_persona) VALUES (?,?,1)').run(uid, handle).lastInsertRowid;
            seedAvatar(pc, handle);
        }
        return pc;
    };
    if (!db.prepare('SELECT 1 FROM room_members LIMIT 1').get()) {
        for (const h of ['admin', 'alice', 'bob', 'carol']) {
            const uid = db.prepare('SELECT users_id_pk AS id FROM users WHERE handle=?').get(h).id;
            db.prepare('INSERT OR IGNORE INTO room_members (rooms_id_fk,cards_id_fk) VALUES (?,?)')
                .run(room, memberFor(uid, h));
        }
    }
    if (db.prepare('SELECT COUNT(*) c FROM messages').get().c) return;
    // Every room must follow a memory profile — ensure one exists and assign it.
    if (!db.prepare('SELECT 1 FROM mem_profiles LIMIT 1').get()) {
        const uid = db.prepare('SELECT users_id_pk AS id FROM users ORDER BY users_id_pk LIMIT 1').get()?.id;
        if (uid) db.prepare("INSERT INTO mem_profiles (users_id_fk,name,mem_unified,mem_prune_messages) VALUES (?,'Default',1,50)").run(uid);
    }
    db.prepare('UPDATE rooms SET mem_profiles_id_fk=(SELECT mem_profiles_id_pk FROM mem_profiles ORDER BY mem_profiles_id_pk LIMIT 1) WHERE mem_profiles_id_fk IS NULL OR mem_profiles_id_fk=0').run();
    const mptest = db.prepare('SELECT users_id_pk AS id FROM users WHERE handle=?').get('mptest')?.id;
    if (mptest) db.prepare('INSERT OR IGNORE INTO room_members (rooms_id_fk,cards_id_fk) VALUES (?,?)')
        .run(room, memberFor(mptest, 'mptest'));
    seedExamples(room);
    console.log('[db] users + room ensured');
}

// First-run example content: a demo character in the shared room, a small
// lorebook linked to it, a few memories in each scope, and a short welcome
// exchange — so a fresh install isn't a blank page. One-shot via a `meta`
// flag: pieces the user deletes are never resurrected. Skipped entirely on
// installs that already hold user-created cards or lorebooks, so upgrading
// an existing database doesn't get demo content injected.
function seedExamples(room) {
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get('examples_seeded')) return;
    const flag = db.prepare('INSERT INTO meta (key,value) VALUES (?,?)');
    if (db.prepare('SELECT 1 FROM cards WHERE IFNULL(is_persona,0)=0 LIMIT 1').get()
        || db.prepare('SELECT 1 FROM world_books LIMIT 1').get()) {
        flag.run('examples_seeded', '0');
        return;
    }
    const uid = db.prepare('SELECT users_id_pk AS id FROM users ORDER BY users_id_pk LIMIT 1').get()?.id;
    if (!uid) { flag.run('examples_seeded', '0'); return; }

    const wren = db.prepare(`INSERT INTO cards (owner_users_id_fk,name,description,personality,scenario,first_message,mes_example,tags,creator)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(uid, 'Wren',
        "Wren is the caretaker of The House — a quiet, attentive figure who keeps the place running. She appears when she's needed: refills the kettle, fixes the draughty window, leaves notes on the kitchen board. She speaks plainly, with dry warmth, and knows every creak in the floorboards.",
        "Calm, observant, dry humour. Helpful without fussing. Notices the small things about people and remembers them.",
        "The House is a shared living space where its residents come and go. Wren keeps it — nobody remembers hiring her, but the plants are always watered.",
        "The kettle had just boiled when you walked in. Wren set down a second cup without being asked. \"You look like you've had a day. Sit — the armchair by the window's the good one.\"",
        "<START>\n{{user}}: Do you ever sleep, Wren?\n{{char}}: \"The House sleeps. I keep it.\" She folds a tea towel with surgical precision. \"But if it makes you feel better, I'll close my eyes on Tuesdays.\"\n<START>\n{{user}}: What's behind the locked door upstairs?\n{{char}}: \"Storage.\" A pause that lands exactly one beat too long. \"And the previous caretaker's dignity.\"",
        '["demo"]', 'seed').lastInsertRowid;
    seedAvatar(wren, 'wren');
    db.prepare('INSERT OR IGNORE INTO room_members (rooms_id_fk,cards_id_fk) VALUES (?,?)').run(room, wren);

    const book = db.prepare('INSERT INTO world_books (owner_users_id_fk,name) VALUES (?,?)')
        .run(uid, 'The House').lastInsertRowid;
    const ins = db.prepare('INSERT INTO world_entries (comment,content,constant,enabled,ord) VALUES (?,?,?,?,?)');
    const link = db.prepare('INSERT INTO book_entries (world_books_id_fk,world_entries_id_fk) VALUES (?,?)');
    const ik = db.prepare('INSERT OR IGNORE INTO world_entry_keys (world_entries_id_fk,word,kind) VALUES (?,?,?)');
    for (const e of [
        { comment: 'Wren (always in context)', content: "Wren has been the caretaker of The House for as long as anyone can remember.", constant: 1, keys: [] },
        { comment: 'About The House', content: "The House is a three-storey Edwardian terrace that somehow always has enough rooms. It creaks, it leaks heat, and it is loved.", keys: ['house'] },
        { comment: 'The kitchen', content: "The kitchen is the heart of The House — a long wooden table, a kettle that never quite stops steaming, and a pinboard of notes and bills.", keys: ['kitchen', 'kettle', 'tea'] },
        { comment: 'The garden', content: "Out back is a walled garden gone slightly feral — lavender, a leaning apple tree, and a greenhouse where Wren keeps seedlings.", keys: ['garden', 'greenhouse', 'apple'] },
    ]) {
        const eid = ins.run(e.comment, e.content, e.constant ? 1 : 0, 1, 0).lastInsertRowid;
        for (const w of e.keys) ik.run(eid, w, 'primary');
        link.run(book, eid);
    }
    db.prepare('INSERT INTO room_books (rooms_id_fk,world_books_id_fk) VALUES (?,?)').run(room, book);

    const mem = (content, type, origin, triggers, cardId) => {
        const id = db.prepare('INSERT INTO memories (content,type,origin) VALUES (?,?,?)')
            .run(content, type, origin).lastInsertRowid;
        const insTrig = db.prepare('INSERT OR IGNORE INTO memory_triggers (memories_id_fk,word) VALUES (?,?)');
        for (const w of (triggers || '').split(',')) { const word = w.trim().toLowerCase(); if (word) insTrig.run(id, word); }
        db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)').run(room, id);
        if (cardId) db.prepare('INSERT INTO memory_cards (memories_id_fk,cards_id_fk) VALUES (?,?)').run(id, cardId);
        return id;
    };
    mem('The House has a leaning apple tree in the back garden.', 'fact', 'user', 'garden, apple', 0);
    mem('Residents take their tea strong — Wren keeps biscuits in the blue tin.', 'preference', 'user', 'tea, biscuits', 0);
    mem('Wren once fixed the upstairs window during a storm without being asked.', 'event', 'user', 'window, storm', wren);
    mem('Wren considers everyone under the roof hers to look after.', 'relationship', 'smart', 'wren, caretaker', 0);

    // Consolidation sample: the same beat retold three ways with fully
    // paraphrased trigger vocab (the case the lexical scorer can't catch).
    // The two older tellings sit superseded under the newest — `history ▸`
    // on the card shows the chain a dedupe sweep or drag-link would make.
    const mTin1 = mem('Wren set the blue tin back on the counter after tea.', 'event', 'smart', 'wren, tin, counter', 0);
    const mTin2 = mem('She moved it again — tin went from counter to windowsill.', 'event', 'smart', 'moved, windowsill', 0);
    const mTin3 = mem('The tin ended up on the sill by the end of the evening.', 'event', 'smart', 'sill, evening', 0);
    db.prepare('UPDATE memories SET superseded_by_memories_id_fk=? WHERE memories_id_pk=?').run(mTin2, mTin1);
    db.prepare('UPDATE memories SET superseded_by_memories_id_fk=? WHERE memories_id_pk=?').run(mTin3, mTin2);
    // A pruned dead-end: retired with no successor (self-tombstone) — shows
    // in the Retracted accordion as cap/dormancy output rather than merge.
    db.prepare('UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk WHERE memories_id_pk=?')
        .run(mem('Someone left a muddy boot by the back door.', 'event', 'smart', 'boot, mud', 0));
    // Fired-watermark variety for the cards' `fired …` / `never fired` meta.
    db.prepare("UPDATE memories SET last_fired_messages_id_fk=1, last_fired_at=datetime('now') WHERE memories_id_pk=?")
        .run(mTin3);

    // Scene-state sample — subject→state rows keyed exactly like the state
    // pass writes them (state_key is the diff handle).
    const insTrig = db.prepare('INSERT OR IGNORE INTO memory_triggers (memories_id_fk,word) VALUES (?,?)');
    const state = (key, val) => {
        const id = db.prepare("INSERT INTO memories (content,type,origin,state_key) VALUES (?, 'state', 'smart', ?)")
            .run(`${key} — ${val}`, key).lastInsertRowid;
        db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)').run(room, id);
        return id;
    };
    state('Wren', 'in the kitchen, refilling the kettle');
    state('the blue tin', 'on the counter, half full');
    // History samples: the window's earlier state sits superseded under the
    // current row (the chain the diff would have written); 'the storm' is a
    // retracted tombstone (superseded_by self — dropped, no successor).
    const winOld = state('the upstairs window', 'cracked open, draughty');
    const winNew = state('the upstairs window', 'repaired, no longer draughty');
    db.prepare('UPDATE memories SET superseded_by_memories_id_fk=? WHERE memories_id_pk=?').run(winNew, winOld);
    db.prepare('UPDATE memories SET superseded_by_memories_id_fk=memories_id_pk WHERE memories_id_pk=?')
        .run(state('the storm', 'rattling the shutters'));
    state('the locked door', 'still locked');

    // Story threads: one open manual arc, one resolved smart arc with a
    // folded detail memory — it stays quiet until its trigger re-evokes the
    // chapter under "Earlier events:".
    const iarc = db.prepare("INSERT INTO room_arcs (rooms_id_fk,title,summary,status,origin) VALUES (?,?,?,?,?)");
    iarc.run(room, 'The greenhouse pane', 'A pane cracked in the last storm; taped for now but needs replacing before frost.', 'open', 'user');
    const closedArc = iarc.run(room, 'The missing biscuit tin', 'The blue tin vanished for a day — found under the settle behind a stack of blankets.', 'resolved', 'smart').lastInsertRowid;
    const folded = db.prepare("INSERT INTO memories (content,type,origin,room_arcs_id_fk) VALUES (?, 'event', 'smart', ?)")
        .run('The blue tin was found under the settle, biscuits intact.', closedArc).lastInsertRowid;
    insTrig.run(folded, 'tin');
    db.prepare('INSERT INTO room_memories (rooms_id_fk,memories_id_fk) VALUES (?,?)').run(room, folded);

    const imsg = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys,stype) VALUES (?,?,?,?,?)');
    imsg.run(room, null, 'Welcome to BOLLOCKS — this is a seeded example chat. Set up an API connection on the Connections settings tab, then say something and Wren will answer.', 1, 'sys');
    imsg.run(room, wren, "The kettle had just boiled when you walked in. Wren set down a second cup without being asked. \"You look like you've had a day. Sit — the armchair by the window's the good one.\"", 0, null);

    flag.run('examples_seeded', '1');
    console.log('[db] seeded example content (Wren, lorebook, memories)');
}
