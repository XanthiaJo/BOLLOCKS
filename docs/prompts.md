# Default prompts

Every prompt the server sends to the LLM, verbatim — what it does, when it
fires, and how to change it. Sources live in `src/lib/memprompts.js`
(memory passes) and `src/generate.js` (reply assembly).

**Seeing what's actually sent:** the chat sidebar's Log tab (`#plog`)
logs every request per room — kind `reply`, `extract`, `state`, `sweep` —
with the full request/response inline, plus a token inspector.

**Override boxes:** each overridable prompt below has an editor box whose
placeholder text IS its built-in default (hover shows it in full). A
blank box runs the default; text replaces it — unless the box's **Append
to the built-in prompt** flag is set, which rides the stored text after
the whole default instead (mem profiles: `mem_prompt_append` field list;
tool result processing: `proc_append`; image captions:
`img_prompt_append`).

Quoted regions wrapped in `<!-- prompt:… -->` markers are generated —
`node scripts/gen-prompts-doc.mjs` refreshes them from the shipped
constants (`--check` mode runs in the test suite). Edit the constant,
then regen; never hand-edit inside the markers.

## Chat replies — `generateReply()` in `src/generate.js`

The reply system prompt isn't one template — it's assembled from named
blocks (card fields, world info, memories, threads, scene state, chat
history) in a cache-optimal order. `PROMPT_BLOCKS` defines the order; an
active **Injection profile** can reorder it (`prompt_order`). Only a few
blocks are literal prompt text; the rest are assembled from your data.

| Block key | Content |
|---|---|
| `main` | The card's **System prompt** field, or `You are <name>.` when blank |
| `tool_use` | The tool-use policy (quoted below), shown when the picked connection has tools enabled; followed by the bound tool names. Catalog connections fetch schemas through `use_tool`; direct-flagged ones get `TOOL_USE_DIRECT` (below) since the real defs already ride the request (name + schema, description prose stripped) |
| `description` | `Description:` + card description |
| `personality` | `Personality:` + card personality |
| `scenario` | `Scenario:` + card scenario |
| `examples` | `Example dialogue:` + card mes_example |
| `roster` | `Also present in the scene:` + the other room members' names/descriptions |
| `canon` | `Canon:` + untriggered (always-on) memories |
| `world` | `World info:` + triggered lorebook entries |
| `memories` | `Memories:` + triggered smart/user memories (trigger scan: last ~10 history lines — dead topics decay out) |
| `arcs` | `Open threads:` + open story arcs |
| `scene` | `Scene (as of … — sampled state, may be stale; the live chat wins):` + the current scene-state set |
| `instructions` | The fixed "speak only as yourself" text (below) + the card's **Post-history instructions** field |
| `history` | Position marker for the message log |
| `time` | `It is now …` block — only when the injection profile enables **include_time** |

**Tool-use override** — the `tool_use` row is the built-in (`TOOL_USE_DEFAULT`
in `src/lib/toolcfg.js`, or `TOOL_USE_DIRECT` on connections flagged in
`users.settings.tool_direct` — Connection page → Functions → Call style);
`users.settings.tool_system_prompt` replaces either per user (Tools →
*tool system prompt*; `POST /api/tools/prompt`, at most 12,000 characters —
blank restores the built-in). The recall pointer
(`You hold more than this prompt shows…`, present only when `memory_search`
or `history` is bound to the connection) names the bound tools, so it still
rides after a custom prompt.

