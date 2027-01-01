# FAQ & troubleshooting

**On this page:** [The AI won't reply](#the-ai-wont-reply) · [The AI doesn't remember things](#the-ai-doesnt-remember-things) · [Who can see my API key?](#who-can-see-my-api-key) · [Who can edit things?](#who-can-edit-things) · [It's expensive / slow — how do I cut costs?](#its-expensive--slow--how-do-i-cut-costs) · [I attached a picture — why is it a grey line?](#i-attached-a-picture--why-is-it-a-grey-line) · [Can the AI look things up?](#can-the-ai-look-things-up) · [Mobile?](#mobile) · [How do updates work?](#how-do-updates-work) · [Multiple people on one server?](#multiple-people-on-one-server) · [Can friends join from outside my Wi-Fi?](#can-friends-join-from-outside-my-wi-fi)

## The AI won't reply

Run down this checklist — it's almost always one of these:

1. **Trigger mode** — if the room's AI trigger is *Manual only*, bots never speak on their own; use **NPC ▸** or switch the mode.
2. **Is the character in the room?** Check Members → *In this chat*.
3. **Connection** — is an API profile *active*? Does the card pin a different (broken) one? Test the model id — **Models ▾** on Settings → Connections lists what the endpoint actually offers.
4. **Named trigger, wrong name** — in *Only when named* mode, the message must contain the card's name or a nickname. Check the card's Nicknames field.
5. **Talkativeness** — a member at 0% will never volunteer.
6. **The request failed** — Log tab → *Prompt log* shows the last 50 requests and their errors (`http 401`, truncated, etc.). An admin can also check the server console.

## The AI doesn't remember things

- Is a **memory profile** assigned to the room (Options → *Smart memory*)? `Disabled` = nobody's writing memories.
- Is the profile's **extraction profile** set? It's required, and must belong to the *room owner* — a guest owner's room using *your* profile won't run.
- Memory extraction runs every N messages — have N new messages actually landed?
- Stored but never surfacing? Its **trigger keywords** may never match. Canon memories (no triggers) always inject — or widen the triggers.
- Check the Log tab → *Last saved memory* — if nothing lands there, the writer isn't running.

## Who can see my API key?

The key is stored server-side and only ever sent to the LLM provider — never to other clients. Other users' browsers can't read it; admins manage accounts, not keys.

## Who can edit things?

![The Admin page — user management](../screenshots/admin.png)

- Cards, API/injection profiles, memory profiles: **their owner** only.
- Rooms: the **room owner** controls membership and settings; `/ruling` is owner-only too.
- Memories: shared ones follow room access; per-card memories belong to the card's owner.

## It's expensive / slow — how do I cut costs?

- Point the memory-writer at a **cheap model** (it's the chattiest caller — runs in the background).
- Raise *extract every N messages*, lower *generation budget*.
- Turn on **injection refresh** (skip memory blocks on some replies) and trim the injection budgets.
- Cap the room's **max prompt tokens**.
- Watch for reasoning models silently burning tokens — `{"reasoning":{"enabled":false}}` in *Extra body*.

## I attached a picture — why is it a grey line?

Images reach the AI as words: the moment you attach one, your bound **caption worker** (Tools → Chat images) describes it once, and the caption posts as a grey `image → …` line every model — and the catch-up recaps — can read. No worker bound = no attach button.

## Can the AI look things up?

Yes, with tools — bind `web_search` (needs a search backend) or `get_time` to a connection on the [Tools](Tools.md) page. You can also write custom HTTP tools there.

## Mobile?

The whole UI is responsive — install it as a PWA (browser menu → *Install app* / *Add to home screen*) for its own icon, plus the unread-count app badge. Composer buttons like the emoji picker are desktop-oriented and can be hidden per device in Options.

## How do updates work?

The version badge (next to the logo in the top nav) checks for updates. Pulling an update applies the new code to the running server. Releases ship on GitHub with a docker bundle, source zip, and the Android APKs (the browser-shell client and the phone-as-host server).

## Multiple people on one server?

Yes — it's a multiplayer app. Admin → create accounts; each user brings their own personas, cards, and API profiles, and any mix of humans and bots can share a room. Whoever *owns the room* supplies the memory-writer's connection.

## Can friends join from outside my Wi-Fi?

Yes — that is the [Playing Online](Playing-Online.md) page: Tailscale (private, recommended), Cloudflare Tunnel (a real https link), a VPS, or port forwarding. Read the risks section before the last one — a public login page wants real passwords and HTTPS.
