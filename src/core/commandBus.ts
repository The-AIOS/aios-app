/**
 * Command-bus core — the pure, testable model behind the spawn-inbox.
 *
 * Ported from AIOS Glass 0.4.2/0.4.3 (the spawn-inbox command bus): an agent
 * can't call `spawn`/`spawn-kill` directly anymore — Claude Code's auto-mode
 * classifier reads them as "launch/kill an autonomous agent" and denies them
 * (silent red dot). So the agent drops a benign `*.json` request file in
 * `~/.aios/spawn-inbox/` and a user-trusted surface (Glass, or THIS app) fulfils
 * it natively. One channel, three verbs — spawn · kill · send.
 *
 * This module is the engine-free half: parse + sanitize + whitelist + build the
 * command string. The main-process half (`src/main/commandBus.ts`) does the fs
 * watch, the registry lookups, and the intent emission. Kept pure so the parsing
 * rules and the 0.4.3 robustness fixes (task-file handoff) are unit-tested.
 *
 * Divergence from Glass, deliberate: Glass types `spawn <name>` into a VS Code
 * terminal; this app launches `claude --name <name>` directly in its own pane
 * (mirroring the app's existing "Spawn a session" flow, app.js:2571) — so the
 * session lives IN the app grid, never a detached window, and no shell-wrapper
 * marker is involved.
 */
import { hasControlChar } from '@the-aios/surface-core/busPayload';
import { sanitizeName } from '@the-aios/surface-core/nameResolve';
import { addDirArgs } from '@the-aios/surface-core/addDir';
import { quoteFor, splitsAsNativeArg, typedShellFor, type TypedShell } from './spawnShell';
import { contract4Fields } from '@the-aios/surface-core/contract4';
import { normalizeVerb, type BusVerbResult } from '@the-aios/surface-core/busVerbs';

import { isSurface, type Surface } from '@the-aios/surface-core/sendQueue';
import { DELIVER_WHEN_TURN_IDLE } from './turnGate';

/* 'unknown' is a PARSED verb the bus refuses, not a parse failure. Absent action still means
   'spawn' (contract-1 `{name, task}` back-compat), but a verb that was WRITTEN and not recognised
   is a typo or a newer contract, and guessing 'spawn' for it is the substitution the verb contract exists to
   prevent: `{"action":"resmue"}` would hand back a fresh something for a request that named a
   someone. Dead-letter it instead, naming the verb, so the author can see what they wrote. */
export type BusAction = BusVerbResult;

export interface BusRequest {
  action: BusAction;
  /** The verb as written, present only when `action` is 'unknown'. */
  rawAction?: string;
  name: string;                 // sanitized kebab handle
  task?: string;                // spawn: the first prompt
  prompt?: string;              // send: text delivered into the live session
  model?: string;               // spawn: explicit model id (whitelisted)
  tier?: string;                // spawn: rung name — resolved by hooks/resolve-tier, never here
  /* contract 2: which fulfiller may take this request. Absent = any, which is exactly
     contract-1 behaviour — the field is additive, never required. */
  surface?: Surface;
  /* how many times this request has been released for a sibling to try; bounded so two
     fulfillers cannot ping-pong it forever. */
  releases?: number;
  /* resume: what to do when the name has no transcript to reopen. Absent = refuse and say so,
     which is the honest default — silently spawning would hand back a fresh SOMETHING when the
     caller asked for the same SOMEONE, and that substitution is the whole point of the verb. */
  fallback?: 'spawn';
  /* #266, send: the file name of the held request this one replaces. */
  replaces?: string;
  /* spawn/resume: the directory the session's terminal opens in, AS WRITTEN. Validated (absolute,
     existing, a directory, inside home) by the main side, which has the filesystem — a value it
     cannot honour is dead-lettered naming the field. Absent = the framework root, as before. */
  cwd?: string;
  /* spawn/resume: extra directories the session may work in, each passed as its own `--add-dir`.
     Kept AS WRITTEN (any JSON value) so a malformed one reaches the main side's validation and is
     dead-lettered naming the field, never dropped — a session missing a directory it was promised
     looks fine until it stalls asking for permissions. Absent = none, as before. */
  addDirs?: unknown;
  /* Contract 4 — optional, decided by core/contract4 (shared with Glass). */
  from?: string;                // send/resume: the writer's registry name — a claim, not an identity
  effort?: string;              // spawn/resume: low · medium · high · xhigh · max
  advisorIgnored?: true;        // spawn/resume: the request named an advisor, which has no effect
  /* A contract-4 field that must be dead-lettered, naming the field and the value as written. */
  fieldError?: { field: string; value: string; reason: string };
  /* spawn/resume, App only: the tab group the new session's tab joins, by name (created if absent).
     Advisory: a value that cannot be used is DROPPED and noted, never a refusal — a worker outside its
     group is still the right worker, unlike one in the wrong folder (cwd) or missing a folder (addDirs). */
  group?: string;
  /** Why a written `group` was dropped or cut, for the log. */
  groupNote?: string;
  /* #190: the colour a NEW group gets (one of GROUP_COLORS; 'red' reads as coral). Ignored when the group already
     exists, and an unknown value falls back to the next free colour: advisory, like `group`. */
  groupColor?: string;
  /* send, App only: `"when-turn-idle"` types the message as soon as the session's TURN is idle, even while background
     agents it started are still running (the registry calls such a session busy). Absent = wait until it is fully
     idle, as always. Any other value is refused naming the field (core/turnGate). */
  deliver?: typeof DELIVER_WHEN_TURN_IDLE;
}