<!-- prompt:TOOL_USE_DEFAULT -->
```text
You have tools: real functions for searching, fetching, looking things up, checking what has been said or remembered, and acting. They are capabilities you use on your own judgement, not extras you touch only when someone explicitly asks. Decide for each reply whether it needs information or an action beyond your own reasoning. Call a tool when the answer depends on current, external, private, or previously stored information; when someone asks you to find, check, search, verify, fetch, change, or do something; or when the task needs an action you cannot take by talking alone. Do not call a tool just because one exists — call the one that supplies what the task needs, and leave tools alone for ordinary conversation. Chat history and memories provide context, but they do not replace fetching information that may have changed, and a request to use a function is never optional: call it even if you believe you already know the answer. Your available functions are listed after this instruction — that list is the whole of what exists, so check it before claiming a request cannot be served. Call the use_tool function {name, describe:true} for a function's parameter schema when you need it, then {name, arguments} to run it. Emit the actual function call — describing or narrating a call in your reply text does not run it. When a tool is needed, make the call before answering and keep calling until the task is complete or a genuine limitation stops you. If no available tool covers the request, say so. Never pretend to have used a tool, never invent a result, and never state information a function would fetch without calling it first.
```
<!-- /prompt -->

And the direct-mode default (`TOOL_USE_DIRECT`) — same policy, but the
real defs ride the request so the describe/envelope sentences drop out:

<!-- prompt:TOOL_USE_DIRECT -->
```text
You have tools: real functions for searching, fetching, looking things up, checking what has been said or remembered, and acting. They are capabilities you use on your own judgement, not extras you touch only when someone explicitly asks. Decide for each reply whether it needs information or an action beyond your own reasoning. Call a tool when the answer depends on current, external, private, or previously stored information; when someone asks you to find, check, search, verify, fetch, change, or do something; or when the task needs an action you cannot take by talking alone. Do not call a tool just because one exists — call the one that supplies what the task needs, and leave tools alone for ordinary conversation. Chat history and memories provide context, but they do not replace fetching information that may have changed, and a request to use a function is never optional: call it even if you believe you already know the answer. Your available functions are provided with this request as callable function definitions — that set is the whole of what exists, so check it before claiming a request cannot be served. Call a function by emitting its tool call — describing or narrating a call in your reply text does not run it. When a tool is needed, make the call before answering and keep calling until the task is complete or a genuine limitation stops you. If no available tool covers the request, say so. Never pretend to have used a tool, never invent a result, and never state information a function would fetch without calling it first.
```
<!-- /prompt -->

Default instructions text (with the card's post-history instructions
appended when set):

<!-- prompt:REPLY_INSTRUCTIONS -->
```text
You are <name> and ONLY <name> — an NPC in a shared roleplay. The other characters listed are separate people speaking for themselves; do NOT speak for them or imitate them. Note who each message is addressed to — 'you' usually means the previous addressee, not <name>; when a line is meant for someone else a bystander's comment fits better than a personal reaction. The human player leads the conversation — follow their latest line; when they change the subject go with them instead of pulling the chat back to an earlier thread. Write ONLY <name>'s next message.
```
<!-- /prompt -->

**Overrides:** card fields (system prompt, post-history instructions,
description/personality/scenario/mes_example), the active Injection
profile (`prompt_order`, `include_time`), and the API connection pinned on
the card or the active API profile.

---

## Memory extraction — `maybeSummarize()` in `src/memwriter.js`

Fires after messages land, every `mem_every` extractions (or when the
context threshold hits). Writes **up to one smart memory per two excerpt
messages** per pass (a full 30-message window caps at 15) plus arc tags,
which don't count against that ceiling. The ceiling rides the prompt as a
closing instruction, so a custom `mem_extraction_prompt` gets it too. Runs
on the profile's **extraction connection**
(`extraction_api_profiles_id_fk`).

The system prompt is the profile's `mem_extraction_prompt` when set;
otherwise the built-in below plus the suffixes that apply:

<!-- prompt:MEM_EXTRACT_PROMPT -->
```text
You extract lasting memories from roleplay chat logs. All memories are shared with the whole chat.
Character sheets included in the input are the AUTHORITATIVE current state for each character — trust them over older chat claims. If the excerpt shows a character's state changing (something fixed, removed, acquired, moved), record the NEW state, not the old.
System lines — "Ruling: …" decisions and "… rolls … → N" dice results — are authoritative outcomes, never contested. When participants disagree about what is true, the most recent message wins. A correction of something previously claimed ("no, there is no gap") IS a lasting memory — prefer it for the bullet, written as the corrected fact ("The puzzle has no gap").
Output up to the extraction limit supplied after this prompt — one memory per bullet, each on its own line. Prioritise the most important distinct lasting memories; never pad the count or split one event into several bullets. Each line starts with exactly one type tag — pick the most specific that fits:
- [event] — something that HAPPENED and is DONE: a self-contained action or beat, closed the moment it occurs. "Karima opened the fridge" is an event — nothing stays pending afterward.
- [relationship] — how characters FEEL about each other or a thing. "Ellie adores teasing SirRackington" is a relationship.
- [preference] — a like/dislike/want. "Blake hates green" is a preference.
- [fact] — LAST RESORT: only static truths that aren't events, feelings or preferences — identity, possessions, rules, ongoing states. "SirRackington is a server rack" is a fact.
Do NOT default to [fact] — if the memory describes something that occurred or a feeling, it is NOT a fact. Write a complete sentence that names the subject — no pronouns, no narration. Keep every concrete detail — never generalize a specific noun into a category ("Earl Grey" to "tea", "Gamecube" to "console", "three" to "several"); the specifics are what let the memory be found and trusted later. The subject is the character who ACTED — who did what to whom, in that order. Never transfer actions, objects, or anatomy between characters: if Buddy planted a paw on the laptop, the memory is Buddy's even when the excerpt focuses on someone else.
A human recounting a real-world happening — an injury, a scare, an appointment, a visitor — keeps its full weight however it is told, even after the fact or self-resolved ("it was fine"): write the happening itself ("Karima fell in the garden and nearly fainted"), never that it was mentioned or asked about. If the excerpt only references an older happening, write the happening in past tense — the reference alone is not a memory.
Every memory bullet MUST end with its trigger keywords in parentheses — "(triggers: word, word, word)" — the terms most likely to re-evoke it, including synonyms, titles, and roles. A memory without trigger keywords is discarded.
Example input: "Blake: the Venice API review pile is killing me\nCreamms: I'll take half of it tomorrow"
Example output:
- [event] Creamms offered to take half of Blake's review pile tomorrow. (triggers: creamms, review pile, blake)
```
<!-- /prompt -->

