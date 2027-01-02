// Agent Client Protocol (ACP) client — a card with `acp_command` set is a
// live agent, not an LLM character. Generation routes here instead of
// /chat/completions: the server spawns the command (`devin acp`,
// `ssh host devin acp`, any ACP stdio agent) as a subprocess and holds one
// session per (room, card). Because the agent process and its fs/terminal
// calls both execute on the BOLLOCKS host, the agent acts local to wherever
// the server runs — laptop, VPS, or Termux on a tablet.
//
// Wire format: JSON-RPC 2.0, newline-delimited over stdio.
//   client → agent requests:      initialize, session/new, session/prompt
//   client → agent notifications: session/cancel
//   agent → client requests:      session/request_permission, fs/*, terminal/*
//   agent → client notifications: session/update (chunks, tool calls, plans)
//
// Agent activity lands in the room as sys lines in the 'Name → … → …'
// convention (stype 'tool' — the per-device sys toggles cover it), and
// permission prompts are answered with the /allow, /deny, /stop slash
// commands resolved in routes/chat.js.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { db, MSG_SQL } from '../db.js';
import { pushMsg, msgById, sysSay, sayAs } from './sse.js';
import { VERSION } from './version.js';

const sessions = new Map(); // `${roomId}:${cardId}` -> session state
const PERM_TIMEOUT_MS = 5 * 60 * 1000;
const TERM_OUT_CAP = 1 << 20;
// A hung session/prompt wedges the per-session queue forever — every later
// turn piles up behind it and the card goes mute (#481). Generous default:
// long agent tasks are legit, a silent dead one is not.
const TURN_TIMEOUT_MS = Number(process.env.BOLLOCKS_ACP_TURN_TIMEOUT_MS) || 15 * 60 * 1000;
// On timeout we ask for a graceful session/cancel first — a turn parked on a
// lost wakeup can still abort cleanly and keep its context. Only a turn that
// ignores the cancel gets the subprocess killed.
const CANCEL_GRACE_MS = Number(process.env.BOLLOCKS_ACP_CANCEL_GRACE_MS) || 15 * 1000;
// Quiet-gap threshold for the "new conversation" nudge in the turn frame —
// matches the memory system's ~45min stale/lapse convention.
const GAP_NOTE_MS = 45 * 60 * 1000;
const fmtGap = ms => ms >= 36 * 36e5 ? `${Math.round(ms / 864e5)}d`
    : ms >= 90 * 60e3 ? `${Math.round(ms / 36e5)}h`
    : `${Math.round(ms / 60e3)}m`;

const postSys = (roomId, text) => msgById(sysSay(roomId, text, null, 'tool'));
const updateSys = (roomId, id, text) => {
    db.prepare('UPDATE messages SET text=? WHERE messages_id_pk=?').run(text, id);
    pushMsg(roomId, id, 'update');
};

const write = (s, obj) => { try { s.proc.stdin.write(JSON.stringify(obj) + '\n'); } catch { /* dead pipe */ } };
const respond = (s, id, result) => write(s, { jsonrpc: '2.0', id, result });
const respondErr = (s, id, message, code = -32603) => write(s, { jsonrpc: '2.0', id, error: { code, message } });
const notify = (s, method, params) => write(s, { jsonrpc: '2.0', method, params });
const request = (s, method, params) => new Promise((resolve, reject) => {
    const id = s.nextId++;
    s.pending.set(id, { resolve, reject });
    write(s, { jsonrpc: '2.0', id, method, params });
    if (s.proc.exitCode !== null || s.proc.killed) {
        s.pending.delete(id);
        reject(new Error('agent process is not running'));
    }
});

// The agent's fs calls resolve against the session's working dir and may
// not escape it — terminal access is the escape hatch (and that goes
// through the permission prompt like everything else).
const confined = (s, p) => {
    const abs = path.resolve(s.cwd, String(p || '.'));
    if (abs !== s.cwd && !abs.startsWith(s.cwd + path.sep))
        throw Object.assign(new Error(`path outside workspace: ${p}`), { code: -32602 });
    return abs;
};