/** The longest tab-group name, matching the group editor's own field (renderer tgEdit maxLength). */
export const GROUP_MAX = 40;

/**
 * The `group` field, read leniently. Control and line-separator characters become spaces, runs of
 * space collapse, and the name is cut to GROUP_MAX. Anything that is not a non-empty string is dropped
 * with a note; absent is simply absent.
 */
export function parseGroup(raw: unknown): { group?: string; note?: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'string') return { note: `group ignored: expected a name, got ${Array.isArray(raw) ? 'a list' : typeof raw}` };
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return { note: 'group ignored: empty' };
  if (s.length > GROUP_MAX) return { group: s.slice(0, GROUP_MAX).trim(), note: `group cut to ${GROUP_MAX} characters` };
  return { group: s };
}

/** The tab-group colours, in the App's order (renderer TG_COLORS; a test keeps the two identical). */
export const GROUP_COLORS = ['grey', 'blue', 'indigo', 'purple', 'pink', 'coral', 'orange', 'yellow', 'lime', 'green', 'cyan', 'brown'] as const;

/** #190: the `color` field, read leniently: a known colour name (any case; `red` is coral), else nothing, with a note. */
export function parseGroupColor(raw: unknown): { color?: string; note?: string } {
  if (raw === undefined || raw === null || raw === '') return {};
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const c = s === 'red' ? 'coral' : s;
  if ((GROUP_COLORS as readonly string[]).includes(c)) return { color: c };
  return { note: `color ignored: ${typeof raw === 'string' ? `'${raw.slice(0, 20)}'` : typeof raw} is not one of ${GROUP_COLORS.join(', ')}` };
}

/** kebab-case handle. One rule for both surfaces: @the-aios/surface-core/nameResolve. */
export { sanitizeName } from '@the-aios/surface-core/nameResolve';

/**
 * What a `model` may look like, and the ONLY thing that decides it: letters, digits, dot, dash and
 * underscore, starting with a letter or digit, optionally ending in the literal `[1m]`.
 *
 * It used to be `^claude-…`, and a value that failed was dropped with nothing said (#230): the
 * worker started on the default model and the request looked fulfilled. `opus` is a model the
 * binary takes, and the id the framework itself pins ends in `[1m]`; neither passed. So the shape
 * is wider, and a value outside it is now REFUSED by name (modelField below), never dropped.
 *
 * Strict on purpose: the value lands on a command line typed into a live shell. Anchored at both
 * ends, no whitespace, no quotes, no shell metacharacters, and no leading dash (a `--flag` is not
 * a model). Glass holds the same expression; it moves into the shared package with #229.
 */
export const MODEL_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?:\[1m\])?$/;

/** The model as it may be passed, or undefined. */
export function whitelistModel(raw: unknown): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return MODEL_SHAPE.test(s) ? s : undefined;
}

/** How a refused value is quoted in a dead letter: cut, and with no control characters. */
function quoted(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : JSON.stringify(raw) ?? String(raw);
  return s.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 60);
}