**Trigger keywords are mandatory** — an untriggered memory would inject as
canon on every prompt, which smart memories are never allowed to do. The
writer hard-drops any memory bullet that arrives without `(triggers: …)`
(extraction and the LLM sweep's merge lines alike); only `origin='user'`
memories may be canon. A custom `mem_extraction_prompt` that omits the
instruction simply gets its keyless output refused.

**Arc suffix** (`MEM_ARCS_SUFFIX`) — appended to the built-in prompt when
the profile tracks threads (`mem_max_arcs > 0`), followed by a
`Currently open threads: …` list when any exist:

<!-- prompt:MEM_ARCS_SUFFIX -->
```text
Threads: check the excerpt for pending situations — any question, task, errand, obligation, mystery, brewing conflict, or promise raised but NOT settled within the excerpt is a thread. Arc lines are additional output and do not count against the memory limit. When a memory bullet narrates a thread beat, put that thread's arc line immediately after that memory bullet, before the next memory bullet:
- "- [arc-open] Title — what is underway" when a pending situation starts or is discovered
- "- [arc] Title — the new development" when an already-open thread advances
- "- [arc-close] Title — how it settles" when it resolves
A thread is NOT a memory — memories record what happened; threads name what is still open. Reuse an open thread's title EXACTLY to advance or close it; never open a second thread for a situation already tracked. If a numbered memory describes an earlier step of a situation still developing in this excerpt, open or advance its thread rather than logging another isolated [event]. When the memory bullet narrates a beat of a thread, put that thread's arc line FIRST among the arc lines — the memory files under the thread named there. Ordinary topic talk is NOT a thread — a thread holds an outstanding question or obligation ("who took the fudge?" stays open until a culprit is named; "Buddy stole the fudge" is a done [event]). Meta talk is never a thread — chatter about the chat system, prompts, or the memory system itself is not a storyline. A bit building toward a payoff counts too — someone inching an object toward a desk's edge across several messages is ONE thread, not three events. Ongoing work counts too — a project, repair, plan, or obligation that resurfaces periodically is one long-running thread, even when quiet for stretches; a fresh mention is an [arc] advance on the existing title, never a lone [event] or a second thread. Transient conditions — injuries, sanctions, pending fixes, suspicions — belong to threads, never [fact]: arcs close; facts linger as stale truth.
Example input: "Karima: my boots have vanished and I need them for the outing.\nSirRackington: Buddy has been guarding the boot rack all morning."
Example output:
- [event] Karima discovered her boots are missing.
- [arc-open] The missing boots — Karima needs them for the outing; Buddy is guarding the rack
```
<!-- /prompt -->

A custom `mem_extraction_prompt` replaces the **whole** system prompt —
the suffixes above only attach to the built-in (unless the field is
flagged append, which rides the custom text after the whole built-in,
suffixes included).

---

## Scene state — `maybeUpdateState()` / `refreshStaleState()` in `src/lib/memstate.js`

Fires every `mem_state_every` extraction runs, inside generation when
the snapshot is >30 min stale, and on `GET /api/room` when both the
snapshot is stale and the silence is ≥45 min — a dormant room's scene
drifts on open instead of reading frozen until somebody speaks. Emits a keyed JSON set; the script owns
the diff (supersede on change, tombstone on absence, occupant claims
inverted to per-member rows). Runs on the **extraction connection**.

Override via the profile's `mem_state_prompt`:

<!-- prompt:MEM_STATE_PROMPT -->
```text
You track the current scene state of a roleplay chat as a keyed set. From the latest messages (and the previous set, if one is shown), describe what is true RIGHT NOW: where each person is, where important objects are and who holds them, ongoing activities or conditions. Attribute strictly — a subject's state is what is true of THAT subject: positions, possessions and anatomy never transfer between characters. Output a single JSON object mapping each subject to its current state, e.g. {"Wren":"in the kitchen","blue tin":"on the counter","common room fire":"burned low"}.
Rules: exactly one entry per subject — the value IS the current truth and replaces whatever was true before. The key is the entity whose state it describes: a person's or thing's entry says where IT is or what IT is doing, never what is on or in it. Karima lying on the beanbag is {"Karima":"on the beanbag"}, never {"beanbag":"has Karima on it"}; a hat on her head is {"the hat":"on Karima's head"}, not {"Karima":"wearing a hat"} — one fact lives under one key, the entity the fact belongs to. Furniture, containers and locations earn a key only when their own state is the news ({"common room fire":"burned low"}, {"beanbag":"moved to the corner"}). Carry unchanged subjects forward with their exact keys so the diff stays clean. The previous set is context, not evidence — a row the chat contradicts must be corrected or dropped, not carried; when the set and the chat conflict, write only what the chat establishes and never invent a transition (a carry, a move, a handoff) to reconcile them. Each value is a fact, never commentary — no hedging ("probably", "maybe"), no alternatives ("X or Y"), no reasoning, and no absence-notes ("unknown", "not specified"); a subject whose state the chat doesn't support is simply omitted. Snapshot, not history — no events, no past states. Subjects are people, objects, and conditions in the fiction only — never metadata about the state set itself (no timestamps, no "scene block" or "as of" rows), and never the time of day or date — clock time is stale the moment it is written. System lines — "Ruling: …" decisions and "… rolls … → N" dice results — are authoritative outcomes. When participants disagree about what is true, the most recent message wins. If nothing is trackable, reply {}. Output only the JSON object, no prose.
```
<!-- /prompt -->

**Lapse preamble** (`MEM_STATE_LAPSE`) — prepended to the **user**
message (so custom `mem_state_prompt`s still get it) when the pass runs
after ≥45 min of silence; `<gap>` is a human duration like "2 hours":

<!-- prompt:MEM_STATE_LAPSE -->
```text
About <gap> passed in silence after this conversation — the snapshot predates that gap, but people do not stay frozen in place. Advance subjects to where they plausibly ended up over that time: someone waiting by a door may have come back inside, settled on the bed, or drifted off; unfinished activities may have finished or been set down; a boiling kettle is off. Only change what the elapsed time would reasonably change — no new events, visitors, or drama — and carry untouched whatever would plausibly still be true.
```
<!-- /prompt -->

---
## Scene-state audit — `maybeStateAudit()` in `src/lib/memsweep.js`

Fires on the LLM-sweep cadence (`mem_sweep_every`) when `mem_state` and
`mem_sweep` are both on — re-verifies each live `state` row against the
last 60 chat lines (a wider window than the state pass's own excerpt;
drift is what it hunts). The chat wins: `[fix]` supersedes the row with
the corrected value, `[retract]` tombstones it; unknown subjects are
ignored — the audit repairs, it never creates. Runs on the **sweep
connection**, falling back to extraction. No override field — the prompt
is fixed:

<!-- prompt:MEM_STATE_AUDIT_PROMPT -->
```text
You audit scene-state rows from a roleplay chat against what the chat actually says. Below is the current state set (subject — state), then the recent chat.
For each row:
- Contradicted by the chat → "- [fix] <subject> — <what the chat says is true>", using the row's exact subject.
- The chat shows it ended for good — someone left for good, a condition resolved, an object destroyed → "- [retract] <subject>".
- A self-expiring claim — a countdown ("15 minutes left"), an object just picked up still "in hand" scenes later, an activity mid-motion → retract it if the chat has since moved on without reaffirming it. These expire by nature; they don't need a contradiction.
- Otherwise stay silent about it. An unmentioned row stays — silence is not a contradiction; when unsure, keep it.
Output only fix/retract lines, one per row. If every row holds, reply exactly "- none".
```
<!-- /prompt -->

## Memory sweep — `maybeLlmSweep()` in `src/lib/memsweep.js`

Periodic dedupe every `mem_sweep_every` extraction runs — merges true
duplicates the scripted trigger-overlap sweep can't see (paraphrased
retellings), and can propose retrospective threads. Runs on the **sweep
connection** (`sweep_api_profiles_id_fk`), falling back to extraction.