const handleFs = (s, id, method, p) => {
    try {
        const file = confined(s, p?.path);
        if (method === 'fs/read_text_file') {
            let content = fs.readFileSync(file, 'utf8');
            const line = Number(p?.line), limit = Number(p?.limit);
            if (line > 0 || limit > 0) {
                const rows = content.split('\n');
                content = rows.slice(Math.max(0, (line || 1) - 1), limit > 0 ? (line || 1) - 1 + limit : undefined).join('\n');
            }
            respond(s, id, { content });
        } else {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, String(p?.content ?? ''));
            respond(s, id, null);
        }
    } catch (e) { respondErr(s, id, e.message, e.code || -32603); }
};

const handleTerm = (s, id, method, p) => {
    try {
        if (method === 'terminal/create') {
            const tid = `t${++s.termSeq}`;
            const env = { ...process.env };
            for (const e of p?.env || []) env[e.name] = e.value;
            // ACP's `command` is a shell line, not a bare binary —
            // `ls -ld "/x"` must run through sh. args, when an agent sends
            // them separately, append to that same line.
            const argv = (p?.args || []).map(String);
            const cmdline = argv.length
                ? `${p?.command} ${argv.map(a => `'${a.replace(/'/g, `'\\''`)}'`).join(' ')}`
                : String(p?.command);
            // Same fallback as spawnSession: for remote agents acp_cwd is the
            // AGENT's dir and may not exist here — a missing cwd makes spawn
            // fail ENOENT and the agent misreads it as "sh is missing" (#481).
            const termCwd = p?.cwd ? path.resolve(s.cwd, String(p.cwd)) : s.cwd;
            const proc = spawn('sh', ['-c', cmdline], {
                cwd: fs.existsSync(termCwd) ? termCwd : process.cwd(), env,
            });
            const t = { proc, out: '', cap: Number(p?.outputByteLimit) || TERM_OUT_CAP, truncated: false, exit: null };
            const eat = d => {
                const room = t.cap - t.out.length;
                if (room <= 0) { t.truncated = true; return; }
                t.out += d.toString('utf8', 0, room);
                if (d.length > room) t.truncated = true;
            };
            proc.stdout.on('data', eat);
            proc.stderr.on('data', eat);
            proc.on('exit', (code, signal) => { t.exit = { exitCode: code ?? undefined, signal: signal ?? undefined }; });
            proc.on('error', e => { t.out += `\n(spawn failed: ${e.message})`; t.exit = { exitCode: 127 }; });
            s.terms.set(tid, t);
            // The tool_call line only carries the agent's short title —
            // post the actual command so the room sees the real action.
            flushText(s);
            postSys(s.roomId, `${s.card.name} → $ → ${cmdline}`);
            return respond(s, id, { terminalId: tid });
        }
        const t = s.terms.get(String(p?.terminalId));
        if (!t) return respondErr(s, id, `unknown terminal ${p?.terminalId}`, -32602);
        if (method === 'terminal/output')
            return respond(s, id, { output: t.out, truncated: t.truncated, ...(t.exit ? { exitStatus: t.exit } : {}) });
        if (method === 'terminal/wait_for_exit') {
            const done = () => respond(s, id, { exitCode: t.exit?.exitCode ?? 0, signal: t.exit?.signal });
            t.exit ? done() : t.proc.once('exit', (code, signal) => { t.exit = { exitCode: code ?? 0, signal }; done(); });
            return;
        }
        if (method === 'terminal/kill') { t.proc.kill('SIGTERM'); return respond(s, id, null); }
        if (method === 'terminal/release') { s.terms.delete(String(p?.terminalId)); return respond(s, id, null); }
        respondErr(s, id, `unknown method ${method}`, -32601);
    } catch (e) { respondErr(s, id, e.message, e.code || -32603); }
};

const OPTION_LABEL = { allow_once: 'allow once', allow_always: 'allow always', reject_once: 'deny once', reject_always: 'deny always' };
const pickOption = (options, allow) =>
    options.find(o => o.kind === (allow ? 'allow_once' : 'reject_once'))
    || options.find(o => o.kind?.startsWith(allow ? 'allow' : 'reject'))
    || null;