type FieldError = { field: string; value: string; reason: string };

/** `model` as written: absent, passable, or a refusal that names it. Never a silent drop. */
export function modelField(raw: unknown): { model?: string; fieldError?: FieldError } {
  if (raw === undefined || raw === null || raw === '') return {};
  const model = whitelistModel(raw);
  if (model) return { model };
  const value = quoted(raw);
  return { fieldError: { field: 'model', value, reason: `model '${value}' was not passed: a model is letters, digits, dot, dash and underscore, optionally ending in [1m] (a model id, or an alias the claude binary takes). Not started on another model instead` } };
}

/**
 * A rung is validated by SHAPE here, never by membership.
 *
 * This used to be `s === 'mechanical' || s === 'judgment'`, beside a local rung→model table.
 * Both went stale the moment the ladder grew to four rungs, and they failed in two different
 * ways at once: `fast`/`scale`/`frontier` were STRIPPED here (so the field vanished before
 * anything could act on it, and the worker ran on the session default), while `mechanical` and
 * `judgment` resolved through the stale table to the WRONG model — the second being worse,
 * because it looks like it worked. Measured 2026-09-07 against 0.9.1.
 *
 * Which rungs exist, and what each resolves to, is ONE table: `hooks/resolve-tier`. A
 * membership list here would be a second implementation of exactly the fact that churns, and
 * it would drift again — it already did. So this only asserts the value is a safe token to
 * hand to that script, and the script adjudicates (exit 2 on an unknown rung, which the
 * caller must surface rather than swallow).
 */
export function whitelistTier(raw: unknown): string | undefined {
  const s = String(raw ?? '').trim().toLowerCase();
  return /^[a-z][a-z0-9-]{1,23}$/.test(s) ? s : undefined;
}

/** `tier` as written: absent, a safe token for resolve-tier, or a refusal that names it (#230). */
export function tierField(raw: unknown): { tier?: string; fieldError?: FieldError } {
  if (raw === undefined || raw === null || raw === '') return {};
  const tier = typeof raw === 'string' ? whitelistTier(raw) : undefined;
  if (tier) return { tier };
  const value = quoted(raw);
  return { fieldError: { field: 'tier', value, reason: `tier '${value}' is not a rung name: hooks/pipeline/resolve-tier --list prints the valid ones. Not started on the default model instead` } };
}

/**
 * Parse a raw request file. Returns null for anything unusable (bad JSON, no
 * name) so the caller can log-and-ignore. `action` defaults to 'spawn'
 * (back-compat with a plain `{name, task}`).
 */
export function parseRequest(raw: string): BusRequest | null {
  if (!raw.trim()) return null;
  let j: Record<string, unknown>;
  try { j = JSON.parse(raw); } catch { return null; }
  const name = sanitizeName(j.name);
  if (!name) return null;
  /* The absent/unknown split is the shared protocol, not this surface's choice — core/busVerbs
     holds it byte-identical with Glass so neither can drift. */
  const written = typeof j.action === 'string' ? j.action.trim().toLowerCase() : '';
  const action: BusAction = normalizeVerb(j.action);
  return {
    action,
    /* Carried ONLY so a dead letter can quote what the author actually wrote. */
    rawAction: action === 'unknown' ? written : undefined,
    name,
    task: typeof j.task === 'string' ? j.task : undefined,
    prompt: typeof j.prompt === 'string' ? j.prompt : (typeof j.task === 'string' ? j.task : undefined),
    ...modelAndTierOf(j, action),
    surface: isSurface(j.surface) ? j.surface : undefined,
    /* `_releases` is the fulfillers' bookkeeping name (Glass and the inbox README use it; underscore
       = never hand-written). Older Apps wrote `releases`, so both are read and the larger wins —
       the count only ever bounds a ping-pong, so over-counting is the safe side. */
    releases: Math.max(
      typeof j._releases === 'number' && j._releases >= 0 ? j._releases : 0,
      typeof j.releases === 'number' && j.releases >= 0 ? j.releases : 0),
    /* resume only, and deliberately NOT a boolean: `"fallback":"spawn"` says WHAT to fall back
       to, so a future second fallback does not need a second field — and an unrecognised value
       means no fallback rather than a guessed one. */
    fallback: j.fallback === 'spawn' ? 'spawn' : undefined,
    /* #266, send only: the file name, as its sender wrote it, of the one held request this replaces
       (honoured only for the same sender and target, decided by the shared queue). A bare name ending
       in .json; anything else replaces nothing. */
    replaces: action === 'send' && typeof j.replaces === 'string' && /^[^/\\]{1,200}\.json$/.test(j.replaces) ? j.replaces : undefined,
    /* A non-string is kept (stringified) rather than dropped, so it reaches validation and is
       refused by name instead of quietly opening the session somewhere else. */
    cwd: j.cwd === undefined || j.cwd === null ? undefined : (typeof j.cwd === 'string' ? j.cwd : JSON.stringify(j.cwd)),
    addDirs: j.addDirs === undefined || j.addDirs === null ? undefined : j.addDirs,
    ...contract4Of(j, action),
    ...groupOf(j, action),
    ...deliverOf(j, action),
  };
}

