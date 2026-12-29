import { db } from '../db.js';
import { TOOL_USE_DEFAULT } from './toolcfg.js';

// Built-in extraction prompt, used when a profile leaves its template
// blank. Trigger keywords are mandatory — a keyless memory would inject
// as canon on every prompt, and the writer hard-drops any bullet that
// arrives without them.
export const MEM_EXTRACT_PROMPT = `You extract lasting memories from roleplay chat logs. All memories are shared with the whole chat.
Character sheets included in the input are the AUTHORITATIVE current state for each character — trust them over older chat claims. If the excerpt shows a character's state changing (something fixed, removed, acquired, moved), record the NEW state, not the old.
System lines — "Ruling: …" decisions and "… rolls … → N" dice results — are authoritative outcomes, never contested. When participants disagree about what is true, the most recent message wins. A correction of something previously claimed ("no, there is no gap") IS a lasting memory — prefer it for the bullet, written as the corrected fact ("The puzzle has no gap"), and as "- [supersede N] …" when it retires a numbered memory.
Output up to the extraction limit supplied after this prompt — one memory per bullet, each on its own line. Prioritise the most important distinct lasting memories; never pad the count or split one event into several bullets. Each line starts with exactly one type tag — pick the most specific that fits:
- [event] — something that HAPPENED and is DONE: a self-contained action or beat, closed the moment it occurs. "Karima opened the fridge" is an event — nothing stays pending afterward.
- [relationship] — how characters FEEL about each other or a thing. "Ellie adores teasing SirRackington" is a relationship.
- [preference] — a like/dislike/want. "Blake hates green" is a preference.
- [fact] — LAST RESORT: only static truths that aren't events, feelings or preferences — identity, possessions, rules, ongoing states. "SirRackington is a server rack" is a fact.
Do NOT default to [fact] — if the memory describes something that occurred or a feeling, it is NOT a fact. Write a complete sentence that names the subject — no pronouns, no narration. Keep every concrete detail — never generalize a specific noun into a category ("Earl Grey" to "tea", "Gamecube" to "console", "three" to "several"); the specifics are what let the memory be found and trusted later. The subject is the character who ACTED — who did what to whom, in that order. Never transfer actions, objects, or anatomy between characters: if Buddy planted a paw on the laptop, the memory is Buddy's even when the excerpt focuses on someone else.
A human recounting a real-world happening — an injury, a scare, an appointment, a visitor — keeps its full weight however it is told, even after the fact or self-resolved ("it was fine"): write the happening itself ("Karima fell in the garden and nearly fainted"), never that it was mentioned or asked about. If the excerpt only references an older happening, write the happening in past tense — the reference alone is not a memory.
Every memory bullet MUST end with its trigger keywords in parentheses — "(triggers: word, word, word)" — the terms most likely to re-evoke it, including synonyms, titles, and roles. A memory without trigger keywords is discarded.
Example input: "Blake: the Venice API review pile is killing me\\nCreamms: I'll take half of it tomorrow"
Example output:
- [event] Creamms offered to take half of Blake's review pile tomorrow. (triggers: creamms, review pile, blake)`;
// Arc-tracking addendum for the built-in extraction prompt, appended when the
// profile tracks arcs (mem_max_arcs > 0). Arc lines may appear alongside the
// single memory bullet; [arc] advances and [arc-close] resolves a thread.
// The core teaching is event-vs-thread: a memory is history, a thread is an
// unresolved situation that stays open until something settles it.
export const MEM_ARCS_SUFFIX = ` Threads: check the excerpt for pending situations — any question, task, errand, obligation, mystery, brewing conflict, or promise raised but NOT settled within the excerpt is a thread. Arc lines are additional output and do not count against the memory limit. When a memory bullet narrates a thread beat, put that thread's arc line immediately after that memory bullet, before the next memory bullet:
- "- [arc-open] Title — what is underway" when a pending situation starts or is discovered
- "- [arc] Title — the new development" when an already-open thread advances
- "- [arc-close] Title — how it settles" when it resolves
A thread is NOT a memory — memories record what happened; threads name what is still open. Reuse an open thread's title EXACTLY to advance or close it; never open a second thread for a situation already tracked. If a numbered memory describes an earlier step of a situation still developing in this excerpt, open or advance its thread rather than logging another isolated [event]. When the memory bullet narrates a beat of a thread, put that thread's arc line FIRST among the arc lines — the memory files under the thread named there. Ordinary topic talk is NOT a thread — a thread holds an outstanding question or obligation ("who took the fudge?" stays open until a culprit is named; "Buddy stole the fudge" is a done [event]). Meta talk is never a thread — chatter about the chat system, prompts, or the memory system itself is not a storyline. A bit building toward a payoff counts too — someone inching an object toward a desk's edge across several messages is ONE thread, not three events. Ongoing work counts too — a project, repair, plan, or obligation that resurfaces periodically is one long-running thread, even when quiet for stretches; a fresh mention is an [arc] advance on the existing title, never a lone [event] or a second thread. Transient conditions — injuries, sanctions, pending fixes, suspicions — belong to threads, never [fact]: arcs close; facts linger as stale truth.
Example input: "Karima: my boots have vanished and I need them for the outing.\\nSirRackington: Buddy has been guarding the boot rack all morning."
Example output:
- [event] Karima discovered her boots are missing.
- [arc-open] The missing boots — Karima needs them for the outing; Buddy is guarding the rack`;