const handlePermission = (s, id, p) => {
    const title = p?.toolCall?.title || 'an action';
    const options = p?.options || [];
    if (s.card.acp_perms === 'auto') {
        const opt = pickOption(options, true);
        postSys(s.roomId, `${s.card.name} → auto-allowed → ${title}`);
        return respond(s, id, opt
            ? { outcome: { outcome: 'selected', optionId: opt.optionId } }
            : { outcome: { outcome: 'cancelled' } });
    }
    const labels = options.map(o => o.name || OPTION_LABEL[o.kind] || o.optionId).join(' / ');
    flushText(s);
    const m = postSys(s.roomId, `${s.card.name} → permission → ${title} — reply /allow or /deny (${labels})`);
    // Concurrent requests coexist keyed by their request id — an agent can
    // legitimately ask twice at once (parallel tool calls) and a single
    // slot would strand the overwritten request forever (#481).
    s.permReqs.set(id, { options, msgId: m.id, timer: setTimeout(() => {
        if (!s.permReqs.delete(id)) return;
        updateSys(s.roomId, m.id, `${s.card.name} → permission → ${title} — timed out, denied`);
        respond(s, id, { outcome: { outcome: 'cancelled' } });
    }, PERM_TIMEOUT_MS) });
};

const TOOL_VERB = { execute: 'run', read: 'read', edit: 'edit', delete: 'delete', move: 'move', search: 'search', fetch: 'fetch', think: 'think', switch_mode: 'mode', other: 'tool' };

// Post whatever text the agent has said so far, in order — called before
// each non-text update so tool/plan/permission lines keep chronology
// instead of every word landing as one chunk at turn end (#497). The reply
// buffer only interleaves on normal turns — a swipe regen must return the
// whole reply to store as a variant.
const flushText = (s) => {
    if (s.thoughtBuf.trim()) {
        postSys(s.roomId, `${s.card.name} → thought → ${s.thoughtBuf.trim().slice(0, 800)}`);
        s.thoughtBuf = '';
    }
    if (!s.regenTurn && s.replyBuf.trim()) {
        sayAs(s.roomId, s.card.cards_id_pk ?? s.card.id, s.replyBuf.trim());
        s.flushedReply = true;
        s.replyBuf = '';
    }
};

const handleUpdate = (s, p) => {
    const u = p?.update;
    if (!u) return;
    if (u.sessionUpdate === 'agent_message_chunk') {
        if (u.content?.type === 'text') s.replyBuf += u.content.text || '';
    } else if (u.sessionUpdate === 'agent_thought_chunk') {
        if (u.content?.type === 'text') s.thoughtBuf += u.content.text || '';
    } else if (u.sessionUpdate === 'tool_call') {
        flushText(s);
        const verb = TOOL_VERB[u.kind] || 'tool';
        // locations carries the file paths a read/edit/move touches —
        // append them so the room sees the target, not just the verb.
        const locs = (u.locations || []).map(l => l.path).filter(Boolean).slice(0, 3).join(', ');
        const title = `${u.title || '…'}${locs ? ` — ${locs}` : ''}`;
        const id = postSys(s.roomId, `${s.card.name} → ${verb} → ${title}`).id;
        s.tools.set(u.toolCallId, { id, verb, title });
    } else if (u.sessionUpdate === 'tool_call_update') {
        flushText(s);
        const t = s.tools.get(u.toolCallId);
        if (t && u.status && u.status !== 'in_progress' && u.status !== 'pending')
            updateSys(s.roomId, t.id, `${s.card.name} → ${t.verb} → ${u.title || t.title} → ${u.status}`);
    } else if (u.sessionUpdate === 'plan') {
        flushText(s);
        const lines = (u.entries || []).map(e => `${e.status === 'completed' ? '☑' : e.status === 'in_progress' ? '▸' : '☐'} ${e.content}`);
        if (lines.length) postSys(s.roomId, `${s.card.name} → plan → ${lines.join('\n')}`);
    }
};