/**
 * `deliver`, read on a send only. The sender asked for a delivery mode, so a value this surface does not know is
 * refused naming the field rather than delivered some other way: a typo'd mode must not quietly become a 24 h wait.
 */
function deliverOf(j: Record<string, unknown>, action: BusAction): Partial<BusRequest> {
  if (action !== 'send' || j.deliver === undefined || j.deliver === null) return {};
  const v = typeof j.deliver === 'string' ? j.deliver.trim().toLowerCase() : '';
  if (v === DELIVER_WHEN_TURN_IDLE) return { deliver: DELIVER_WHEN_TURN_IDLE };
  const value = typeof j.deliver === 'string' ? j.deliver : JSON.stringify(j.deliver);
  return { fieldError: { field: 'deliver', value, reason: `deliver '${value}' is not a delivery mode this surface knows: the one mode is "${DELIVER_WHEN_TURN_IDLE}" (omit the field to wait until the session is fully idle). Not delivered another way instead` } };
}

/**
 * `model` and `tier` decide what a NEW session runs on, so they are read where one can start: a
 * spawn, and a resume that asked for `"fallback":"spawn"`. A value that cannot be used there is a
 * refusal naming the field. A plain resume starts nothing new (the session keeps the model it
 * had), so the fields mean nothing to it and are not a reason to refuse it. Placed before the
 * contract-4 fields so theirs, when there is one too, is the one reported.
 */
function modelAndTierOf(j: Record<string, unknown>, action: BusAction): Partial<BusRequest> {
  if (action !== 'spawn' && !(action === 'resume' && j.fallback === 'spawn')) return {};
  const m = modelField(j.model);
  const t = tierField(j.tier);
  const fieldError = m.fieldError ?? t.fieldError;
  return { model: m.model, tier: t.tier, ...(fieldError ? { fieldError } : {}) };
}

function groupOf(j: Record<string, unknown>, action: BusAction): Partial<BusRequest> {
  if (action !== 'spawn' && action !== 'resume') return {};
  const g = parseGroup(j.group);
  const col = g.group ? parseGroupColor(j.color) : {};
  const note = [g.note, col.note].filter(Boolean).join('; ') || undefined;
  return { group: g.group, groupNote: note, groupColor: col.color };
}

function contract4Of(j: Record<string, unknown>, action: BusAction): Partial<BusRequest> {
  const c = contract4Fields(j, action);
  if (!c.accept) return { fieldError: { field: c.field, value: c.value, reason: `${c.field} '${c.value}' is not valid — use one of low, medium, high, xhigh, max` } };
  return { from: c.from, effort: c.effort, advisorIgnored: c.advisorIgnored };
}

/**
 * 0.4.3 fix: a multi-line or long task, typed into a terminal, floods it (a burst
 * of Enter-presses / a huge line) and can crash the host. Such tasks go to a temp
 * file the worker is told to read — mirroring the shell wrapper's own long-task
 * indirection (and how this very session was spawned). Short single-liners inline.
 *
 * A task that starts with `-` goes to a file too, however short. Inline it is the prompt argument,
 * and `claude` parses an argument that starts with a dash as an option, not as a prompt: a task
 * reading `--permission-mode=bypassPermissions` would set that mode, and `--version` prints the
 * version and exits with no session started (Claude Code 2.1.337). The read-the-file line can never
 * start with one. Anyone who can write a spawn-inbox request writes the task, so this is a boundary.
 */
