# Story Threads (arcs)

**On this page:** [The lifecycle](#the-lifecycle) · [Why it matters](#why-it-matters) · [Managing threads](#managing-threads)

![The Stories page](../screenshots/stories.png)

A **story thread** is a named, tracked plotline — *"The missing map"*, *"The Alarm Lockout"*. Threads let the AI hold an ongoing storyline the way a person would: it knows what's underway, keeps nudging it forward, and can look back on it once it's done.

The **Stories** page lists them per room in two tabs — **Manual** (opened by you) and **Smart** (opened by the memory-writer).

## The lifecycle

- **Open** — the thread's title and current beat inject into every reply, so the bots keep the plotline warm. Extraction can open threads itself when it spots a storyline forming; you can also start one by hand with a title and a "what's underway" note.
- **Resolved / Dropped** — closing a thread runs a **consolidation**: the writer summarises the whole span into a short recap, and the memories that genuinely belong to that thread get folded under it.
- **Afterwards** — a closed thread injects an *"Earlier events:"* recap line when it becomes relevant again — when a title word or a folded memory's trigger comes up. The past resurfaces on demand instead of haunting every prompt.

## Why it matters

Without threads, a long storyline lives only as loose memories that may or may not trigger. With them, the AI keeps explicit track of *"this is happening"* while it's happening, and keeps a proper summary once it's over — which is also what makes months-long rooms workable: history collapses into recaps instead of piling up.

## Managing threads

![Editing a thread — title plus current beat](../screenshots/stories-edit.png)

- **New thread** — create one manually with a title and optional current-beat summary.
- Open threads are capped per room (the profile's *max tracked arcs* — 0 disables smart thread tracking entirely).
- Closing is a button on the thread; the consolidation pass runs in the background and the summary lands on the thread itself.
- Folded memories stop injecting standalone — they ride along inside their thread's recap. If you're auditing what got folded where, each closed thread lists its folded memories.