const onLine = (s, line) => {
    if (process.env.BOLLOCKS_ACP_DEBUG) console.error('[acp]', line.slice(0, 500));
    let msg; try { msg = JSON.parse(line); } catch { return; }
    s.lastActivity = Date.now();
    if (msg.id !== undefined && msg.method) {
        // Agent → client request.
        if (msg.method === 'session/request_permission') return handlePermission(s, msg.id, msg.params);
        if (msg.method?.startsWith('fs/')) return handleFs(s, msg.id, msg.method, msg.params);
        if (msg.method?.startsWith('terminal/')) return handleTerm(s, msg.id, msg.method, msg.params);
        return respondErr(s, msg.id, `unsupported method ${msg.method}`, -32601);
    }
    if (msg.id !== undefined) {
        const p = s.pending.get(msg.id);
        if (!p) return;
        s.pending.delete(msg.id);
        return msg.error ? p.reject(new Error(msg.error.message || 'agent error')) : p.resolve(msg.result);
    }
    if (msg.method === 'session/update') handleUpdate(s, msg.params);
};

async function spawnSession(roomId, card) {
    const key = `${roomId}:${card.cards_id_pk ?? card.id}`;
    const s = {
        key, roomId, card, proc: null, sessionId: null,
        cwd: path.resolve(card.acp_cwd || process.cwd()),
        nextId: 1, pending: new Map(), buf: '',
        replyBuf: '', thoughtBuf: '', lastMsgId: 0, greeted: false, lastPromptAt: 0,
        permReqs: new Map(), tools: new Map(), terms: new Map(), termSeq: 0,
        queue: Promise.resolve(), dead: false, exitReason: null, turnActive: false, lastActivity: 0,
    };
    // The spawn dir only needs to exist HERE — for a remote command
    // (nc/ssh to an agent host) acp_cwd names the AGENT's dir, which may
    // not exist in this container at all. Fall back to the server's cwd;
    // session/new still hands the agent s.cwd.
    const local = s.local = fs.existsSync(s.cwd);
    const spawnCwd = local ? s.cwd : process.cwd();
    s.proc = spawn('sh', ['-c', card.acp_command], { cwd: spawnCwd, stdio: ['pipe', 'pipe', 'inherit'] });
    s.proc.on('error', e => { s.dead = true; postSys(roomId, `${card.name} → couldn't start → ${e.message}`); });
    s.proc.on('exit', () => {
        s.dead = true;
        if (sessions.get(key) === s) sessions.delete(key);
        for (const [, p] of s.pending) p.reject(new Error(s.exitReason || 'agent exited'));
        s.pending.clear();
        for (const t of s.terms.values()) t.proc.kill('SIGTERM');
        for (const [, pr] of s.permReqs) clearTimeout(pr.timer);
        s.permReqs.clear();
    });
    s.proc.stdout.setEncoding('utf8');
    s.proc.stdout.on('data', d => {
        s.buf += d;
        let i;
        while ((i = s.buf.indexOf('\n')) >= 0) {
            const line = s.buf.slice(0, i); s.buf = s.buf.slice(i + 1);
            if (line.trim()) onLine(s, line);
        }
    });
    // A remote card's work happens on ITS host: when acp_cwd isn't a
    // local dir we don't advertise fs/terminal, so the agent uses its own
    // tools and BOLLOCKS is only the text pipe. Serving them anyway would
    // silently act on the wrong filesystem (and a remote cwd also made
    // terminal/create spawn ENOENT — the 'shell unavailable' misread).
    const clientCapabilities = local
        ? { fs: { readTextFile: true, writeTextFile: true }, terminal: true }
        : { fs: { readTextFile: false, writeTextFile: false }, terminal: false };
    const init = await request(s, 'initialize', {
        protocolVersion: 1,
        clientInfo: { name: 'bollocks', version: VERSION },
        clientCapabilities,
    });
    const made = await request(s, 'session/new', { cwd: s.cwd, mcpServers: [] });
    s.sessionId = made.sessionId;
    s.agentInfo = init?.agentInfo;
    // The remote agent already holds this room's history on its own side —
    // deliver only what hasn't been sent, starting with the line that
    // triggered this spawn. Seeding just before the newest sys=0 line keeps
    // the `> lastMsgId` fetch honest without replaying scrollback the far
    // side already has (the old lastMsgId=0 replayed the room's OLDEST 30
    // lines — the agent answered ancient history and never saw the trigger).
    const tail = db.prepare('SELECT MAX(messages_id_pk) m FROM messages WHERE rooms_id_fk=? AND IFNULL(sys,0)=0')
        .get(roomId).m || 0;
    s.lastMsgId = Math.max(0, tail - 1);
    sessions.set(key, s);
    return s;
}