export function needsTaskFile(task: string | undefined): boolean {
  if (!task) return false;
  /* A control character (a newline among them) is never typed: see busPayload's CONTROL_CHAR. */
  return hasControlChar(task) || task.length > 240 || task.startsWith('-');
}

/** Does a prompt the App types itself (task:handoff) go by file? What needsTaskFile sends, and on Windows a text with quotes
 *  or a percent sign in it, so that it arrives whole. The bus sends every task by file there. */
export function promptByFile(prompt: string, platform: NodeJS.Platform): boolean {
  return needsTaskFile(prompt) || splitsAsNativeArg(prompt, typedShellFor(platform), platform);
}

/**
 * The spawn a `resume` with `"fallback":"spawn"` falls back to. A resume carries its first message
 * in `prompt`; a spawn reads `task`. Handing the resume request to the spawn path unchanged opened
 * the fresh session with the generic bootstrap ("Start session") and lost the caller's message —
 * the one thing the request existed to deliver. Everything else (name, model, tier, cwd, addDirs, contract-4
 * fields) carries over as written.
 */
export function fallbackSpawnRequest(req: BusRequest): BusRequest {
  return { ...req, action: 'spawn', task: req.task ?? req.prompt };
}

/** POSIX single-quote. The pane's shell on Windows is PowerShell, which reads this idiom differently:
 *  the builders below take the dialect and quote through core/spawnShell's quoteFor (aios-app#253). */
export function shq(s: string): string {
  return quoteFor(s, 'posix');
}

/** The short prompt handed to a worker whose real task lives in a file. */
export function taskFileInstruction(file: string): string {
  return `Read ${file} and follow the instructions inside.`;
}

/**
 * How a task that spilled to a file (needsTaskFile) reaches the session.
 *
 *  · 'shell': the pane's shell reads the file into the prompt argument (shellReadArg). The session
 *    starts with the task itself as its first prompt and is granted nothing.
 *  · 'read': the session is told to read the file and is granted its folder with `--add-dir` (aios#231).
 *
 * WHY 'shell' EXISTS. Claude Code asks "Is this a directory you created or one you trust?" for every
 * folder a launch adds that it has not seen, and every handoff folder is new by design: one fresh
 * private folder per file. The bus opens its tabs in the background, so a spawn or resume with a long
 * task sat on that question with nobody at the pane: no registry entry, no transcript, unreachable
 * by `send` and `kill`, and logged as fulfilled. Trusting ~/.aios/run once (canonical aios#323) only
 * helps an operator who has done it. A session that is granted nothing has nothing to be asked about,
 * and it can read less than before: not even its own handoff folder.
 *
 * 'read' stays where the shell cannot hand the text over intact:
 *  · Windows. The pane's shell is Windows PowerShell 5.1, which passes an argument to a native program
 *    by wrapping it in quotes without escaping the quotes inside, so a task containing `"` arrives
 *    split into pieces. Every Windows task already spills to a file for the same reason.
 *  · A shell that is not POSIX (paneShellKind 'other': fish, nu, csh). `"$( )"` is POSIX syntax, and
 *    the App writes nothing else for those shells either (see launcherModelArg).
 *  · A task too big for one argument. Linux caps a single argument at 128 KiB (MAX_ARG_STRLEN); past
 *    that the shell fails with "argument list too long" and no session starts at all.
 *  · A task that starts with `-`. As the prompt argument `claude` would parse it as an option: a task
 *    reading `--permission-mode=bypassPermissions` would set that mode, not be read. The read-the-file
 *    line can never start with one.
 */
export type TaskTransport = 'shell' | 'read';

/** The largest task, in UTF-8 bytes, handed over as one argument. Well under Linux's 128 KiB per argument. */
export const MAX_SHELL_TASK_BYTES = 100_000;

export function taskTransport(task: string, shell: PaneShell): TaskTransport {
  if (shell !== 'posix' || task.startsWith('-')) return 'read';
  return new TextEncoder().encode(task).length <= MAX_SHELL_TASK_BYTES ? 'shell' : 'read';
}

