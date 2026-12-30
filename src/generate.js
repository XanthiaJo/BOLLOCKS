import { db, activeProfile, MSG_SQL } from './db.js';
import { llmFetch, logPrompt, tok } from './lib/llm.js';
import { toolsFor, runTool, toolCatalog, toolDefsFor } from './lib/tools.js';
import { describeImage, pendingDescribes } from './lib/vision.js';
import { PROMPT_BLOCKS, memProfileFor } from './lib/memprompts.js';
import { push } from './lib/sse.js';
import { refreshStaleState } from './lib/memstate.js';
import { requestSampling } from './lib/sampling.js';
import { chatBudget } from './lib/chatbudget.js';
import { toolMaxHops, toolSystemPrompt, TOOL_USE_DEFAULT, TOOL_USE_DIRECT, isToolDirect } from './lib/toolcfg.js';
import { acpReply } from './lib/acp.js';

// Latest prompt composition per room — exposed for the chat sidebar.
export const genStats = {};

// The fixed post-history instruction every reply prompt ends on — the
// card's post_history_instructions field appends after it when set.
export const REPLY_INSTRUCTIONS = name =>
    `You are ${name} and ONLY ${name} — an NPC in a shared roleplay. ` +
    `The other characters listed are separate people speaking for themselves; ` +
    `do NOT speak for them or imitate them. ` +
    `Note who each message is addressed to — 'you' usually means the previous addressee, not ${name}; ` +
    `when a line is meant for someone else a bystander's comment fits better than a personal reaction. ` +
    `The human player leads the conversation — follow their latest line; ` +
    `when they change the subject go with them instead of pulling the chat back to an earlier thread. ` +
    `Write ONLY ${name}'s next message.`;

/**
 * Server-side generation — the server owns the prompt AND the API call.
 * Prompt = card description (system) + recent messages (context). The API
 * config lives in the room owner's settings (user.settings JSON:
 * { apiUrl, model, key }) — read from DB, never reaches clients.
 */
// The reply-context pin for a fresh generation — the memory/arc ids the
// gen out-param collected during assembly. Stored per-message (mem_ctx)
// and per-variant (m/a): "what did it see" stays answerable after
// prompt_logs' 500-row cap rolls past.
export const memCtxJson = g => (g?.memIds?.length || g?.arcIds?.length)
    ? JSON.stringify({ m: g.memIds || [], a: g.arcIds || [] }) : null;