const spawning = new Map(); // key -> in-flight spawnSession promise

// Zombie transport: an nc/ssh whose remote died can linger with stdin
// held open, so a running proc doesn't prove the pipe works. A spec-legal
// unknown method gets -32601 back from anything alive — any reply at all
// is liveness; silence within PROBE_MS means the pipe is dead.
const PROBE_MS = Number(process.env.BOLLOCKS_ACP_PROBE_MS) || 5000;
const probe = s => new Promise(resolve => {
    const done = ok => { clearTimeout(timer); s.pending.delete(id); resolve(ok); };
    const timer = setTimeout(() => done(false), PROBE_MS);
    const id = s.nextId++;
    s.pending.set(id, { resolve: () => done(true), reject: () => done(true) });
    write(s, { jsonrpc: '2.0', id, method: 'bollocks/probe' });
});

async function ensure(roomId, card) {
    const key = `${roomId}:${card.cards_id_pk ?? card.id}`;
    const s = sessions.get(key);
    if (s && !s.dead) {
        s.card = card; // fresh card fields each turn
        // Only probe an idle session — an agent that can't interleave
        // requests mid-turn would fail the probe while healthy, and a
        // wedged in-flight turn is already the watchdog's job.
        if (!s.turnActive && !(await probe(s)))
            s.proc.kill('SIGKILL'); // zombie — the exit handler drops the session
        if (!s.dead) return s;
    }
    if (spawning.has(key)) return spawning.get(key);
    const p = spawnSession(roomId, card)
        .catch(e => { postSys(roomId, `${card.name} → couldn't start → ${e.message}`); throw e; })
        .finally(() => spawning.delete(key));
    spawning.set(key, p);
    return p;
}

// One prompt turn at a time per session — later turns queue behind the
// running one so a mid-task say still lands as the next prompt.
const enqueue = (s, fn) => {
    const run = s.queue.then(fn);
    s.queue = run.catch(() => {});
    return run;
};