/**
 * The prompt argument that has the pane's POSIX shell read `file` before `claude` starts. Inside
 * `"$( )"` the output is neither split nor globbed, and `$`, backticks and quotes in it are not
 * expanded again, so the task arrives as one argument exactly as written; only trailing newlines
 * are dropped. `command` skips an alias or function named `cat`: an interactive zsh expands
 * aliases inside `$( )`, and a `cat` aliased to a pager or highlighter would rewrite the task.
 */
export function shellReadArg(file: string): string {
  return `"$(command cat ${shq(file)})"`;
}

/** The text the session receives as its first prompt, which is what the bus records as typed. */
export function firstPromptText(text: string | undefined, taskFile?: string, via?: TaskTransport): string | undefined {
  return taskFile && via !== 'shell' ? taskFileInstruction(taskFile) : text;
}

/**
 * The prompt word of a launch, already quoted for the shell, and the task file whose folder the launch
 * must grant (only when the session reads the file itself). `via` defaults to 'read', the behaviour
 * before 'shell' existed. Every other word is quoted in the pane's dialect (#254).
 */
function launchPrompt(text: string | undefined, taskFile: string | undefined, via: TaskTransport | undefined, shell: TypedShell): { word?: string; grantFile?: string } {
  const q = (w: string): string => quoteFor(w, shell);
  if (taskFile && via === 'shell') return { word: shellReadArg(taskFile) };
  if (taskFile) return { word: q(taskFileInstruction(taskFile)), grantFile: taskFile };
  return text && text.trim() ? { word: q(text) } : {};
}

/**
 * The `--add-dir` arguments of a launch, unquoted: one flag per directory the request granted, then
 * the task file's folder (aios#231). All of them go straight after the binary — the flag is variadic,
 * so the token after the last one must be a flag, never the prompt.
 */
function launchAddDirArgs(addDirs: string[] | undefined, taskFile: string | undefined): string[] {
  return [...(addDirs ?? []).flatMap((d) => ['--add-dir', d]), ...addDirArgs(taskFile)];
}

/**
 * Build the `claude --name …` command the app runs in a pane. `taskFile`, when given, replaces
 * the inline task with a read-the-file instruction (see needsTaskFile). A bare spawn is just
 * `claude --name <n>`.
 *
 * `model` arrives already RESOLVED — this function has no idea what a rung is, and that is the
 * point. Rung→model is `hooks/resolve-tier`'s single table; the caller (src/main) shells out to
 * it and passes the answer. Keeping the resolution out of here also keeps this module pure: it
 * cannot read a file or run a process, which is why the table was inlined in the first place.
 *
 * An EMPTY resolution is a real answer — `judgment` means "inherit the binary's frontier
 * default" — so an absent `model` must emit no flag at all. Never `--model ""`.
 *
 * `shell` is the dialect of the pane the line is typed into (core/spawnShell): PowerShell on win32,
 * and every quoted word goes through quoteFor in it. On win32 the task travels by file anyway, but
 * that file's path holds the Windows user name: `C:\Users\O'Brien` quoted the POSIX way cut the
 * line and swallowed `--name` into an argument (aios-app#253). Same for buildResumeCmd.
 */
/**
 * Reopen an existing session by its id, and deliver a first prompt.
 *
 * WHY A SEPARATE BUILDER, when this is nearly buildSpawnCmd with a different flag: the two
 * commands mean opposite things, and the row exists because that difference was being lost.
 * `--name X` on a fresh process creates *a* session called X; `--resume <id>` reopens *the* one
 * that already holds the context. The operator's words when they asked for it: "not a new one
 * named aios-canonical — the same worker, already contextualized." A shared function with a
 * boolean would make the substitution a one-character mistake.
 *
 * No `--model` and no `--name`: a resumed session keeps the model and identity it already had,
 * and passing either would re-decide something the session has already settled.
 */
