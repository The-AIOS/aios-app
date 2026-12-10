/**
 * The spawn-inbox README — written by whoever implements the dispatch.
 *
 * `~/.aios/spawn-inbox/` is machine-local runtime state, so nothing in the
 * framework tree can ship this doc. That constraint is the feature: the
 * component that fulfils the requests is the only thing documenting them, so
 * the doc cannot drift from the handler. Glass does this in `activate()`; the
 * App does it beside the same `mkdirSync`, so an operator with NO IDE and NO
 * Glass extension still finds the contract in the directory.
 *
 * Two writers, one file — hence `shouldWrite`. Both sides write only when the
 * content actually differs (Glass since 0.4.5; it does NOT rewrite blindly on
 * every activation), so neither churns the mtime. The App still defers to a
 * CURRENT Glass-stamped doc — the verbs are identical either way — and never
 * touches a file it doesn't recognise.
 *
 * INBOX_CONTRACT is a shared number: Glass emits the same
 * `aios-spawn-inbox: contract N` trailer, and a change to the verbs or fields
 * must bump BOTH sides in the same push, or staleness detection is meaningless.
 * Glass's deference test matches the literal phrase "written by AIOS Glass" in
 * our stamp, and ours matches theirs — treat both substrings as interop
 * contract, not prose, and tell the other side before changing what you match.
 */

import { INBOX_CONTRACT } from './sendQueue';

export { INBOX_CONTRACT };

const MARK = 'aios-spawn-inbox: contract';

/** Machine-readable trailer: lets a later version recognise its own doc. */
export function readmeStamp(contract: number = INBOX_CONTRACT): string {
  return `<!-- ${MARK} ${contract} · written by AIOS App -->`;
}

/**
 * Write policy, as a pure decision so it can be tested without touching disk.
 *
 * - absent                  → write (the case that matters: no Glass, no IDE)
 * - ANY stamp, older contract → write; it predates a verb/field change
 * - Glass, current or newer   → skip; the verbs are identical and Glass keeps it fresh
 * - ours, current             → skip unless the body changed (upgrades propagate, no churn)
 * - Glass with no contract    → skip (pre-0.4.5; clobbering starts a flicker — see below)
 * - anything else             → skip; never clobber a hand-edited or unknown doc
 */
export function shouldWrite(existing: string | undefined, ours: string): boolean {
  if (!existing || !existing.trim()) return true;

  // Identity and contract are matched INDEPENDENTLY: keying on the exact trailer
  // layout would break on a separator change in either codebase.
  const stamped = new RegExp(`${MARK}\\s+(\\d+)`, 'i').exec(existing);
  const byGlass = /written by aios glass/i.test(existing);
  const byApp = /written by aios app/i.test(existing);

  if (stamped) {
    const theirs = Number(stamped[1]);
    // Never DOWNGRADE: a doc declaring a higher contract than we implement is the
    // accurate one, whoever wrote it — stomping it replaces correct instructions with
    // stale ones. (Glass's shouldWriteDoc enforces the same rule from its side.)
    if (theirs > INBOX_CONTRACT) return false;
    // Older contract than ours means the doc predates a verb/field change, so it
    // is stale whoever wrote it — replace it rather than treat it as current.
    if (theirs < INBOX_CONTRACT) return true;
    if (byGlass) return false;                        // current Glass doc — defer
    if (byApp) return existing.trim() !== ours.trim(); // ours — rewrite only if the body moved
    return false;                                     // stamped by something else — leave it
  }

  // Glass before 0.4.5 stamped no contract. Deliberately defer rather than assume
  // stale: that Glass rewrites whenever content differs, so clobbering it would
  // start a launch-for-launch flicker between the two surfaces. Once both sides
  // emit the trailer, the check above does the real work.
  if (byGlass) return false;
  return false;   // hand-edited or unknown writer — never clobber
}

/**
 * The doc. Contract sections are fulfiller-agnostic on purpose — an agent may be
 * fulfilled by the App or by Glass, and must not learn a surface-specific dialect.
 * Mechanism is stated only where the two genuinely differ.
 */