// Agent reply for the generateReply funnel. Sends the room lines the
// session hasn't seen yet ("Name: text" — the transcript format the
// room already uses), streams the agent's tool calls and plan into the
// room as sys lines, and returns the accumulated reply text.
export async function acpReply(roomId, card, beforeId) {
    const s0 = await ensure(roomId, card);
    return enqueue(s0, async () => {
        // Re-resolve inside the queued turn: if the session died while this
        // turn waited (watchdog kill, remote exit), ensure() spawns a fresh
        // one rather than bouncing every queued say off a corpse.
        const s = await ensure(roomId, card);
        let text, newLast;
        if (beforeId) {
            // Swipe/regen: the room can't rewind the agent's own session —
            // ask for another take on its last answer instead.
            text = `(${card.name}, your previous answer was rejected — answer the last message again, differently.)`;
        } else {
            // Newest-30 undelivered, chronological — a gap over 30 keeps the
            // tail (and the trigger line) rather than replaying from the far
            // end of the backlog.
            const rows = db.prepare(MSG_SQL + ` WHERE m.rooms_id_fk=? AND m.messages_id_pk>? AND IFNULL(m.sys,0)=0
                ORDER BY m.messages_id_pk DESC LIMIT 30`).all(roomId, s.lastMsgId).reverse();
            // Not committed to lastMsgId yet — advancing before the prompt
            // resolves means a timed-out/cancelled turn eats lines it never
            // delivered; the next turn replays them.
            newLast = rows.length ? rows.at(-1).id : s.lastMsgId;
            const lines = rows.map(m => `${m.name}: ${m.text}${m.image ? ' [image]' : ''}`);
            // Every turn gets a frame, not just the first — after idle or a
            // run of task work, a bare "Name: text" line reads as noise in the
            // task transcript rather than a new conversational turn. A long
            // quiet gap says so outright — the session still holds the last
            // task's context, and a vague line ("…too") otherwise reads as a
            // continuation of it.
            const gapMs = Date.now() - s.lastPromptAt;
            const gapNote = s.lastPromptAt && gapMs >= GAP_NOTE_MS
                ? ` It's been ~${fmtGap(gapMs)} since your last reply — treat these as a new conversation unless they clearly continue what you were doing.`
                : '';
            const intro = s.greeted
                ? `[New room messages — reply as ${card.name}, a member of this chat.${gapNote}]\n\n`
                : `[This is the BOLLOCKS group chat "${db.prepare('SELECT name FROM rooms WHERE rooms_id_pk=?').get(roomId)?.name || roomId}" — you are ${card.name}. ` +
                  `Lines arrive as "Name: text"; what you reply posts to the room. Working directory: ${s.cwd}. ` +
                  // A remote agent (nc/ssh command) can resume with its own
                  // context — the bollocks side sees a fresh session, the
                  // far side may still hold yesterday's task.
                  `If you already have work in progress, park it — the lines below are the room's current turn unless they clearly continue it. ` +
                  `Make tool calls one at a time — a parallel batch can stall this channel.]\n\n`;
            s.greeted = true;
            // The card's prompt overrides wrap the lines on every turn —
            // system_prompt goes first, post_history_instructions last.
            const sysp = (card.system_prompt || '').trim();
            const phist = (card.post_history_instructions || '').trim();
            text = (sysp ? `[${sysp}]\n\n` : '') + intro +
                (lines.join('\n') || `(Say hello — you're ${card.name}.)`) +
                (phist ? `\n\n[${phist}]` : '');
        }
        s.replyBuf = ''; s.thoughtBuf = ''; s.tools.clear();
        s.regenTurn = !!beforeId; s.flushedReply = false;
        // Turn watchdog, two stages: on timeout a session/cancel first — a
        // wedged turn that still has a live scheduler aborts gracefully and
        // keeps the session (and its context) alive. A turn that ignores the
        // cancel gets SIGKILL after the grace window; the exit handler drops
        // the session and rejects the pending prompt with exitReason, so the
        // next trigger spawns fresh instead of queueing behind a corpse. The
        // sys lines are posted here because trigger-path errors only hit the
        // server log, not the room.
        const span = TURN_TIMEOUT_MS >= 60000 ? `${Math.round(TURN_TIMEOUT_MS / 60000)}m` : `${Math.round(TURN_TIMEOUT_MS / 1000)}s`;
        let killTimer = null;
        const watchdog = setTimeout(() => {
            postSys(roomId, `${card.name} → turn timed out after ${span} — cancelling the turn`);
            notify(s, 'session/cancel', { sessionId: s.sessionId });
            killTimer = setTimeout(() => {
                if (s.dead || !s.pending.size) return;
                const grace = CANCEL_GRACE_MS >= 1000 ? `${Math.round(CANCEL_GRACE_MS / 1000)}s` : `${CANCEL_GRACE_MS}ms`;
                s.exitReason = `didn't answer the cancel after ${grace} — restarting agent`;
                postSys(roomId, `${card.name} → ${s.exitReason}`);
                s.proc.kill('SIGKILL');
            }, CANCEL_GRACE_MS);
        }, TURN_TIMEOUT_MS);
        let result;
        s.turnActive = true;
        s.lastPromptAt = Date.now();
        try {
            result = await request(s, 'session/prompt', {
                sessionId: s.sessionId, prompt: [{ type: 'text', text }],
            });
        } finally { s.turnActive = false; clearTimeout(watchdog); clearTimeout(killTimer); }
        s.lastMsgId = newLast ?? s.lastMsgId; // prompt resolved — the lines are delivered
        const reply = s.replyBuf.trim();
        if (s.thoughtBuf.trim()) {
            postSys(roomId, `${card.name} → thought → ${s.thoughtBuf.trim().slice(0, 800)}`);
            s.thoughtBuf = '';
        }
        // Same contract as the LLM path — a turn that said nothing at all
        // throws rather than landing a blank message; text already posted
        // mid-turn by flushText counts as having spoken.
        if (!reply && !s.flushedReply) {
            postSys(roomId, `${card.name} → finished ${result?.stopReason ? `(${result.stopReason}) ` : ''}with nothing to say`);
            throw new Error('agent returned nothing');
        }
        return reply;
    });
}