// Supersede addendum for the built-in extraction prompt, appended when the
// room holds live smart memories the pass may retire — they're listed
// numbered in the user message, and the tag cites the number.
export const MEM_SUPERSEDE_SUFFIX = ' If the memory you write restates, updates, or gives a newer version of ANY numbered memory — even in different words — you MUST write it as "- [supersede N] …" where N is its number: the old version is retired and keeping both is never allowed. Paraphrased retellings of an ongoing event supersede its last telling.';

// Periodic LLM dedupe pass — unlike the scripted trigger-overlap sweep it
// can see through paraphrases. The model reviews the room's live memories
// and retires true duplicates AND updated facts by emitting merge lines:
// each [supersede N] tag folds that numbered row into the fresh memory the
// line carries. Two axes (Graphiti-style): restated = duplicate, changed =
// contradiction — both merge under the current truth; merely related stays.
export const MEM_SWEEP_PROMPT = `You deduplicate stored memories from a roleplay chat. Below is a numbered list of the room's live memories.
Find entries that say the SAME thing — one event retold, one fact restated, one feeling rephrased — even in different words. Also merge pairs where one row UPDATES the other: the same subject whose state, possession or situation changed (a new title, a moved object, a corrected claim) — the merged line carries the current truth. For each group, write ONE merge line:
- [supersede N] [supersede M] The single best version of that memory. (trigger, keywords)
Each [supersede] tag retires that numbered row — your line replaces all of them at once. Keep the most complete phrasing, name the subject in a full sentence, and always add trigger keywords in parentheses so the merged memory can resurface.
Merge ONLY true duplicates and true updates — different facts or events about the same people, places, or objects stay separate: a new event involving a subject does not retire who or what they are, and a detail compatible with an existing row is an addition, not a merge. Never retire a row merely because another is newer — the update must make the old version false or restated. When in doubt, leave both. If nothing merges, reply exactly "- none".`;

// Optional suffix for the sweep prompt when the room tracks story threads
// (mem_max_arcs > 0): retrospective arc detection — the case forward
// extraction structurally misses, a situation that resolved inside a
// single extraction window. Member numbers cite the listed memories.
export const MEM_SWEEP_ARCS_SUFFIX = `
Finally — story threads. When several numbered events are clearly beats of ONE situation (an errand, a dispute, a scheme unfolding across messages), name it with its member numbers:
- [arc-open 3, 7] Title — what is still pending   (only when the situation remains unresolved)
- [arc-done 3, 7] Title — how it settled          (when the situation completed)
A sequence that merely shares a subject is not a thread — do not name one. But a recurring situation IS one long thread: events about the same project, errand or obligation raised weeks apart are beats of it — later mentions go under the existing thread, not a fresh [arc-open].`;

// Member-selection prompt for arc consolidation: at close the model is
// shown the thread and the smart memories extracted during its span, and
// names which ones narrate beats of THIS thread. Only the named members
// fold — the rest stay top-level. An unfounded fold is the failure mode
// that matters (a memory disappears under the wrong chapter headline), so
// the instruction is deliberately strict.
export const MEM_ARC_MEMBERS_PROMPT = `You file stored memories under the story thread they belong to. Given a closed thread (a finished storyline of the roleplay) and a numbered list of candidate memories extracted while it was open, reply ONLY with the numbers of the memories that narrate beats of THIS thread, in the form "Members: 2, 5, 9" — or "Members: none".
A memory belongs only if it recounts this specific situation — sharing characters, objects, or merely happening at the same time does not count. When in doubt, leave it out.`;