export function buildInboxReadme(appVersion: string): string {
  return `# The AIOS spawn-inbox — the command bus

_Written by AIOS App v${appVersion} on startup. **Do not edit** — it is rewritten to match the handler actually running._

Drop a \`*.json\` file in this directory and a trusted AIOS surface fulfils it **natively** — the App opens a real session pane; Glass, if installed, uses \`vscode.createTerminal\`. Either way: no synthetic keystrokes, no permission gate. The file is **consumed (deleted)** on pickup.

Why this exists: Claude's auto-mode classifier gates agent-invoked \`spawn\`/\`spawn-kill\` (they read as "launch/kill an autonomous agent"), and an agent cannot author its own autonomy grant. So an agent *requests*, and a surface the human already trusts acts. **Request, don't spawn.**

## Four verbs

**spawn** (the default — no \`action\` key) — launch a named session:

    { "name": "designer", "task": "design the hero", "tier": "fast" }

- \`task\` — optional first prompt. \`"model": "<id>"\` **or** \`"tier": "<rung>"\` — optional, routes the worker by cognitive load.
- **The rung names are not listed here on purpose.** This file used to name a closed set of two, went stale when the ladder grew, and then contradicted the handler beside it — while \`CLAUDE.md\` points sessions at this file as the protocol's authority. So an agent reading the authority would have concluded the current rungs were invalid. Ask the one table instead: **\`~/aios/hooks/pipeline/resolve-tier --list\`** prints every rung and what it resolves to, and \`MODEL-ROUTING.md\` says what each is *for*. An unknown rung is refused with a dead letter that lists the valid ones, so a guess is safe — it fails loudly rather than falling back.
- \`cwd\` — optional, **App only**, and only ever the AIOS folder: a bus session always starts there, so it loads the AIOS's own \`CLAUDE.md\`, context floor and limits. Any other folder is dead-lettered naming it. Leave it out (that is the AIOS folder); to work in a repo, list the repo in \`addDirs\`. **Glass dead-letters a request carrying \`cwd\`** unless the App is running, in which case Glass hands it to the App; a sender can pin \`"surface": "app"\`.
- \`addDirs\` — optional, **App only**: more directories the session may work in, each passed to \`claude\` as its own \`--add-dir\`, e.g. \`"addDirs": ["/Users/<you>/dev/repo"]\`. Use it to start in the framework root and still reach a repo, so the worker is not stopped asking for permission to read it. Every entry must be absolute, an existing directory, inside your home once symlinks are resolved, and none of: your home folder itself, a hidden folder (a name starting with a dot), \`~/Library\` or AppData, the AIOS folder, a folder inside it or one containing it. At most 16. Because these paths are typed into the session's shell, a control character is refused everywhere, and on Windows (PowerShell) so is an apostrophe. One bad entry dead-letters the whole request naming it (\`addDirs[1] '…'\`). The session never opens with the others only. Absent or \`[]\` = none, as before. Glass does not honour it, so send \`"surface": "app"\` with it.
- \`group\` — optional, **App only**: the name of a tab group to open the new session in, e.g. \`"group": "Release"\`. The App puts the session's tab in the group with that name (matched without regard to case), and creates the group, with the next free colour, when none has that name. At most 40 characters; control characters become spaces. A value that is not a non-empty string is ignored and logged, never refused: a worker outside its group is still the right worker. An optional \`color\` beside it (one of grey, blue, indigo, purple, pink, coral, orange, yellow, lime, green, cyan, brown; \`red\` reads as coral) is the colour the group gets when this request creates it; it never recolours an existing group, and an unknown value falls back to the next free colour (App 0.17). It also applies to a \`resume\` that reopens a closed session; a session that is already running keeps its tab where it is. Glass has no tab groups, so when the App is running Glass hands a request carrying \`group\` to the App, and otherwise starts the session without a group and logs it. Needs AIOS App 0.15.0 / Glass 0.5.16.
- A name that is already live is *revealed*, never duplicated.
- No \`task\` still bootstraps **when the App fulfils the request** — it sends a first prompt, so the worker runs its Session Start Ritual on turn one instead of sitting idle. Glass boots the session and leaves it at the prompt (the ritual fires on the first turn, and there is no first turn). Pass a \`task\` when you need one rather than relying on a bootstrap the other surface doesn't perform.

**send** — deliver a prompt into a LIVE session:

    { "action": "send", "name": "designer", "prompt": "ship it" }

**kill** — close that session (shell + claude + respawn loop):

    { "action": "kill", "name": "designer" }

- **Conditional kill** (\`expect\`, AIOS App): say what you saw when you decided the session was done, and the App checks it immediately before killing. That reduces the risk of killing a session someone just wrote to; it does not remove it. If the session changed since, it is **left running** and the request is archived with the reason in \`_archive/<name>-<time>.refused.json\` (\`_refused.reason\`, kept a week). That is the guard working, so it is not a dead letter. A malformed \`expect\`, or a request rewritten after it was claimed, is still dead-lettered (\`kill refused …\`). Keys, each optional but at least one:
  - \`sessionId\` — the registry's.
  - \`status\` — normally \`idle\`.
  - \`idleSince\` — the timestamp of the last user/assistant record you saw, copied as the transcript has it: full date and time with \`Z\` or an offset, at most milliseconds.

  The App also refuses when it cannot verify:
  - an unknown key or an unusable value;
  - a request it cannot re-read;
  - with \`idleSince\`, a transcript that is unreadable, has a line that is not JSON, ends mid-line, has a turn without a valid timestamp, or has no turn at all.

  **Check support first.** Glass and older Apps ignore \`expect\` and kill unconditionally. The App lists \`"kill-expect"\` under \`capabilities\` in \`~/.aios/surfaces/app.json\`, valid only while that file's \`pid\` is running. Send a conditional kill only when you see it, and address it with \`"surface": "app"\` so no other surface takes it.

      { "action": "kill", "name": "designer", "surface": "app", "expect": { "sessionId": "<uuid>", "status": "idle", "idleSince": "2026-01-01T09:00:00.000Z" } }

**Contract 4 — optional fields** (verbs unchanged; a contract-3 request behaves exactly as before):

- \`from\` (send, resume) — the registry name of the session that wrote the request. A claim, never an identity: it is recorded with the delivery so the receiver can see who sent it, and an unusable value is ignored.
- \`effort\` (spawn, resume) — \`low\` · \`medium\` · \`high\` · \`xhigh\` · \`max\` → \`claude --effort <value>\`. Any other value is dead-lettered naming the field.
- \`advisor\` (spawn, resume) — a rung (\`frontier\` Fable 5.1 · \`judgment\` Opus 5.5 · \`scale\` Sonnet 5.5 · \`fast\` Haiku 5.5) or a model id. Passed as a settings file; the advisor must be at least as capable as the worker's model or Claude silently does not use it.

      { "name": "researcher", "task": "…", "tier": "scale", "effort": "high", "advisor": "judgment" }
      { "action": "send", "name": "researcher", "from": "buddai", "prompt": "…" }

**resume** (contract 3) — reopen a session you already had, as the SAME someone:

    { "action": "resume", "name": "designer", "prompt": "pick up the hero work" }

- \`spawn\` gives you a fresh **something**; \`resume\` gives you back the same **someone** — its
  memory of the work, the corrections it absorbed, the shape of the thing you were building.
  Reach for it whenever a closed session has context worth more than a clean start.
- The name is resolved from the transcripts on disk (\`~/.claude/projects/*/*.jsonl\`), not the
  live session registry — the registry only holds RUNNING sessions, and a closed one is the only
  kind this verb is for. A session that renamed itself resolves by its **latest** name.
- **Already running?** It is revealed and your \`prompt\` is delivered into it, exactly as
  \`send\` would. Resuming a live session would give one identity two processes.
- **Any age.** A name is found however old its session is: an index of every transcript, not a
  count of the newest ones. If a session was renamed, its latest name is the one that counts.
  An OLD name is refused with a dead letter that names the current one; it is never reopened
  under the old name (its terminal and tab would disagree, and messages to either would be lost).
- **Nothing to resume?** A dead letter naming the session — never a silent spawn.
  Add \`"fallback": "spawn"\` to opt into starting a fresh one instead:

      { "action": "resume", "name": "designer", "prompt": "…", "fallback": "spawn" }

  The fresh session opens with your \`prompt\` as its first message, exactly as a spawn's \`task\`.
- \`cwd\` (App only) follows the same rule as on spawn: only the AIOS folder. A session that ran in
  another folder (one an older App started there) is best reopened from that folder by hand:
  \`cd <folder> && claude --resume <id>\`. \`addDirs\` works here too, for the reopened session.
- \`addDirs\` (App only) works here too, with the same rules as on spawn, and applies to the
  fallback spawn. A session that is already running cannot gain directories: it is revealed and
  your prompt delivered, without them.
- No \`--name\` and no \`--model\` are passed: a resumed session keeps the identity and the model
  it already had.

### An absent action is spawn; an unrecognised one is refused

Omit \`action\` entirely and you get a spawn — contract-1 \`{ name, task }\` requests still work
untouched. But an action that is *written* and not one of the four above is **dead-lettered
naming what you wrote**, never quietly run as a spawn. Contract 2 did degrade it; since
\`resume\` arrived the two outcomes differ, so a typo'd \`"resmue"\` would have handed back a
brand-new session in place of the one you asked to reopen.

The filename is arbitrary (must end in \`.json\`) — use a distinct one so concurrent requests never collide.

## Addressing a surface (contract 2, optional)

Two fulfillers can be running — AIOS Glass in the IDE, and the AIOS App — and they race for
an unaddressed request. Add \`"surface"\` when it matters WHERE the work happens:

    { "action": "send", "name": "designer", "prompt": "ship it", "surface": "app" }

- \`"glass"\` or \`"app"\`. Only that surface fulfils it; the other leaves the file completely
  alone (the addressee may still be starting up).
- Omit it and either surface may take it — exactly the old behaviour, so nothing that worked
  before needs changing.
- A request addressed to a surface that never shows up is retired to \`.undelivered\` by
  whichever surface is around, after ~10 minutes. Fulfilment is targeted; retirement is
  shared, so nothing rots silently.

## What the files mean

A request is **claimed, not consumed** — renamed out of the \`*.json\` watch glob so exactly
one surface can win, and deleted only once delivery is VERIFIED:

    request.json               waiting for a fulfiller
    request.json.holding       claimed — carries _claim {surface,pid,at}; while it waits, _hold {why,text,since} says why
    request.json.undelivered   gave up — carries _undelivered {reason,at,surface}
    (absent)                   delivered and verified

So a held message survives a restart, two surfaces cannot both deliver it, and giving up
leaves something you can read instead of silence.

## Addressing — who is live, and what is their real name

The session registry is the **only** truth. One file per pid:

    ls ~/.claude/sessions/*.json    # each: { "name", "pid", "status", "sessionId", "cwd" }

Do **not** use \`pgrep\`, and do **not** trust a terminal tab title: a **resumed** session keeps whatever its tab was called, so matching by process or tab name silently fails and a live session looks dead. \`kill\` resolves the target's pid from the registry, which is what lets it reach resumed and externally-started sessions — not just ones this surface spawned.

## Replying to whoever requested you

A spawned worker messages its coordinator back the same way — \`send\` to the coordinator's registry name. The reply arrives in that session as a new prompt. This works for long-lived and resumed coordinators, so agents hold real multi-turn conversations.

## Gotchas (each one cost a real bug)

- Keep \`prompt\` on **one line** — multi-line text is delivered to a terminal as multiple Enters.
- A long or multi-line \`task\` is handed off via a temp file rather than typed, so quoting can't mangle it.
- **A \`prompt\` over 1024 bytes is delivered as a POINTER, not as text** — the fulfiller writes it to \`~/.aios/bus-payloads/\` and types one line naming that file. Measured, because it was assumed once and the assumption was wrong: a ~2.6KB send arrived **cut at byte 2043**, mid-sentence, with no error anywhere, and the lost tail carried a *"do NOT push"* instruction. There is no single ceiling to promise — the App's pty is 1024 in canonical mode and unbounded in raw, while Glass's limit lives inside the VS Code host — so 1024 selects the *mechanism* rather than promising what survives. **Nothing is ever truncated:** if the payload can't be written the send is refused, loudly. Payload files are owner-only and age out after 24 h.
- **If you RECEIVE a pointer**, the file it names IS the message — read it and follow what is inside; the line you were sent is not the instruction.
- A **busy** target is never delivered into mid-turn: text sent mid-turn is dropped, not queued. So a \`send\` to a working session WAITS (you will see \`.holding\` on disk, and its \`_hold.text\` says why) and lands at its **next idle, however long that takes** (up to 24 h; it dead-letters at once only if the session is gone). A message that waited is typed with its age: \`[queued 47 min ago by <from>]\`. To cancel a waiting message, move its \`.holding\` file out of this folder: it is never typed after that.
- **Busy is not always a turn.** Claude Code also reports a session busy while background agents it started are still running and its own turn is idle at the prompt. The App tells the two apart from the session's transcript. A \`send\` held on background agents alone waits up to 60 min in all, then is dead-lettered saying so, instead of waiting a day. To have it typed while they run, add \`"deliver": "when-turn-idle"\` (send only, **App only**): it is typed as soon as the session's turn is idle, agents or not. If it lands in one of those agents instead of the session, it is not typed again and a dead letter says where it went. Any other \`deliver\` value is refused, naming the field. Glass does not read the field: add \`"surface": "app"\` when you rely on it.
- **In order, latest wins.** Several \`send\`s to one session are delivered oldest first. A newer \`send\` from the **same \`from\`** replaces an older one still waiting, so a coordinator re-briefing a busy worker gets the latest brief read, not every draft. Without \`from\`, nothing is superseded. The replaced message is not deleted: it moves to \`_archive/<name>.json.superseded\`, naming what replaced it (kept 7 days) — a vanished file means *picked up*, never *dropped*.
- The file disappearing now means delivery was **verified** in the target's transcript — but to check what a session actually DID with it, read that transcript: \`~/.claude/projects/*/<sessionId>.jsonl\` (\`sessionId\` comes from its registry file). When verifying, COUNT occurrences rather than checking presence: exactly one is the pass condition.
- Requests dropped while the App was closed are drained on its next start — the inbox is durable, not live-only.
- If **both** the App and Glass are running they watch the same directory and race per request; whichever picks it up first acts, so the session may open in either surface. Single-surface is the normal case.
- For \`send\` / \`kill\`, \`name\` must match a **live** registry name. Malformed or name-less requests are ignored (logged as \`[command-bus]\`).

## More

- The contract every session loads: \`CLAUDE.md\` → **Spawning Sessions**.
- Subagent vs workflow vs spawn, and which model to route: the **\`orchestration-ladder\`** skill.

${readmeStamp()}
`;
}