export function buildResumeCmd(
  claudeCmd: string,
  sessionId: string,
  opts: { prompt?: string; taskFile?: string; taskVia?: TaskTransport; addDirs?: string[]; extraArgs?: string[]; shell?: TypedShell; name?: string } = {},
): string {
  const q = (w: string): string => quoteFor(w, opts.shell ?? 'posix');
  /* QUOTED, even though resumeTarget already refuses an unsafe id. The id is a FILENAME read
     off disk, and this string is typed into a live shell — one guard is a policy, two is a
     boundary. Quoting also keeps the command correct if the id format ever widens. */
  const p = launchPrompt(opts.prompt, opts.taskFile, opts.taskVia, opts.shell ?? 'posix');
  /* aios#231: --add-dir first, straight after the binary — it is variadic (see core/addDir.ts). */
  const parts = [claudeCmd || 'claude', ...launchAddDirArgs(opts.addDirs, p.grantFile).map(q), '--resume', q(sessionId)];
  /* --name on resume: the session's identity is unchanged (same name), but a resume after a LOGIN SWITCH
     registers a NEW Remote Control session under the new account, and without a name claude.ai titles it
     from the first prompt ("Session resume after restart", 19 Dec 2026). `--name` "also names a new cloud
     session" (claude --help). */
  if (opts.name && opts.name.trim()) parts.push('--name', q(opts.name.trim()));
  for (const a of opts.extraArgs ?? []) parts.push(q(a));   // contract 4: --effort / --settings
  if (p.word) parts.push(p.word);
  return parts.join(' ');
}

/** The shell a pane types its command into, as far as the model argument cares. */
export type PaneShell = 'posix' | 'powershell' | 'other';

/** Which of the three the pane's shell is: PowerShell on Windows (main/defaultShell), else by $SHELL's name. */
export function paneShellKind(platform: string, shell: string | undefined): PaneShell {
  if (platform === 'win32') return 'powershell';
  const base = String(shell ?? '').split('/').pop() ?? '';
  /* No $SHELL: main/defaultShell falls back to zsh, bash or sh, all of which expand ${VAR:-x}. */
  return base === '' || /^(zsh|bash|sh|dash|ksh)$/.test(base) ? 'posix' : 'other';
}

/**
 * The `--model` value for a rung whose model is the LAUNCHER'S DEFAULT (#230).
 *
 * The `spawn` wrapper starts such a rung as `--model "${CLAUDE_MODEL:-<its pinned id>}"`: the
 * operator's own $CLAUDE_MODEL wins, the pin is the fallback. The variable lives in the pane's
 * shell (its rc file sets it), not in this process, so the expansion is written for that shell
 * to perform. A shell with neither syntax gets the id alone, and the caller says so in the log.
 * One difference from the wrapper remains: a command long enough to be spilled to a script runs
 * in a child shell, which sees $CLAUDE_MODEL only when the operator's rc file EXPORTS it.
 * `id` must already have MODEL_SHAPE: nothing in it can end the quoting.
 */
export function launcherModelArg(id: string, shell: PaneShell): string {
  if (!MODEL_SHAPE.test(id)) throw new Error(`not a model id: ${quoted(id)}`);
  if (shell === 'posix') return `"\${CLAUDE_MODEL:-${id}}"`;
  if (shell === 'powershell') return `$(if ($env:CLAUDE_MODEL) { $env:CLAUDE_MODEL } else { '${id}' })`;
  return shq(id);
}

export function buildSpawnCmd(
  claudeCmd: string,
  name: string,
  opts: { task?: string; model?: string; envModelWins?: PaneShell; taskFile?: string; taskVia?: TaskTransport; addDirs?: string[]; extraArgs?: string[]; shell?: TypedShell } = {},
): string {
  const q = (w: string): string => quoteFor(w, opts.shell ?? 'posix');
  const model = opts.model && opts.model.trim() ? opts.model.trim() : undefined;
  const p = launchPrompt(opts.task, opts.taskFile, opts.taskVia, opts.shell ?? 'posix');
  const parts = [claudeCmd || 'claude', ...launchAddDirArgs(opts.addDirs, p.grantFile).map(q)];   // aios#231, variadic: first
  /* Quoted only when it holds more than plain word characters ([1m]): a bare `[` is a glob to zsh. Quoted
     for the pane's dialect (#254); with envModelWins, written the way the wrapper writes it (#235). */
  if (model) parts.push('--model', opts.envModelWins ? launcherModelArg(model, opts.envModelWins) : (/^[A-Za-z0-9._-]+$/.test(model) ? model : q(model)));
  parts.push('--name', name);
  for (const a of opts.extraArgs ?? []) parts.push(q(a));   // contract 4: --effort / --settings
  if (p.word) parts.push(p.word);
  return parts.join(' ');
}