// Scene-state snapshot prompt — a dedicated pass that answers "what is true
// right now" (locations, held objects, ongoing conditions). The model emits
// a keyed JSON set — one entry per subject — and the script owns the diff:
// a subject's new value supersedes its old one, subjects absent from the set
// are retracted. Unlike extracted memories it is not cumulative.
export const MEM_STATE_PROMPT = `You track the current scene state of a roleplay chat as a keyed set. From the latest messages (and the previous set, if one is shown), describe what is true RIGHT NOW: where each person is, where important objects are and who holds them, ongoing activities or conditions. Attribute strictly — a subject's state is what is true of THAT subject: positions, possessions and anatomy never transfer between characters. Output a single JSON object mapping each subject to its current state, e.g. {"Wren":"in the kitchen","blue tin":"on the counter","common room fire":"burned low"}.
Rules: exactly one entry per subject — the value IS the current truth and replaces whatever was true before. The key is the entity whose state it describes: a person's or thing's entry says where IT is or what IT is doing, never what is on or in it. Karima lying on the beanbag is {"Karima":"on the beanbag"}, never {"beanbag":"has Karima on it"}; a hat on her head is {"the hat":"on Karima's head"}, not {"Karima":"wearing a hat"} — one fact lives under one key, the entity the fact belongs to. Furniture, containers and locations earn a key only when their own state is the news ({"common room fire":"burned low"}, {"beanbag":"moved to the corner"}). Carry unchanged subjects forward with their exact keys so the diff stays clean. The previous set is context, not evidence — a row the chat contradicts must be corrected or dropped, not carried; when the set and the chat conflict, write only what the chat establishes and never invent a transition (a carry, a move, a handoff) to reconcile them. Each value is a fact, never commentary — no hedging ("probably", "maybe"), no alternatives ("X or Y"), no reasoning, and no absence-notes ("unknown", "not specified"); a subject whose state the chat doesn't support is simply omitted. Snapshot, not history — no events, no past states. Subjects are people, objects, and conditions in the fiction only — never metadata about the state set itself (no timestamps, no "scene block" or "as of" rows), and never the time of day or date — clock time is stale the moment it is written. System lines — "Ruling: …" decisions and "… rolls … → N" dice results — are authoritative outcomes. When participants disagree about what is true, the most recent message wins. If nothing is trackable, reply {}. Output only the JSON object, no prose.`;

// Scene-state audit (#303) — folded into the LLM sweep cadence. The state
// pass is shown its own previous set, so a hallucinated or stale row can
// anchor and persist run after run; this pass re-checks each live row
// against the recent chat. The chat wins: contradicted rows come back as
// [fix] lines (superseded with the corrected value), ended ones as
// [retract] (tombstoned). Unmentioned rows stay — silence isn't a
// contradiction.
export const MEM_STATE_AUDIT_PROMPT = `You audit scene-state rows from a roleplay chat against what the chat actually says. Below is the current state set (subject — state), then the recent chat.
For each row:
- Contradicted by the chat → "- [fix] <subject> — <what the chat says is true>", using the row's exact subject.
- The chat shows it ended for good — someone left for good, a condition resolved, an object destroyed → "- [retract] <subject>".
- A self-expiring claim — a countdown ("15 minutes left"), an object just picked up still "in hand" scenes later, an activity mid-motion → retract it if the chat has since moved on without reaffirming it. These expire by nature; they don't need a contradiction.
- Otherwise stay silent about it. An unmentioned row stays — silence is not a contradiction; when unsure, keep it.
Output only fix/retract lines, one per row. If every row holds, reply exactly "- none".`;

// Arc close-out summary prompt — when a thread closes, the chronicler
// writes its one-to-two-sentence ending from the chat span it played out
// in. mem_close_prompt overrides.
export const MEM_CLOSE_PROMPT = `You are the chronicler of a roleplay story. Given a story thread and the chat excerpt it played out in, write a ONE to TWO sentence past-tense summary of what happened and how it ended. Factual and compact — names and outcomes, no flourish. End with a final line "Title: <name>" — keep the thread's current title if it still fits, else name what it actually covered in up to eight words.`;

// Prepended to the state pass's user message when chat resumed after a long
// silence — the snapshot was frozen for the gap but the scene wasn't: people
// may have plausibly moved in that time. Lives in the user turn so custom
// mem_state_prompt overrides still get it.
export const MEM_STATE_LAPSE = gap => `About ${gap} passed in silence after this conversation — the snapshot predates that gap, but people do not stay frozen in place. Advance subjects to where they plausibly ended up over that time: someone waiting by a door may have come back inside, settled on the bed, or drifted off; unfinished activities may have finished or been set down; a boiling kettle is off. Only change what the elapsed time would reasonably change — no new events, visitors, or drama — and carry untouched whatever would plausibly still be true.\n\n`;

// Fields a memory profile can override on a room's mem_* settings.
export const MEM_PROFILE_FIELDS = ['mem_every', 'mem_budget', 'mem_max', 'mem_max_fact',
    'mem_max_event', 'mem_max_relationship', 'mem_max_preference', 'mem_extraction_prompt',
    'mem_context_threshold', 'mem_response_length', 'mem_gen_budget', 'mem_unlimited',
    'mem_unified', 'mem_triggers', 'mem_autotune', 'mem_refresh', 'mem_activity',
    'mem_act_extract', 'mem_act_state', 'mem_act_sweep', 'mem_act_audit', 'mem_act_arc',
    'extraction_api_profiles_id_fk', 'mem_canon_budget', 'mem_max_arcs', 'mem_arc_budget',
    'arc_api_profiles_id_fk', 'mem_state', 'mem_state_every', 'mem_max_state', 'mem_prune_messages',
    'mem_state_budget', 'mem_state_prompt', 'mem_readonly',
    'mem_sweep', 'mem_sweep_every', 'sweep_api_profiles_id_fk',
    'mem_sweep_prompt', 'mem_close_prompt', 'mem_arc_members_prompt', 'mem_prompt_append',
    'mem_recent'];