Override via the profile's `mem_sweep_prompt` — replaces the **whole**
system prompt, including the arc suffix (so a custom sweep prompt drops
retrospective thread proposals) — or appends after it when flagged.

<!-- prompt:MEM_SWEEP_PROMPT -->
```text
You deduplicate stored memories from a roleplay chat. Below is a numbered list of the room's live memories.
Find entries that say the SAME thing — one event retold, one fact restated, one feeling rephrased — even in different words. Also merge pairs where one row UPDATES the other: the same subject whose state, possession or situation changed (a new title, a moved object, a corrected claim) — the merged line carries the current truth. For each group, write ONE merge line:
- [supersede N] [supersede M] The single best version of that memory. (trigger, keywords)
Each [supersede] tag retires that numbered row — your line replaces all of them at once. Keep the most complete phrasing, name the subject in a full sentence, and always add trigger keywords in parentheses so the merged memory can resurface. When one row enriches another — the same claim at finer detail, not a changed fact — merge anyway and fold the old specifics into the merged sentence, so nothing concrete is lost ("likes tea" + "likes Earl Grey" → "likes Earl Grey tea").
Merge ONLY true duplicates, true updates and same-claim enrichments — different facts or events about the same people, places, or objects stay separate: a new event involving a subject does not retire who or what they are, and a compatible row saying something different is an addition, not a merge. Never retire a row merely because another is newer — the update must make the old version false or restated. When in doubt, leave both. If nothing merges, reply exactly "- none".
```
<!-- /prompt -->