// `gen` is an optional out-param: {sysIds: []} collects the rowids of the
// sys lines this pass posts (tool echoes, thinking, couldn't-reply) so a
// regen caller can fold them into the new swipe variant's payload.
export async function generateReply(roomId, card, beforeId, nudge, followLastSay = true, gen) {
    // ACP agent cards: generation is a turn on the card's live agent
    // session — no connection lookup, no prompt assembly (lib/acp.js).
    if (card.acp_command) return acpReply(roomId, card, beforeId);
    // Card's own profile wins; otherwise the card owner's active profile.
    // Everyone is responsible for their own API keys — never the room owner's.
    const p = card.api_profiles_id_fk
        ? db.prepare('SELECT *, api_profiles_id_pk AS id FROM api_profiles WHERE api_profiles_id_pk=?').get(card.api_profiles_id_fk)
        : null;
    const conn = p ? { ...p, apiUrl: p.api_url } : activeProfile(card.owner_users_id_fk);
    if (!conn?.apiUrl) throw new Error('no API connection configured — set one on the Connection page');
    // Chat-specific budgets for this connection (users.settings.conn_chat) —
    // what a reply may ask for; the connection's Token ceilings still clamp
    // the final request in llmFetch.
    const chatB = chatBudget(conn.users_id_fk, conn.id);

    // A say with an image fires its describe eagerly but doesn't block —
    // the caption lands as its own sys line, so a reply triggered by that
    // same say must wait for it or history reads a bare [image] marker.
    await pendingDescribes(roomId);
    // `beforeId` bounds history for swipe regeneration: the reply being
    // replaced (and everything after it) must not appear in the prompt.
    // for_users_id_fk lines are human-only (catch-up recaps) — the AI
    // never sees another member's meta messages.
    // When this connection has the `history` tool bound, tool sys lines
    // only need one reply cycle in-context — once a real message follows
    // one it drops out, re-fetchable via `history` (#345). The predicate
    // mirrors MSG_SQL's stype='tool' CASE: sys>0, ' → ' text, minus the
    // image/memory/catch-up prefixes, and not sys=2 (dice/rulings stay).
    const canRecall = toolDefsFor(conn).some(d => d.name === 'history');
    // A regen must also not see the reply's OWN tool echoes — the
    // 'Card → tool → result' sys lines its original generation emitted
    // (they sit between the previous real message and the reply). They
    // are outputs of the call being replaced, not inputs: left in, the
    // model reads the stale result as a chat line and answers without
    // re-calling, or mimics the echo as text. Other sys lines (user
    // /tool calls, captions, dice, mem activity) were real context and
    // stay. (canRecall already drops them — the reply follows them —
    // so this clause only adds coverage when history isn't bound.)
    const echoPat = String(card.name).replace(/[\\%_]/g, c => '\\' + c) + ' → %';
    const history = db.prepare(
        MSG_SQL + ` WHERE m.rooms_id_fk=? AND m.for_users_id_fk IS NULL ${beforeId ? `AND m.messages_id_pk<?
            AND NOT (IFNULL(m.sys,0)>0 AND m.text LIKE ? ESCAPE '\\' AND m.messages_id_pk >
                COALESCE((SELECT MAX(p.messages_id_pk) FROM messages p
                    WHERE p.rooms_id_fk=m.rooms_id_fk AND p.messages_id_pk<?
                    AND IFNULL(p.sys,0)=0 AND p.cards_id_fk IS NOT NULL), 0))` : ''}
        ${canRecall ? `AND NOT (
            (m.sys>0 OR m.cards_id_fk IS NULL) AND m.sys!=2
            AND m.text LIKE '% → %'
            AND m.text NOT LIKE 'Catch-up for%'
            AND m.text NOT LIKE 'image →%'
            AND m.text NOT LIKE 'memory →%'
            AND EXISTS (SELECT 1 FROM messages n WHERE n.rooms_id_fk=m.rooms_id_fk
                AND n.messages_id_pk>m.messages_id_pk
                AND n.for_users_id_fk IS NULL
                AND n.sys=0 AND n.cards_id_fk IS NOT NULL)
        )` : ''}
        ORDER BY m.messages_id_pk  DESC LIMIT 30`
    ).all(roomId, ...(beforeId ? [beforeId, echoPat, beforeId] : [])).reverse();
    // Chat images are caption-only: every image gets one describe call
    // paid by the UPLOADER's bound vision connection (posted as a sys
    // line), and models see text — direct image_url attach is a
    // future feature.
    for (const m of history) {
        if (!m.image || m.image_desc) continue;
        m.image_desc = (await describeImage(m, roomId).catch(() => null)) || null;
    }
    // History line text — a successful describe echoes into the room as
    // its own sys line, so the marker stays bare [image]; image_desc is
    // only the cache that stops a second describe call.
    const imgNote = m => m.image ? ' [image]' : '';
    const msgText = m => `${m.name}: ${m.text}${imgNote(m)}`;
    const lastSpeaker = [...history].reverse().find(m => m.kind === 'say')?.name || 'the user';

    // {{char}}/{{user}} macro substitution — ST cards are full of them.
    const sub = s => (s || '')
        .replace(/\{\{char\}\}/gi, card.name)
        .replace(/\{\{user\}\}/gi, lastSpeaker)
        .replace(/<user>/gi, lastSpeaker)
        .replace(/<USER>/gi, lastSpeaker);
    for (const k of ['description', 'personality', 'scenario', 'mes_example', 'first_message',
        'system_prompt', 'post_history_instructions'])
        card[k] = sub(card[k]);

    // Other characters in the scene — ST injects member context so NPCs
    // know who's present. Descriptions only; no full cards. Persona
    // members are tagged as the human player — speaker lines like
    // "Karima: …" resolve to a person, not an unnamed voice.
    const others = db.prepare(`SELECT c.name, c.description, IFNULL(c.is_persona,0) pers, u.handle
        FROM room_members rm JOIN cards c ON c.cards_id_pk=rm.cards_id_fk
        JOIN users u ON u.users_id_pk=c.owner_users_id_fk
        WHERE rm.rooms_id_fk=? AND c.cards_id_pk!=?`)
        .all(roomId, card.id);

    // Trigger matching: whole-word (with an optional plural s) — substring
    // hits like "king" in "making" don't fire, "kings" does. World entries
    // scan the full haystack (history + card fields); memory triggers scan
    // message content only (chatText) — see below.
    const wordHit = (hay, w) =>
        new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 's?\\b').test(hay);
    // Keyword-triggered world entries: constant entries always in; keyed
    // entries fire when a key appears in recent chat or the card's fields.
    let cardNicks = [];
    try { cardNicks = JSON.parse(card.nicknames || '[]'); } catch { /* malformed nickname list */ }
    const scanText = (history.map(m => `${m.name} ${m.text}`).join('\n')
        + ' ' + (card.name || '') + ' ' + (card.description || '') + ' ' + cardNicks.join(' ')).toLowerCase();
    // Memory triggers scan message CONTENT only, and only the RECENT
    // tail — names in the speaker prefix and the replying card's own
    // sheet are ambient hits on every reply, and a topic nobody has
    // touched in ~10 lines is dead: memories keyed to it should stop
    // injecting instead of helping the model circle back to it.
    const TRIGGER_WINDOW = 10;
    const chatText = history.slice(-TRIGGER_WINDOW).map(m => m.text).join('\n').toLowerCase();
    const world = db.prepare(`SELECT e.* FROM world_entries e
        JOIN book_entries be ON be.world_entries_id_fk=e.world_entries_id_pk
        JOIN room_books rb ON rb.world_books_id_fk=be.world_books_id_fk
        WHERE rb.rooms_id_fk=? AND e.enabled=1 ORDER BY e.ord,e.world_entries_id_pk`).all(roomId)
        .filter(e => {
            if (e.constant) return true;
            const rows = db.prepare('SELECT word,kind FROM world_entry_keys WHERE world_entries_id_fk=?').all(e.world_entries_id_pk);
            const prim = rows.filter(r => r.kind==='primary').map(r => r.word);
            const sec = rows.filter(r => r.kind==='secondary').map(r => r.word);
            return prim.some(k => k && wordHit(scanText, k.toLowerCase()))
                && sec.every(k => !k || wordHit(scanText, k.toLowerCase()));
        });
    const worldText = world.length
        ? 'World info:\n' + world.map(e => e.content).join('\n\n')
        : null;

    // Long-term memories: shared room facts + this character's own.
    // Capped at the injection token budget (chars/4 estimate); a room may
    // follow a memory profile, which overrides the per-chat mem_* settings.
    const room = db.prepare('SELECT *, rooms_id_pk AS id FROM rooms WHERE rooms_id_pk=?').get(roomId);
    const mem = memProfileFor(room);
    const budget = mem?.mem_budget ?? 800;
    const refreshN = mem?.mem_refresh || 1;
    const refreshKey = room?.mem_refresh_count || 0;
    const injectMem = refreshN <= 1 || refreshKey % refreshN === 0;
    const cap = (rows, max, acc = 0) => { let used = acc; return rows.filter(r => (used += tok(r.content)) <= max); };
    // A memory needs min(2, its keyword count) DISTINCT trigger hits in
    // message content: one-word triggers fire on their word, but a lone
    // ambient hit ("bed", "sudo") can't resurrect a multi-keyword memory.
    const trigWords = r => String(r.triggers || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    const hits = r => (r._h ??= trigWords(r).filter(t => wordHit(chatText, t)).length);
    const active = r => recentIds.has(r.id) || !r.triggers || hits(r) >= Math.min(2, trigWords(r).length);
    // Under budget pressure, highest-hit then newest wins — previously the
    // cap kept OLDEST, so month-old ambient memories outlived fresh ones.
    const pick = (rows, max, acc = 0) => {
        let used = acc;
        const keep = new Set();
        for (const r of [...rows].sort((a, b) => hits(b) - hits(a) || b.id - a.id))
            if ((used += tok(r.content)) <= max) keep.add(r.id);
        return rows.filter(r => keep.has(r.id)); // display stays chronological
    };
    const TRIG_SQL = `(SELECT GROUP_CONCAT(mt.word,',') FROM memory_triggers mt WHERE mt.memories_id_fk=m.memories_id_pk) AS triggers`;
    const HAS_TRIG = `EXISTS (SELECT 1 FROM memory_triggers mt WHERE mt.memories_id_fk=m.memories_id_pk)`;
    const NO_TRIG = `NOT ${HAS_TRIG}`;
    const LIVE = `m.superseded_by_memories_id_fk IS NULL`; // retracted rows never inject
    // Recency grace: the newest mem_recent triggered memories inject even
    // when nothing in the last 10 lines names them — "what just happened"
    // is always in reach. Each ages out of the window as fresher rows land;
    // beyond it, trigger-gating keeps old stuff quiet. (state rows have
    // their own always-on block; canon needs no grace.)
    const recentIds = new Set(
        (mem?.mem_recent ?? 0) > 0
            ? db.prepare(`SELECT m.memories_id_pk AS id FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
                WHERE rm.rooms_id_fk=? AND m.room_arcs_id_fk IS NULL AND m.type!='state' AND ${HAS_TRIG} AND ${LIVE}
                ORDER BY m.memories_id_pk DESC LIMIT ?`).all(roomId, mem.mem_recent).map(r => r.id)
            : []);
    // Event bullets carry their created stamp — an event is a past truth,
    // and undated tellings read as contradictory claims about the present.
    const stamp = m => m.type === 'event' && m.created ? `(${m.created.slice(0, 16)}) ` : '';
    const roomMemsSel = db.prepare(`SELECT m.memories_id_pk AS id, m.content, m.type, m.created,${TRIG_SQL} FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk WHERE rm.rooms_id_fk=? AND m.room_arcs_id_fk IS NULL AND ${HAS_TRIG} AND ${LIVE} AND NOT EXISTS (SELECT 1 FROM memory_cards mc WHERE mc.memories_id_fk=m.memories_id_pk) ORDER BY m.memories_id_pk DESC`).all(roomId).reverse().filter(active);
    const roomMems = pick(roomMemsSel, budget, 0);
    const memsSel = db.prepare(`SELECT m.memories_id_pk AS id, m.content, m.type, m.created,${TRIG_SQL} FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk JOIN memory_cards mc ON mc.memories_id_fk=m.memories_id_pk WHERE rm.rooms_id_fk=? AND m.room_arcs_id_fk IS NULL AND mc.cards_id_fk=? AND ${HAS_TRIG} AND ${LIVE} ORDER BY m.memories_id_pk DESC`)
        .all(roomId, card.id).reverse().filter(active);
    const mems = pick(memsSel, budget, roomMems.reduce((a, r) => a + tok(r.content), 0));

    // Canon: memories with no trigger keywords are always-true — injected
    // every generation, bypassing the refresh counter, capped by their own
    // budget. Shared canon + this card's canon both apply.
    const canonRows = cap(db.prepare(`SELECT m.memories_id_pk AS id, m.content, m.type, m.created FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.room_arcs_id_fk IS NULL AND m.type!='state' AND ${LIVE} AND ${NO_TRIG} AND (NOT EXISTS (SELECT 1 FROM memory_cards mc WHERE mc.memories_id_fk=m.memories_id_pk)
            OR EXISTS (SELECT 1 FROM memory_cards mc WHERE mc.memories_id_fk=m.memories_id_pk AND mc.cards_id_fk=?))
        ORDER BY m.memories_id_pk`).all(roomId, card.id), mem?.mem_canon_budget ?? 800);
    const canonText = canonRows.length ? 'Canon:\n' + canonRows.map(m => `- ${stamp(m)}${m.content}`).join('\n') : null;

    // Open story arcs: tracked threads the AI should keep advancing. The
    // headline is the latest note; prior advance notes ride as dated
    // sub-lines — the beats timeline (#145) keeps a long thread's
    // development instead of losing it to each summary overwrite.
    const arcRows = cap(db.prepare(`SELECT room_arcs_id_pk AS id, title || CASE WHEN summary!='' THEN ' — ' || summary ELSE '' END AS content, beats
        FROM room_arcs WHERE rooms_id_fk=? AND status='open' ORDER BY updated`).all(roomId)
        .map(a => ({ id: a.id, content: a.content + (a.beats ? '\n' + a.beats.split('\n').filter(Boolean).map(b => `  - ${b}`).join('\n') : '') })),
        mem?.mem_arc_budget ?? 700);
    // Closed arcs are consolidated chapters: the headline injects when a
    // title word reappears in context OR a folded memory's trigger fires —
    // the detail pulls its chapter back up, and any matching details ride
    // under the headline as indented sub-lines.
    const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'at', 'to', 'for', 'my', 'his', 'her', 'our']);
    const folded = db.prepare(`SELECT m.memories_id_pk AS id, m.content, m.type, m.created, m.room_arcs_id_fk AS arcId,${TRIG_SQL}
        FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.room_arcs_id_fk IS NOT NULL AND ${LIVE}`).all(roomId);
    const hitKids = folded.filter(active).reduce((m, c) => ((m[c.arcId] ||= []).push(c), m), {});
    const pastArcs = cap(db.prepare(`SELECT room_arcs_id_pk AS id, title, summary FROM room_arcs
        WHERE rooms_id_fk=? AND status!='open' AND summary!='' ORDER BY updated DESC`).all(roomId)
        .filter(a => hitKids[a.id]?.length
            || a.title.toLowerCase().split(/[^a-z0-9']+/).filter(w => w.length > 2 && !STOP.has(w)).some(w => wordHit(chatText, w)))
        .map(a => ({ id: a.id, content: `- ${a.title} — ${a.summary}`
            + (hitKids[a.id] || []).map(c => `\n  - ${stamp(c)}${c.content}`).join('') })),
        mem?.mem_arc_budget ?? 700);
    const arcText = (arcRows.length || pastArcs.length)
        ? (arcRows.length ? 'Open threads:\n' + arcRows.map(a => '- ' + a.content).join('\n') : '')
            + (pastArcs.length ? (arcRows.length ? '\n\n' : '') + 'Earlier events:\n' + pastArcs.map(a => a.content).join('\n') : '')
        : null;

    // Scene state: the latest "what is true right now" snapshot — locations,
    // held objects, ongoing conditions. Always injected when present (it is
    // by definition relevant), never trigger-gated, own token budget. The
    // as-of stamp tells the model how old the sample is — sampled state,
    // not a truth claim. Gap recovery: if the room slept and woke, the
    // snapshot predates the new epoch — refresh it before reading it.
    await refreshStaleState(roomId);
    const sceneRows = cap(db.prepare(`SELECT m.memories_id_pk AS id, m.content, m.created FROM memories m JOIN room_memories rm ON rm.memories_id_fk=m.memories_id_pk
        WHERE rm.rooms_id_fk=? AND m.type='state' AND m.room_arcs_id_fk IS NULL AND ${LIVE} ORDER BY m.memories_id_pk`).all(roomId),
        mem?.mem_state_budget ?? 400);
    const newestAt = sceneRows.map(r => r.created).sort().at(-1) || '';
    const stAt = Date.parse(newestAt.replace(' ', 'T') + 'Z');
    let sceneAge = 'just now';
    if (Number.isFinite(stAt))
        for (const [ms, unit] of [[864e5, 'day'], [36e5, 'hour'], [6e4, 'minute']])
            if (Date.now() - stAt >= ms) { const n = Math.round((Date.now() - stAt) / ms); sceneAge = `~${n} ${unit}${n === 1 ? '' : 's'} ago`; break; }
    const sceneText = sceneRows.length
        ? `Scene (as of ${newestAt.slice(0, 16)}, ${sceneAge} — sampled state, may be stale; the live chat wins):\n` + sceneRows.map(m => '- ' + m.content).join('\n')
        : null;

    // Dormancy bookkeeping: a memory counts as fired only when it actually
    // reached the prompt — post-budget rows that never make the cut are
    // exactly what the dormancy sweep retires. Canon/state are exempt from
    // pruning so they aren't tracked.
    const firedIds = [...(injectMem ? [...roomMems, ...mems] : []),
        ...pastArcs.flatMap(a => hitKids[a.id] || [])].map(r => r.id);
    if (firedIds.length) {
        const wm = db.prepare('SELECT MAX(messages_id_pk) AS m FROM messages WHERE rooms_id_fk=?').get(roomId).m || 0;
        db.prepare(`UPDATE memories SET last_fired_messages_id_fk=?, last_fired_at=datetime('now')
            WHERE memories_id_pk IN (${firedIds.map(() => '?').join(',')})`).run(wm, ...firedIds);
    }
    // Reply-context pin: every memory/arc row that made this prompt —
    // callers store it on the reply (mem_ctx) and each swipe variant
    // (m/a) so "what did the model see" survives prompt_logs' cap.
    if (gen) {
        gen.memIds = [...(injectMem ? [...roomMems, ...mems] : []),
            ...canonRows, ...sceneRows, ...pastArcs.flatMap(a => hitKids[a.id] || [])].map(r => r.id);
        gen.arcIds = [...arcRows, ...pastArcs].map(r => r.id);
    }

    const memText = (injectMem && (roomMems.length || mems.length))
        ? (mem?.mem_unified
            ? ['Memories:\n' + [...roomMems.map(m => `- ${stamp(m)}${m.content}`), ...mems.map(m => `- ${stamp(m)}${m.content}`)].join('\n')].join('')
            : [
                roomMems.length && 'What happened here:\n' + roomMems.map(m => `- ${stamp(m)}${m.content}`).join('\n'),
                mems.length && `Things ${card.name} remembers:\n` + mems.map(m => `- ${stamp(m)}${m.content}`).join('\n'),
            ].filter(Boolean).join('\n\n'))
            + '\n(These are recalled notes and can be wrong — if anyone corrects one in chat, believe the correction and drop the old version. They are background facts, not conversation topics — never mention or answer from one unless it bears directly on what was just said.)'
        : null;

    // Prompt sections assemble in PROMPT_BLOCKS order — stable -> volatile for
    // prefix caching: card sheet fields and the member roster rarely change;
    // keyword-triggered world entries and freshly-extracted memories change
    // often, so they go last. Anything after a changed block re-bills, so
    // volatility decides position. A profile's mem_prompt_order overrides.
    // Bound recall tools decide whether the prompt is the whole of what
    // the card can know — naming an unbound one would sell a dead tool.
    const toolCat = toolCatalog(conn);
    const recallTools = ['memory_search', 'history'].filter(n => toolCat.some(t => t.name === n));
    const blocks = {
        main: card.system_prompt || `You are ${card.name}.`,
        description: card.description && `Description:\n${card.description}`,
        personality: card.personality && `Personality:\n${card.personality}`,
        scenario: card.scenario && `Scenario:\n${card.scenario}`,
        examples: card.mes_example && `Example dialogue:\n${card.mes_example}`,
        roster: others.length && `Also present in the scene:\n` +
            others.map(o => `${o.name}${o.pers ? ` (${o.handle}'s persona — the human player)` : ''}: ${o.description || o.name}`).join('\n'),
        canon: canonText,
        world: worldText,
        memories: memText,
        arcs: arcText,
        scene: sceneText,
        // Enabled tools → the instruction plus the bound tool names. The
        // list used to stay out of the prompt entirely (use_tool listed
        // on demand) — but a model that can't see what exists won't spend
        // a discovery hop on a soft hint: it answers in prose or claims
        // it can't fetch. Names alone give the map — describe:true still
        // serves schemas on demand. A custom prompt replaces the
        // instruction only — the names and recall pointer describe this
        // connection's bindings, which no stored text can.
        // No tools → null → the block drops out of the prompt.
        tool_use: toolCat.length && ((toolSystemPrompt(card.owner_users_id_fk) || (isToolDirect(conn) ? TOOL_USE_DIRECT : TOOL_USE_DEFAULT))
            + `\n\nFunctions: ${toolCat.map(t => t.name).join(', ')}.`
            + (recallTools.length ? ` You hold more than this prompt shows — if you half-remember something or someone acts like you should know it, call ${recallTools.join(' or ')} before denying it or guessing.` : '')),
        instructions: REPLY_INSTRUCTIONS(card.name) +
            (card.post_history_instructions ? ` ${card.post_history_instructions}` : ''),
    };
    // The card owner's active injection profile decides section order —
    // prompt layout follows the user, not whichever API profile generated.
    const inj = db.prepare('SELECT * FROM prompt_profiles WHERE users_id_fk=? AND active=1').get(card.owner_users_id_fk)
        || db.prepare('SELECT * FROM prompt_profiles WHERE users_id_fk=? ORDER BY prompt_profiles_id_pk LIMIT 1').get(card.owner_users_id_fk);
    // Current-time block — only when the active injection profile asks for
    // it. Most volatile block, so the default order puts it below 'history',
    // right before the reply nudge.
    let timeText = null;
    if (inj?.include_time) {
        const now = new Date();
        const fmt = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
            + ', ' + now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        const lastAt = Date.parse((history.at(-1)?.send_date || '').replace(' ', 'T') + 'Z');
        const d = Number.isFinite(lastAt) ? Math.max(0, Date.now() - lastAt) : null;
        let ago = '';
        if (d != null) {
            ago = 'just now';
            for (const [ms, unit] of [[864e5, 'day'], [36e5, 'hour'], [6e4, 'minute']])
                if (d >= ms) { const n = Math.round(d / ms); ago = `${n} ${unit}${n === 1 ? '' : 's'} ago`; break; }
        }
        timeText = `It is now ${fmt} — answer time-of-day questions from this, not from older chat lines.` + (ago ? ` Last message: ${ago}.` : '');
        blocks.time = timeText;
    }
    let order;
    try { order = JSON.parse(inj?.prompt_order || ''); } catch { order = null; }
    if (!Array.isArray(order)) order = [];
    const known = new Set(PROMPT_BLOCKS.map(b => b.key));
    order = order.filter(k => known.has(k));
    // Blocks missing from a stored order (e.g. saved before a block existed)
    // slot into their canonical position — never appended at the end, where
    // they'd land past 'history' and get injected after the chat transcript.
    const canonIdx = k => PROMPT_BLOCKS.findIndex(x => x.key === k);
    for (const b of PROMPT_BLOCKS) {
        if (order.includes(b.key)) continue;
        const at = order.findIndex(k => canonIdx(k) > canonIdx(b.key));
        if (at < 0) order.push(b.key); else order.splice(at, 0, b.key);
    }
    // 'history' is a position marker, not a text block: everything above it
    // joins the system prompt; everything below is appended as a second
    // system message after the chat history, right before the reply nudge.
    const hi = order.indexOf('history');
    const system = order.slice(0, hi < 0 ? order.length : hi).map(k => blocks[k]).filter(Boolean).join('\n\n');
    const postSys = hi < 0 ? '' : order.slice(hi + 1).map(k => blocks[k]).filter(Boolean).join('\n\n');

    const parts = {
        'Main Prompt': tok(card.system_prompt || `You are ${card.name}.`),
        'World Info': tok(worldText),
        'Char Description': tok(card.description),
        'Char Personality': tok(card.personality),
        'Scenario': tok(card.scenario),
        'Chat Examples': tok(card.mes_example),
        'Other Characters': tok(others.map(o => o.name + (o.description || '')).join('')),
        'Post-History Instructions': tok(card.post_history_instructions),
        'Chat History': history.reduce((n, m) => n + tok(m.name + ' ' + m.text), 0),
    };
    parts.Memories = tok(memText);
    parts.Canon = tok(canonText);
    parts['Open Threads'] = tok(arcText);
    parts.Scene = tok(sceneText);
    parts['Current Time'] = tok(timeText);
    parts.Functions = tok(blocks.tool_use);

    // Section texts for the chat sidebar's click-to-view prompt inspector.
    const texts = {
        'Main Prompt': card.system_prompt || `You are ${card.name}.`,
        'World Info': worldText,
        'Char Description': card.description,
        'Char Personality': card.personality,
        'Scenario': card.scenario,
        'Chat Examples': card.mes_example,
        'Other Characters': others.map(o => `${o.name}: ${o.description || o.name}`).join('\n'),
        'Post-History Instructions': card.post_history_instructions,
        'Memories': memText,
        'Canon': canonText,
        'Open Threads': arcText,
        'Scene': sceneText,
        'Current Time': timeText,
        'Functions': blocks.tool_use,
        'Chat History': history.map(msgText).join('\n'),
    };

    // Context cap: drop oldest history lines until the prompt fits.
    const roomCtx = db.prepare('SELECT max_context FROM rooms WHERE rooms_id_pk=?').get(roomId)?.max_context || 0;
    const caps = [roomCtx, conn.context_size || 0, chatB.context || 0].filter(v => v > 0);
    const maxCtx = caps.length ? Math.min(...caps) : 0;
    if (maxCtx > 0) {
        const overhead = Object.entries(parts).filter(([k]) => k !== 'Chat History')
            .reduce((a, [, v]) => a + v, 0);
        let histTok = parts['Chat History'];
        const histStart = histTok;
        const dropped = [];
        // ST-style: keep the opening message (greeting anchors the scene),
        // trim the middle, keep the recent tail.
        while (history.length > 2 && overhead + histTok > maxCtx) {
            const m = history.splice(1, 1)[0];
            histTok -= tok(msgText(m));
            dropped.push(msgText(m));
        }
        parts['Chat History'] = histTok;
        parts['(capped)'] = maxCtx;
        if (dropped.length) {
            parts['(cut from history)'] = histStart - histTok;
            texts['(cut from history)'] = dropped.join('\n\n');
        }
    }

    // Human-lead steering (#348-follow-up): the nudge always names the
    // line being answered — and when the last human line shares no
    // topical word (>3 chars, member names excluded — addressing isn't
    // topic) with the real lines before it, they've changed the subject;
    // say so outright rather than let the model fold back to the older
    // thread scene-state/memories keep restating.
    const lastSay = [...history].reverse().find(m => m.kind === 'say');
    const memberWords = new Set([card.name, ...others.map(o => o.name)]
        .flatMap(n => String(n).toLowerCase().match(/[a-z0-9']+/g) || []));
    const topicWords = s => (String(s || '').toLowerCase().match(/[a-z0-9']+/g) || [])
        .filter(w => w.length > 3 && !memberWords.has(w));
    let steer = lastSay ? `Answer ${lastSay.name}'s latest line.` : '';
    if (lastSay) {
        const sayIdx = history.lastIndexOf(lastSay), w = new Set(topicWords(lastSay.text));
        if (w.size) {
            const ctx = new Set(history.slice(Math.max(0, sayIdx - 6), sayIdx)
                .filter(m => m.kind !== 'sys').flatMap(m => topicWords(m.text)));
            if (![...w].some(x => ctx.has(x)))
                steer = `${lastSay.name} just changed the subject — answer their new line; the earlier thread is done unless they reopen it.`;
        }
    }

    const sampling = requestSampling(conn);
    const reqBody = {
        model: conn.model || 'local',
        messages: [
            ...(system ? [{ role: 'system', content: system }] : []),
            // The card's own past lines are its voice (assistant);
            // everyone else's lines are tagged context (user).
            ...history.map(m => {
                return m.cards_id_fk === card.id
                    ? { role: 'assistant', content: m.text + imgNote(m) }
                    : { role: 'user', content: msgText(m) };
            }),
            // Blocks ordered below 'history' land here — recent context the
            // model reads right before replying.
            ...(postSys ? [{ role: 'system', content: postSys }] : []),
            // Final nudge — primes the model to continue as this character;
            // the human-lead steer rides inside it for normal replies. A
            // caller-supplied nudge (e.g. the chatsweep's spontaneity
            // aside) goes first, and callers that are explicitly
            // unprompted can suppress the latest-line steer entirely.
            { role: 'user', content: [nudge, followLastSay ? steer : '', `${card.name}:`].filter(Boolean).join('\n\n') },
        ],
        // Profile sampling knobs apply to chat replies only — extraction,
        // sweep, TLDR, and vision calls keep their own fixed temperatures.
        ...sampling,
        temperature: sampling.temperature ?? 0.8,
        // ??, not || — a stored 0 is "no cap" on both levels (chat budget
        // and connection ceiling); applyCeilings drops it from the wire.
        max_tokens: chatB.response ?? conn.max_response ?? 2048,
    };
    // Tool calling: connections the owner bound tools to (tool_conns)
    // get the registry's defs; the loop executes the model's tool_calls, feeds the
    // results back as role:'tool' messages, and re-asks — capped so a model
    // that keeps calling can't spin forever.
    const tools = toolsFor(conn);
    if (tools.length) reqBody.tools = tools;
    // Generous but bounded — the Tools page's per-user hop budget caps a
    // stuck model without changing which tools a connection may call.
    const maxToolHops = toolMaxHops(conn.users_id_fk);
    const toolLog = [];
    let wrappedUp = false;
    // Flaky endpoints answer empty sometimes — especially mid tool-loop,
    // where one blank hop orphaned a whole operation. One re-ask per
    // generation, then the failure posts as usual.
    let retriedEmpty = false;
    let data, text = '', thinking = '';
    // A dead generation must still say *something* in the room — typing
    // on then silence reads as a hang. The ' → ' in the line lands it in
    // the 'tool' stype bucket, same toggle family as the tool echoes.
    const failLine = (reason) => { try {
        const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
            .run(roomId, `${card.name} → couldn't reply — ${reason}`);
        gen?.sysIds?.push(r.lastInsertRowid);
        push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid) });
    } catch { /* never mask the real failure */ } };
    for (let hop = 0; ; hop++) {
        // Every failure shape lands a warn row — an AI that "tried to
        // respond but errored" must be diagnosable from the Log tab,
        // not just a silent gap where a reply should be.
        const fail = (warn, detail = '') => logPrompt(roomId, card.id, 'reply', reqBody, detail, null, warn);
        let resp;
        try { resp = await llmFetch(conn, reqBody); }
        catch (e) { fail('http net'); failLine('the endpoint is unreachable'); throw e; }
        if (!resp.ok) {
            const errText = (await resp.text()).slice(0, 500);
            fail(`http ${resp.status}`, errText);
            failLine(`the endpoint answered ${resp.status}`);
            throw new Error(`AI ${resp.status}: ${errText}`);
        }
        data = await resp.json();
        const apiErr = data?.error ? (typeof data.error === 'string' ? data.error : data.error.message || JSON.stringify(data.error)) : null;
        if (apiErr) { fail('api error', apiErr); failLine(`the endpoint rejected it — ${apiErr.slice(0, 140)}`); throw new Error(`AI error: ${apiErr}`); }
        const msg = data?.choices?.[0]?.message;
        const calls = msg?.tool_calls || [];
        if (!calls.length || wrappedUp) {
            text = (msg?.content || '').trim();
            if (!text && !retriedEmpty) {
                retriedEmpty = true;
                logPrompt(roomId, card.id, 'reply', reqBody, JSON.stringify(data).slice(0, 600), data?.usage, 'empty — retrying');
                continue;
            }
            // Reasoning text, when the provider returns it — OpenRouter
            // `reasoning`, DeepSeek/GLM `reasoning_content`, Anthropic-ish
            // `thinking`, or a reasoning_details parts list.
            const r = msg?.reasoning ?? msg?.reasoning_content ?? msg?.thinking;
            thinking = (typeof r === 'string' ? r
                : Array.isArray(r) ? r.map(x => x?.text || x?.content || '').filter(Boolean).join('\n')
                : Array.isArray(msg?.reasoning_details) ? msg.reasoning_details.map(x => x?.text || '').filter(Boolean).join('\n')
                : '').trim();
            break;
        }
        if (hop >= maxToolHops) {
            // Hop budget spent but the model still wants tools — one
            // forced reply-only pass (defs stripped, outstanding calls
            // stub-answered) so the room gets the answer it gathered
            // instead of a silent drop.
            wrappedUp = true;
            delete reqBody.tools;
            reqBody.messages.push({ role: 'assistant', content: msg.content ?? '', tool_calls: calls });
            for (const c of calls)
                reqBody.messages.push({ role: 'tool', tool_call_id: c.id, content: 'Tool call budget spent — reply with what you already have.' });
            toolLog.push('(hop budget spent — forced a no-tools wrap-up)');
            continue;
        }
        reqBody.messages.push({ role: 'assistant', content: msg.content ?? '', tool_calls: calls });
        for (const c of calls) {
            const out = await runTool(c.function?.name, c.function?.arguments, conn, roomId, card.id);
            reqBody.messages.push({ role: 'tool', tool_call_id: c.id, content: out });
            toolLog.push(`${c.function?.name}(${c.function?.arguments})\n${out}`);
            // Every tool result posts into the room as a system message
            // (lands before the AI reply, like /roll output) — per-device
            // display is the chat page's sys-line toggles; the old
            // rooms.tool_msgs posting gate is gone (column kept for schema
            // compat). The model calls the umbrella `use_tool` def — the
            // real tool name is inside its arguments.
            let tname = c.function?.name;
            if (tname === 'use_tool') { try { tname = JSON.parse(c.function?.arguments || '{}').name || tname; } catch { /* keep */ } }
            const r = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
                .run(roomId, `${card.name} → ${tname} → ${out}`);
            gen?.sysIds?.push(r.lastInsertRowid);
            push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(r.lastInsertRowid) });
        }
        logPrompt(roomId, card.id, 'reply-tool', reqBody, toolLog.at(-1), data?.usage);
    }
    if (!text) {
        logPrompt(roomId, card.id, 'reply', reqBody, JSON.stringify(data).slice(0, 600), data?.usage, 'empty');
        // A mid-loop death names itself so the room (and /continue's
        // resume hint) can tell it from a plain empty reply.
        failLine(toolLog.length ? 'it returned nothing mid tool-call' : 'it returned nothing');
        throw new Error('empty AI response');
    }
    if (toolLog.length) {
        parts['Tool calls'] = tok(toolLog.join(''));
        texts['Tool calls'] = toolLog.join('\n\n');
    }
    genStats[roomId] = {
        at: Date.now(), card: card.name,
        est: Object.entries(parts).filter(([k]) => !k.startsWith('(')).reduce((a, [, b]) => a + b, 0),
        prompt_tokens: data?.usage?.prompt_tokens ?? null,
        completion_tokens: data?.usage?.completion_tokens ?? null,
        reasoning_tokens: data?.usage?.completion_tokens_details?.reasoning_tokens ?? data?.usage?.reasoning_tokens ?? null,
        parts,
        texts,
        request: reqBody,
    };
    logPrompt(roomId, card.id, 'reply', reqBody, text, data?.usage);
    // Strip reasoning-tag leaks — some providers fold chain-of-thought
    // into content as <think>…</think>/<mm:think>… blocks, or leave a
    // stray </mm:think> remnant behind. Block contents aren't reply —
    // but they ARE thinking, so they join the structured field below.
    const leaks = [];
    text = text.replace(/<[\w:.-]*think(?:ing)?\b[^>]*>([\s\S]*?)<\/[\w:.-]*think(?:ing)?>/gi,
            (_, inner) => { if (inner.trim()) leaks.push(inner.trim()); return ''; })
        .replace(/<\/?[\w:.-]*think(?:ing)?\b[^>]*>/gi, '')
        .trimStart();
    // The room sees what the model reasoned: provider reasoning fields
    // plus any leaked think-blocks post as a '<card> → thinking → …'
    // sys line (lands before the reply, like tool echoes; stype
    // 'thinking' — the chat page's sys toggles hide it per-device).
    const thoughts = [thinking, ...leaks].filter(Boolean).join('\n\n').slice(0, 2000);
    if (thoughts) {
        const tr = db.prepare('INSERT INTO messages (rooms_id_fk,cards_id_fk,text,sys) VALUES (?,NULL,?,1)')
            .run(roomId, `${card.name} → thinking → ${thoughts}`);
        gen?.sysIds?.push(tr.lastInsertRowid);
        push(roomId, { type: 'message', message: db.prepare(MSG_SQL + ' WHERE m.messages_id_pk=?').get(tr.lastInsertRowid) });
    }
    // Always drop a leading "Name:" / "**Name:**" / "[Name]" speaker tag —
    // the UI already labels messages; the tag only exists for steering.
    {
        const own = [card.name, ...cardNicks].filter(Boolean)
            .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        text = text.replace(new RegExp(`^\\**\\[?(?:${own})\\]?\\**\\s*:\\s*`, 'i'), '').trimStart();
    }
    // Drop whole "OtherName:" lines — models sometimes write a line for
    // another character despite the instructions (their own past turns
    // teach the habit), and a retagged line lands in the transcript under
    // the wrong speaker. Only a line-opening "Name:" counts; mid-line
    // mentions ("as Buddy says…") stay.
    const memberNames = db.prepare(`SELECT c.name, c.nicknames FROM room_members rm
        JOIN cards c ON c.cards_id_pk=rm.cards_id_fk WHERE rm.rooms_id_fk=? AND c.cards_id_pk!=?`)
        .all(roomId, card.id).flatMap(r => {
            let nicks = [];
            try { nicks = JSON.parse(r.nicknames || '[]'); } catch { /* malformed nickname list */ }
            return [r.name, ...nicks];
        }).filter(Boolean);
    if (memberNames.length) {
        const escAll = memberNames.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        const otherTag = new RegExp(`^\\s*\\**\\[?(?:${escAll})\\]?\\**\\s*:`, 'i');
        const kept = text.split('\n').filter(l => !otherTag.test(l));
        if (kept.join('\n').trim()) text = kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
    }
    if (refreshN > 1) db.prepare('UPDATE rooms SET mem_refresh_count=? WHERE rooms_id_pk=?').run(refreshKey + 1, roomId);
    return text;
}