// The prompt-template fields — each replaces its built-in default, or
// rides after it when the field is listed in the profile's
// mem_prompt_append (JSON array of field names).
export const MEM_PROMPT_FIELDS = ['mem_extraction_prompt', 'mem_state_prompt',
    'mem_sweep_prompt', 'mem_close_prompt', 'mem_arc_members_prompt'];
export function memPrompt(mem, field, def) {
    const custom = String(mem?.[field] || '').trim();
    if (!custom) return def;
    let app = [];
    try { app = JSON.parse(mem.mem_prompt_append || '[]'); } catch { /* bad json = no appends */ }
    return app.includes(field) ? `${def}\n\n${custom}` : custom;
}

// The max_tokens every memory-pipeline call sends: the profile's
// generation budget (response length as the fallback), or -1 — Ollama's
// "no limit" — when the profile opts into unlimited. -1 only ever goes out
// as that opt-in: OpenAI-style endpoints reject a negative max_tokens.
export function memGenBudget(mem) {
    return mem.mem_unlimited ? -1 : (mem.mem_gen_budget || mem.mem_response_length || 2000);
}

// Named system-prompt sections in cache-optimal order (stable content first —
// see the assembly comment in generateReply). The user's active
// prompt_profiles row can reorder them via prompt_order (JSON array of
// keys); NULL means this order. 'history' is a position marker, not text.
export const PROMPT_BLOCKS = [
    { key: 'main', label: 'Main prompt',
        example: 'You are Aria.' },
    { key: 'tool_use', label: 'Functions',
        example: TOOL_USE_DEFAULT },
    { key: 'description', label: 'Card description',
        example: 'Description:\nAria is a wandering cartographer with a stolen map case.' },
    { key: 'personality', label: 'Card personality',
        example: 'Personality:\ncurious, blunt, secretly kind' },
    { key: 'scenario', label: 'Scenario',
        example: 'Scenario:\nThe party camps at the edge of the drowned forest.' },
    { key: 'examples', label: 'Example dialogue',
        example: 'Example dialogue:\nAria: We were never here.\n{{user}}: Says who?' },
    { key: 'roster', label: 'Other characters',
        example: 'Also present in the scene:\nBlake: a retired knight who owes Aria money' },
    { key: 'canon', label: 'Canon',
        example: 'Canon:\n- The drowned forest was destroyed in the war.' },
    { key: 'world', label: 'World info',
        example: 'World info:\nThe drowned forest floods every new moon.' },
    { key: 'memories', label: 'Memories',
        example: 'Memories:\n- [fact] Aria distrusts the harbor guild.\n- [event] Blake offered to carry the map case.' },
    { key: 'arcs', label: 'Open threads',
        example: 'Open threads:\n- The stolen map — Aria suspects the harbor guild took it' },
    { key: 'scene', label: 'Scene state',
        example: 'Scene (as of 2024-06-01 12:00):\n- Aria holds the stolen map.\n- The common room fire has burned low.' },
    { key: 'instructions', label: 'Instructions',
        example: "You are Aria and ONLY Aria — an NPC in a shared roleplay. The other characters listed are separate people speaking for themselves; do NOT speak for them or imitate them. Write ONLY Aria's next message." },
    { key: 'history', label: 'Chat history',
        example: 'Alice: We should leave before dawn.\nAria: The tide says otherwise.' },
    { key: 'time', label: 'Current time',
        example: 'It is now Friday 13 November 2026, 21:49 — answer time-of-day questions from this. Last message: 3 minutes ago.' },
];

/** Effective memory settings for a room: always the memory profile it follows
 *  via mem_profiles_id_fk. No link → the room's own columns: smart memories
 *  are off. Room columns only carry per-room bits like the injection-refresh
 *  counter. Following a profile IS the enable switch (the old auto_mem
 *  flag was dropped). */
export function memProfileFor(room) {
    const p = room?.mem_profiles_id_fk
        ? db.prepare('SELECT * FROM mem_profiles WHERE mem_profiles_id_pk=?').get(room.mem_profiles_id_fk)
        : null;
    if (!p) return room;
    const out = { ...room };
    for (const k of MEM_PROFILE_FIELDS) if (k in p) out[k] = p[k];
    return out;
}