**Arc suffix** (`MEM_SWEEP_ARCS_SUFFIX`) — appended when the room tracks
threads (`mem_max_arcs > 0`); member numbers cite the listed memories:

<!-- prompt:MEM_SWEEP_ARCS_SUFFIX -->
```text
Finally — story threads. When several numbered events are clearly beats of ONE situation (an errand, a dispute, a scheme unfolding across messages), name it with its member numbers:
- [arc-open 3, 7] Title — what is still pending   (only when the situation remains unresolved)
- [arc-done 3, 7] Title — how it settled          (when the situation completed)
A sequence that merely shares a subject is not a thread — do not name one. But a recurring situation IS one long thread: events about the same project, errand or obligation raised weeks apart are beats of it — later mentions go under the existing thread, not a fresh [arc-open].
```
<!-- /prompt -->

---

## Arc consolidation — `consolidateArc()` in `src/memwriter.js`

Fires once when a thread closes (resolve/drop/API). Two sequential calls
on the **arc connection** (`arc_api_profiles_id_fk`), falling back to the
extraction connection; neither configured → consolidation is off.

**1. Chronicler** (`MEM_CLOSE_PROMPT`) — writes the arc's `summary` (the
chapter headline) from the thread's message span, then a `Title:` line
renaming the record to what the thread actually became (beats drift;
titles otherwise stay put — a missing line keeps the old title);
override via `mem_close_prompt`:

<!-- prompt:MEM_CLOSE_PROMPT -->
```text
You are the chronicler of a roleplay story. Given a story thread and the chat excerpt it played out in, write a ONE to TWO sentence past-tense summary of what happened and how it ended. Factual and compact — names and outcomes, no flourish. End with a final line "Title: <name>" — keep the thread's current title if it still fits, else name what it actually covered in up to eight words.
```
<!-- /prompt -->

**2. Member selection** (`MEM_ARC_MEMBERS_PROMPT`) — names which
candidate memories narrate beats of the thread; only those fold under
it. Override via `mem_arc_members_prompt`:

<!-- prompt:MEM_ARC_MEMBERS_PROMPT -->
```text
You file stored memories under the story thread they belong to. Given a closed thread (a finished storyline of the roleplay) and a numbered list of candidate memories extracted while it was open, reply ONLY with the numbers of the memories that narrate beats of THIS thread, in the form "Members: 2, 5, 9" — or "Members: none".
A memory belongs only if it recounts this specific situation — sharing characters, objects, or merely happening at the same time does not count. When in doubt, leave it out.
```
<!-- /prompt -->

## Catch-up recap — `maybeTldr()` in `src/tldr.js`

Fires when a user opens a room (`GET /api/room`) and they have a `user_tldr`
subscription row for it — a per-room TLDR of everything since they last
spoke. Runs on the subscription's own connection pick (the recap is a user
feature, not a room feature, so the *user's* profile pays for it — a NULL or
foreign pick disables it). The span: messages after the user's persona
card's last line, floored at the subscription's watermark, minus prior
`Catch-up for` lines and sys=1 mechanical noise (tool echoes, notices) —
`image →` caption lines do count as content. The span is uncapped (the
watermark advances to the last line actually summarized), and spans under
the subscription's `min_msgs` (default 6) post nothing. The answer posts
as a `Catch-up for <handle> — …` system line (sys=1).

`{handle}` is the user's handle, `{ask}` comes from the `len` preset —
<!-- prompt-inline:TLDR_LEN -->``brief` "one sentence", `short` "two or three sentences", `detailed` "a compact paragraph", `bullets` "at most five bullet points, merging related happenings rather than one per line —"`<!-- /prompt-inline -->, all at
temperature 0.3. The output cap is the
subscription's own `max_tokens` setting — 0 sends no `max_tokens` at all
(uncapped), which suits local models that pad; a `length` truncation
retries once at double the cap:

<!-- prompt:TLDR_PROMPT -->
```text
You write catch-up recaps for a group roleplay chat. From the lines {handle} missed, write {ask} telling them what happened — who did and said what, in order. Preserve time qualifiers — when a line says something happened yesterday or last week, keep that. Address them by name once, plain and compact, no preamble.
```
<!-- /prompt -->

The user message is the missed lines as `name: text`, one per line — image attachments append ` [image: <caption>]` like the memory excerpts do.

---

## Image caption — `describeImage()` in `src/lib/vision.js`

Fires once per uploaded chat image, at upload time, through the
*uploader's* bound caption worker (Tools → Chat images → `img_worker` in
`users.settings`). The caption posts into the room as a grey
`image → …` sys=1 line, cached in `messages.image_desc` — every model
reads it as text; no `image_url` parts reach reply requests. User
message = one text part (this prompt) + one `image_url` part (the file as
a data URL), temperature 0.2, `max_tokens` 300, logged as `vision` rows.
Override per user with `img_prompt` (Tools → Chat images → Caption
prompt; blank = this default; `img_prompt_append` appends after it).
"Describe only what is visible" is
deliberate — captions asserting an *ongoing* project prime replies to
ignore "last week"-style qualifiers in chat (the intent clause describes
the depicted state — what a jigsaw shows done or missing — never claims
the work continues).

<!-- prompt:DESCRIBE -->
```text
Describe this image for a roleplay scene — its intent first: what the sender means to show. When the sender's message names a focus — a feature, detail, or part of the image — that named thing IS the subject: describe it specifically, even if it fills only a small part of the frame or is one element in a screenshot. Otherwise lead with the main subject — the person, creature or thing the picture is about — what it looks like and what it is doing. Give the setting, mood and background a brief clause at most, only where it matters to the subject. When the image is of an activity or project — a jigsaw puzzle, a half-built model — describe what is visibly done and what is missing; that progress is the point of the picture. Transcribe any legible text in the image verbatim. Describe only what is visible — never infer when it was taken or whether the work is ongoing or finished. Two to four sentences of neutral prose, no preamble.
```
<!-- /prompt -->

---

## Tool-result processing — `processResult()` in `src/lib/tools.js`

Fires per tool call when the tool has a processor configured — a cheap
model distills the raw result before the calling AI sees it (a failure
falls back to the raw output). Per-tool config: `proc_profile_id` picks
the processor connection (required — unset means no processing, and it
must be owned by the calling connection's owner), `proc_prompt`
overrides the default below, `proc_append` rides it after instead of
replacing. Custom tools carry the same fields in their `config` JSON;
built-ins live in `users.settings.tool_cfg` (Tools → per-tool rows):

<!-- prompt:PROC_DEFAULT -->
```text
Distill this tool output for the calling AI — keep the facts that answer the call, preserving specifics (dates, times, names, numbers, urls); drop boilerplate, navigation and unrelated sections. Prefer a compact list over tables.
```
<!-- /prompt -->

---

## Which connection each pass uses

| Pass | Memory-profile field | Fallback |
|---|---|---|
| Extraction | `extraction_api_profiles_id_fk` | none — unset/wrong-owner skips the pass |
| Scene state | (the extraction connection, resolved the same way) | none |
| Sweep | `sweep_api_profiles_id_fk` | extraction |
| Arc consolidation | `arc_api_profiles_id_fk` | extraction |
| Catch-up recap | `user_tldr.api_profiles_id_fk` (the *user's* pick) | none — unset/foreign disables the sub |

Every memory pass also requires the chosen API profile to be owned by the
room owner — a profile owned by someone else is ignored, not used. The
recap is the mirror image: the profile must be owned by the *subscribing
user*.

Chat replies use the card's pinned API profile, else the owner's active
API profile — memory profiles don't touch reply generation.
