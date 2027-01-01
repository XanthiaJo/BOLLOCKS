# Characters

**On this page:** [The fields](#the-fields) · [Guided vs raw](#guided-vs-raw) · [Your persona](#your-persona) · [Importing SillyTavern cards](#importing-sillytavern-cards) · [The References panel](#the-references-panel) · [Tips for newcomers](#tips-for-newcomers)

![The character editor](../screenshots/character-editor.png)

A **character** in BOLLOCKS is a *card*: a sheet of text fields the server turns into a system prompt whenever that character speaks. Cards are user-owned — you edit yours, other people can't.

## The fields

![The new-character wizard, step 1](../screenshots/character-wizard.png)

| Field | What it does |
|---|---|
| **Name** | Their speaking name. Messages from them show it; in *named* trigger rooms it's what summons them. |
| **Nicknames** | Comma-separated aliases — also summon them, and get stripped from `Name:`-style reply prefixes. |
| **Description** | The big free-text block: who they are, how they look, their deal. |
| **Personality** | Traits and temperament. The guided editor compiles sliders/questions into a neat labeled version of this. |
| **Scenario** | The situation the scene starts in. |
| **First message** | Their greeting — what they open with. |
| **Example dialogue** | Sample exchanges showing their voice — heavily influences style. |
| **System prompt** | Replaces the built-in "You are…" instruction. Advanced; blank is fine. |
| **Post-history instructions** | A note injected right before the reply ("stay in character", formatting rules…). |
| **API profile** | Pin this character to a specific connection instead of your active default. |

Only **name** really matters to start; an evocative one-paragraph description carries a bot surprisingly far.

## Guided vs raw

![The advanced editor — every card field, collapsible](../screenshots/character-raw.png)

The editor has two modes over the same text:

- **Guided** — trait sliders (shy↔confident, serious↔playful, …), chip lists for likes/dislikes/hobbies/speech quirks, and dialogue rows for examples. It compiles everything into the card's text fields.
- **Raw** — the underlying textareas, for people who want to hand-write the fields (or paste a SillyTavern card's contents).

Both edit the same card and round-trip cleanly — flip between them any time.

## Your persona

You appear in rooms through a card too. On the Characters page, the **★** button marks a card as your **persona** — that's who you speak as, and how the bots perceive you. No persona? You post as a plain name.

## Importing SillyTavern cards

**Import card…** accepts a character `.png` (ST v1/v2) — description, personality, scenario, greeting, and example dialogue all come across, plus the picture as the avatar. Exports work the other way too, so cards stay portable.

## The References panel

![References — everywhere Wren is mentioned](../screenshots/character-refs.png)

On a card's page, *References* lists every place the character is mentioned — rooms they're in, memories about them, world entries naming them. Handy before deleting or for a quick "where has Buddy been seen" audit.

## Tips for newcomers

- **Voice lives in example dialogue.** Two or three short exchanges in their voice do more than a page of adjectives.
- **Nicknames are functional.** If a character is often called "Rack" but the card says "Sir Rackington", add it — named-trigger rooms and reply-prefix stripping both use it.
- **Keep the first message in-voice.** It's the opener everyone reads.