// /allow /deny — answer the oldest pending permission prompt of the
// room's agent (requests queue FIFO). Returns the resolved option's
// label for the confirmation sys line.
export function answerPermission(roomId, allow) {
    for (const s of sessions.values()) {
        if (s.roomId !== roomId || s.dead || !s.permReqs.size) continue;
        const id = s.permReqs.keys().next().value;
        const { options, msgId, timer } = s.permReqs.get(id);
        const opt = pickOption(options, allow);
        s.permReqs.delete(id);
        clearTimeout(timer);
        respond(s, id, opt
            ? { outcome: { outcome: 'selected', optionId: opt.optionId } }
            : { outcome: { outcome: 'cancelled' } });
        const label = opt ? (opt.name || OPTION_LABEL[opt.kind] || opt.optionId) : 'cancelled';
        if (msgId) updateSys(roomId, msgId, `${s.card.name} → permission → ${allow ? 'allowed' : 'denied'} (${label})`);
        return label;
    }
    return null;
}

// /stop — cancel the room agents' in-flight turns.
export function stopAgent(roomId) {
    let hit = false;
    for (const s of sessions.values()) {
        if (s.roomId !== roomId || s.dead) continue;
        notify(s, 'session/cancel', { sessionId: s.sessionId });
        hit = true;
    }
    return hit;
}

// Agents page — a serializable snapshot of every live session for a card
// (or all of them): which room, whether a turn is in flight, how many
// permission prompts wait, and when anything last came over the wire.
export function acpSessions(cardId) {
    const out = [];
    for (const [key, s] of sessions) {
        if (cardId && !key.endsWith(`:${cardId}`)) continue;
        out.push({
            roomId: s.roomId, cardId: s.card.cards_id_pk ?? s.card.id,
            sessionId: s.sessionId, agent: s.agentInfo || null, cwd: s.cwd,
            dead: !!s.dead, turnActive: !!s.turnActive,
            permsPending: s.permReqs.size, terms: s.terms.size,
            lastActivity: s.lastActivity || null, exitReason: s.exitReason || null,
        });
    }
    return out;
}

// Agents page Wake — spawn + initialize the session without a prompt, so
// the page shows the agent live before anyone speaks to it.
export function wakeAgent(roomId, card) { return ensure(roomId, card); }

// Agents page Stop — drop one card's session in one room.
export function killSession(roomId, cardId) {
    const key = `${roomId}:${cardId}`;
    const s = sessions.get(key);
    if (s && !s.dead) s.proc.kill('SIGTERM');
    sessions.delete(key);
}

// Card deleted — its subprocesses go with it.
export function killCardSessions(cardId) {
    for (const [key, s] of sessions) {
        if (!key.endsWith(`:${cardId}`) || s.dead) continue;
        s.proc.kill('SIGTERM');
        sessions.delete(key);
    }
}

// Room deleted — every agent session it held goes too.
export function killRoomSessions(roomId) {
    for (const [key, s] of sessions) {
        if (s.roomId !== roomId || s.dead) continue;
        s.proc.kill('SIGTERM');
        sessions.delete(key);
    }
}

// The server exiting shouldn't orphan agent subprocesses.
process.on('exit', () => {
    for (const s of sessions.values()) if (!s.dead) s.proc.kill('SIGTERM');
});
