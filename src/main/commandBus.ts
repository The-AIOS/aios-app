import { app, BrowserWindow, ipcMain } from 'electron';
import { unusedSpills, writeUniquePayload, type SendSpills } from '../core/sendSpills';
import { payloadDirFor } from '../core/sendSpills';   // #361
import { findHook, hookCandidates } from '../core/hookPaths';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import { execFileSync } from 'child_process';
import * as path from 'path';
import * as aios from './aios';
import { resolveBash } from './resolveBash';
import { parseRequest, buildSpawnCmd, buildResumeCmd, needsTaskFile, firstPromptText, taskTransport, fallbackSpawnRequest, paneShellKind, type BusRequest, type PaneShell, type TaskTransport } from '../core/commandBus';
import { typedShellFor } from '../core/spawnShell';
import { batchSameDeliver } from '../core/batchDeliver';
import { aiosPlugins, typedTextRefusal, firstPromptRefusal } from '../core/busText';
import { isRemoteControlSend, remoteControlSettle } from '../core/remoteControl';
import { resolveTierWith, type TierAnswer } from '../core/tierResolve';
import { recordTyped } from './busSent';
import { settingsToFile } from './advisorFile';
import { contract4LaunchArgs, cleanFrom, advisorModelFor } from '@the-aios/surface-core/contract4';
import { normalizeVerb } from '@the-aios/surface-core/busVerbs';
import { ResumeIndex } from './resumeIndex';
import { viewHealth, viewWaitMs, viewGoneReason } from './viewHealth';
import { staleResumeName } from '@the-aios/surface-core/resumeTarget';
import { trustBlockedReason } from '../core/trustPrompt';
import { supersededName, supersededBody, SUPERSEDED_SUFFIX, SUPERSEDED_KEEP_MS, batchedName, batchedBody, BATCHED_SUFFIX, ARCHIVE_MODE } from '@the-aios/surface-core/supersede';
import { resolveSessionName, resolveFormerName, sessionKey } from '@the-aios/surface-core/nameMatch';
import { resolveName, ambiguousReason, ambiguousAfterTypedReason } from '@the-aios/surface-core/nameResolve';
import { pidAlive, ownPidAlive } from '@the-aios/surface-core/pidAlive';
import { claimRequest, recoverClaims, mayAdoptHold, holdAgeMs } from '@the-aios/surface-core/claim';
import { killScope, parsePsRows, terminate, type KillIo } from '@the-aios/surface-core/killSession';
import { buildPresenceRecord, serializePresenceRecord, aliveForRecord } from '@the-aios/surface-core/presenceRecord';
import { buildInboxReadme, shouldWrite } from '../core/inboxReadme';
import { decideKill, KILL_EXPECT_CAPABILITY } from '../core/killGuard';
import {
  INBOX_CONTRACT, HOLD_SUFFIX, UNDELIVERED_SUFFIX, undeliveredPathFor, TIMINGS, decideAfterVerifyMiss,
  isHoldPath, decideSend, safeNeedle, parseClaim,
  shouldReleaseForSibling, countDeliveries, verifyVerdict, isDeliverable, isBusy, maxAttemptsFor,
  triedBy, withTried, fulfillerId, type SendTarget,
  queueTurn, stampAge, withQueuedAt, queuedAtOf, isQueuedDelivery, supersedes, batchFor, batchText, batchMarker, batchDelivery, batchRetires, writtenName, type QueuedSend,
} from '@the-aios/surface-core/sendQueue';
import { landedBeforeRetype, operatorComposing, hasPromptStash, composeStaleMs } from '@the-aios/surface-core/sendGuards';
import { parsePresenceRecord, presenceVerdict, mayRetract } from '@the-aios/surface-core/presence';
import { MY_SURFACE } from './surface';
import { needsPointer, pointerText, byteLength, isStalePayload, INLINE_LIMIT, hasControlChar } from '@the-aios/surface-core/busPayload';
import { TranscriptSince, readTranscript, SubagentsSince, subagentStates, turnStateOf } from './transcriptSince';
import { liveSubagents, landedInSubagentReason, preTypeStep, landedInSubagentOnly } from '@the-aios/surface-core/subagentGate';
import { busyHoldStep, holdText, backgroundGiveUpReason, DELIVER_WHEN_TURN_IDLE, type HoldWhy } from '../core/turnGate';
import { writeHoldNote } from './holdNote';
import { writeHandoffFile } from './handoffDir';   // aios#231: one private folder per handed-over file
import { resolveBusCwd, grantBusCwd, resolveBusAddDirs } from './busCwd';
import { decideOpen, readChecked, rememberDecided, prepareRoots, type DecidedOpen, type PreparedRoot } from '@the-aios/surface-core/openRequest';
import { ASSET_EXT } from '@the-aios/surface-core/readClass';
import { startInboxSweep, addresseeRunning, unclaimedReason } from './inboxSweep';

/**
 * Spawn-inbox command bus (main side) — CONTRACT 2.
 *
 * Watches `~/.aios/spawn-inbox/`; an agent drops a `*.json` request and a trusted surface
 * fulfils it natively. TWO fulfillers exist (this App and the Glass extension) and they
 * race, so the request FILE is the queue rather than a message we consume:
 *
 *   *.json              waiting for a fulfiller
 *   *.json.holding      CLAIMED by one surface (atomic rename), stamped with _claim
 *   *.json.undelivered  gave up, with a reason — a visible artifact, never silence
 *   absent              delivered and VERIFIED
 *
 * Two rules that must never soften, both learned from real losses:
 *  1. Never deliver into a BUSY session. Text sent mid-turn is dropped, not queued. When
 *     the hold budget expires we mark undelivered rather than "trying anyway" — that
 *     timeout path was Glass's 0.4.6 bug and performed the exact loss the gate prevents.
 *  2. "The file is gone" only proves pickup. Delivery is proven in the target's own
 *     transcript, by COUNTING — double delivery is the worst outcome this protocol can
 *     produce, so exactly 1 is the pass condition.
 *
 * Pure decisions live in ../core/sendQueue.ts, ported from Glass's module of the same name
 * so both surfaces provably agree; if they ever diverge, a diff should say so.
 */

/* A DURABLE trail, because `console.log` alone left none.
 *
 * The bus is the most concurrency-sensitive code in the App, and its entire decision history
 * went to a console nobody can read in a packaged build. When one request was delivered four
 * times on 2026-08-12, the diagnosis took hours of forensic reconstruction from transcripts and
 * a request file caught mid-flight — every one of those decisions had been logged, to nowhere.
 *
 * ONE FILE, SHARED BY EVERY SURFACE, and that is the point rather than an accident: the failures
 * this trail exists for are multi-writer races (two fulfillers, claim/release/re-claim), so a
 * per-process log would split exactly the evidence that needs interleaving. Each line therefore
 * carries the surface and pid, which is what makes "who did what, in what order" answerable.
 *
 * Never throws. A logging failure must not take the bus down — losing the trail is bad, losing
 * delivery is worse. */
const BUS_LOG_MAX = 512 * 1024;   // ~5k lines; a trail nobody can open is not a trail
const busLogPath = (): string => path.join(os.homedir(), '.aios', 'logs', 'command-bus.log');
function busLogAppend(msg: string): void {
  try {
    const f = busLogPath();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, `${new Date().toISOString()} [${MY_SURFACE}:${process.pid}] ${msg}\n`);
    /* Cap by keeping the TAIL. The newest half is the half that explains what just happened, and
       a trail that grows without bound eventually stops being opened at all. */
    if (fs.statSync(f).size > BUS_LOG_MAX) {
      const keep = fs.readFileSync(f, 'utf8').slice(-Math.floor(BUS_LOG_MAX / 2));
      fs.writeFileSync(f, keep.slice(keep.indexOf('\n') + 1));   // drop the half-line at the cut
    }
  } catch { /* a trail is a nice-to-have; delivery is not */ }
}
const log = (msg: string): void => { console.log(`[command-bus] ${msg}`); busLogAppend(msg); };
/** The same trail, for other main-process modules: the one log an operator already knows to send. */
export const appLog = (tag: string, msg: string): void => { console.log(`[${tag}] ${msg}`); busLogAppend(`${tag}: ${msg}`); };

/*
 * These timings are CONTRACT, not tuning — they must match the Glass extension's, because
 * both surfaces reason about the same files. The dangerous one is HOLD_STALE_MS: ours was
 * 15 min against Glass's 45, which opens a 30-minute window where Glass still believes it
 * owns a hold while we consider it stale and adopt it. Both then deliver — the exact
 * double-delivery contract 2 exists to prevent. Aligned to Glass's values; longer is the
 * safe direction for adoption, and waiting is cheap when the file is the queue.
 */
/** Addressed elsewhere and unclaimed for this long → any surface may retire it. */
const RETIRE_TTL_MS = TIMINGS.RETIRE_TTL_MS;   // contract
/** A hold this old is adoptable even if its claimer still lives. */
const HOLD_STALE_MS = TIMINGS.HOLD_STALE_MS;   // contract
/** How long we wait for a target to go idle before giving up loudly. */
const MAX_HOLD_MS = TIMINGS.MAX_HOLD_MS;   // contract — see TIMINGS in core/sendQueue
/** Re-check a held request on this cadence (registry reads are cheap). */
const HOLD_TICK_MS = 3_000;
/** How long to wait for the text to appear in the target's transcript. */
const VERIFY_WINDOW_MS = 20_000;
const VERIFY_TICK_MS = 1_000;
/** Bound on sibling handoffs, so two fulfillers cannot ping-pong a request. */
const MAX_RELEASES = TIMINGS.MAX_RELEASES;   // contract
/* Sends are capped; waiting is not. Dropping back into the hold loop (instead of retiring when
   the sibling handoffs run out) fixed a message dying in 20 seconds — but a naive retry would
   re-deliver every verify window for the whole 30-minute hold, i.e. ~90 copies into one
   session. Double delivery is the worst outcome this protocol can produce, explicitly worse
   than latency, so the retry budget is small and the patience budget is the full hold. */
const MAX_DELIVERY_ATTEMPTS = TIMINGS.MAX_DELIVERY_ATTEMPTS;   // contract
/**
 * fs.watch fires on CREATE, which can beat the writer's content to disk — so a request can
 * read back empty or half-written. Retiring that as "unparseable" turns a transient read
 * into a permanent failure. Give a fresh file this long to become whole, and re-check once.
 */
const PARSE_GRACE_MS = 2_000;

/**
 * The inbox is machine-global by design — that is exactly what lets any surface serve any
 * request. It is also why this subsystem had no way to be EXERCISED: a second fulfiller pointed
 * at the real directory races the installed App for live traffic, which is how a real brief died
 * on 2026-07-27. So the only safe way to test the bus was not to test it, and the
 * 2026-08-12 double-delivery bug was consequently found by a session complaining rather than by
 * a check. Test infrastructure for the bus is the gap the bug exposed.
 *
 * AIOS_BUS_DIR redirects the watch to a throwaway directory so a dev build can be driven end to
 * end without touching real requests.
 *
 * DEV-ONLY ON PURPOSE. A packaged App ignores it entirely. An env var that can silently divert
 * the shipped App away from the real inbox would make every dropped request invisible — the
 * operator would see requests never served, with nothing pointing at the cause. A test seam
 * must not be reachable in production.
 */
export function inboxDir(): string {
  /* A leading `~` is the home folder (from the review: set from PowerShell or cmd it is not expanded, and path.resolve
     made it <cwd>\~\.aios\spawn-inbox, which the dev copy then watched without a word). */
  const raw = (process.env.AIOS_BUS_DIR || '').trim();
  const override = /^~(?=$|[\\/])/.test(raw) ? path.join(os.homedir(), raw.slice(1)) : raw;
  if (override && !app.isPackaged) return path.resolve(override);
  if (override) log(`ignoring AIOS_BUS_DIR in a packaged build — the real inbox is not overridable`);
  /* #283: a dev build never claims from the real inbox. It runs beside the installed App
     (`npm run start:isolated`, every hand test) and announces no presence, so a request it claimed
     was invisible: measured, it held a send addressed to a live session until it was closed, and it
     rewrote the real README's contract stamp from its own branch. Its own folder, under its own
     user data, unless AIOS_BUS_DIR names one; `AIOS_BUS_DIR=~/.aios/spawn-inbox` opts back in. */
  if (!app.isPackaged) return devInboxDir();
  return path.join(os.homedir(), '.aios', 'spawn-inbox');
}

let devInboxNamed = false;
function devInboxDir(): string {
  const dir = path.join(app.getPath('userData'), 'spawn-inbox');
  if (!devInboxNamed) {
    devInboxNamed = true;
    log(`dev build: its own inbox ${dir}, never ~/.aios/spawn-inbox (AIOS_BUS_DIR chooses another)`);
  }
  return dir;
}

/**
 * Document the bus in the directory it serves. `~/.aios/spawn-inbox/` is machine-local
 * runtime state, so no repo path can ship this doc — the handler has to write it, which is
 * also why it cannot drift from the handler. Defers to a Glass doc at the same contract,
 * and never downgrades one declaring a higher contract.
 * A README is never a request (only `*.json` is), so this cannot feed the watcher.
 */
function ensureReadme(dir: string, appVersion: string): void {
  const file = path.join(dir, 'README.md');
  try {
    const ours = buildInboxReadme(appVersion);
    let existing: string | undefined;
    try { existing = fs.readFileSync(file, 'utf8'); } catch { /* absent — the case that matters */ }
    if (!shouldWrite(existing, ours)) return;
    fs.writeFileSync(file, ours);
    log(`wrote ${file}`);
  } catch (e) {
    log(`README not written (${e instanceof Error ? e.message : String(e)})`); // non-fatal
  }
}

/** Absolute path of this surface's presence record. */
function presenceFile(): string {
  return path.join(os.homedir(), '.aios', 'surfaces', `${MY_SURFACE}.json`);
}

/* Is this pid running? `pidAlive` (@the-aios/surface-core/pidAlive): only ESRCH proves absence, and on
   Linux a number that is merely a thread of another process is not a live process. One rule,
   shared with Glass, for every place this file asks. */

/**
 * Liveness for the pid a given record names. A record written BEFORE this boot names nobody,
 * whatever the pid now belongs to: pids restart from low numbers after a reboot, and a crash or
 * power cut leaves the record behind (no `before-quit`), so the old number is soon reused by an
 * unrelated process. `at` is in the record for this; a minute of slack absorbs clock skew.
 */
function aliveFor(rec: ReturnType<typeof parsePresenceRecord>): (pid: number) => boolean {
  return aliveForRecord(rec, Date.now(), os.uptime(), (pid) => pidAlive(pid));
}

/**
 * The pid this App announces: its own main process.
 *
 * `processTreeRoot` exists for Glass, whose extension host and terminals are SIBLINGS under the
 * IDE's root. The App needs no walk — every session pane is a child of its main process — and on
 * Linux the walk does not stop at the App: an AppImage's parent is `systemd --user`, not pid 1, so
 * it climbs out and announces the user's session manager. That pid is an ancestor of every process
 * the user runs, so a plain terminal or tmux session OUTSIDE the App derived surface 'app', and a
 * second App instance always found the record "owned by a live pid" that was never an App.
 * Measured on Linux: three consecutive starts logged `root pid 1289` (systemd --user) against
 * `self 49466`, while the spawned sessions descended from 49466.
 */
function appRoot(): number {
  return process.pid;
}

/** Raw contents of the presence record, or undefined if it is absent or unreadable. */
function readPresence(): string | undefined {
  try { return fs.readFileSync(presenceFile(), 'utf8'); } catch { return undefined; }
}

/**
 * Re-claim the record when it names nobody alive — the backstop that makes presence EVENTUALLY
 * TRUE under every ordering, rather than correct under the orderings we happened to think of.
 *
 * Three ways the file ends up naming no live surface while this App runs, and announce/retract
 * can only ever address the first two:
 *   · a second instance announced over us and then quit, retracting the record it owned;
 *   · we deferred to an incumbent on startup and that incumbent has since exited;
 *   · anyone crashed, was SIGKILLed or lost power — `before-quit` never fires, so a dead pid sits
 *     in the file forever (the three-week `glass.json` in announce's note above).
 * Each is a different ordering of the same two-writer race, and a rule that fixes one re-opens
 * another. Asking "does this name someone alive" needs no ordering at all.
 *
 * Deliberately passive while the record is healthy: if it names a LIVE pid — ours or another
 * instance's — it is left exactly as it is. Two running Apps therefore settle rather than
 * ping-pong ownership every tick, and the one holding it keeps holding it until it exits.
 */
function healPresence(appVersion: string): void {
  if (!app.isPackaged) return;
  try {
    const rec = parsePresenceRecord(readPresence());
    const root = appRoot();
    if (presenceVerdict(rec, root, aliveFor(rec)) === 'leave') return;   // healthy — someone alive owns it
    if (rec?.pid === root && readPresence() !== undefined) return;  // already ours; do not churn the file
    fs.mkdirSync(path.dirname(presenceFile()), { recursive: true });
    const body = presenceBody(root, appVersion);
    fs.writeFileSync(presenceFile(), body);
    log(`presence re-claimed: ${MY_SURFACE} root pid ${root} (record named ${rec?.pid === undefined ? 'nobody' : `dead pid ${rec.pid}`})`);
  } catch { /* non-fatal — the next tick tries again */ }
}

/**
 * Announce this surface so a REQUESTER can derive where it is running.
 *
 * `~/.aios/surfaces/app.json`, outside the inbox on purpose — the watchers claim `*.json`, so a
 * presence file in there would be read as a request. An agent that wants to spawn a worker in the
 * surface it already lives in walks its own process ancestry and compares against these pids; no
 * process-name matching, so it keeps working whichever IDE hosts Glass.
 *
 * Written every startup, and REMOVED on a clean exit (see retractPresence). The liveness check
 * remains the real defence and nothing here weakens it: a crash, a SIGKILL or a power cut all
 * skip the cleanup, so a reader that trusts the file's existence is still wrong. This only stops
 * the directory misleading a human reading it by eye — on this machine a `glass.json` advertising
 * a pid dead since 2026-08-14 sat beside a live `app.json` for three weeks.
 *
 * DEFERS TO A LIVE INCUMBENT rather than clobbering it, and that is the half this protocol was
 * missing. Ownership was checked only on retract, but ANNOUNCE is what assigns ownership — and it
 * assigned it to whoever wrote last, not to whoever is alive. Measured on the test account
 * 2026-09-15: instance A announced at 12:54, a second bundle B announced over it at 12:55:40,
 * B quit ten seconds later, and its retract correctly saw its OWN pid in the file and unlinked it.
 * A was still running and still fulfilling spawns at 12:58 with no record naming it, so every
 * agent following CLAUDE.md's liveness rule concluded no surface existed and refused to spawn.
 * An ownership check on one side of a two-sided protocol cannot hold: whichever side is checked,
 * the other assigns. So the incumbent is left alone while it is alive, and healPresence below
 * closes the remaining orderings (and the crash case, which has no retract at all).
 */
/* The presence record both writers (announce and heal) emit. `capabilities` lets a writer confirm,
   against a LIVE pid, what this surface honours beyond the contract — `kill-expect`
   (core/killGuard): a surface without it ignores `expect` and kills unconditionally. */
function presenceBody(root: number, appVersion: string): string {
  return serializePresenceRecord(buildPresenceRecord({ surface: MY_SURFACE, pid: root, version: appVersion, capabilities: [KILL_EXPECT_CAPABILITY], nowMs: Date.now() }));
}

function announcePresence(appVersion: string): void {
  /* PACKAGED BUILDS ONLY, and this is not tidiness — it prevents a dev instance from corrupting
   * the record the real App depends on. Observed 2026-08-14: a dev App launched from a terminal
   * INSIDE a session the installed App hosts walked up to the installed App's pid and announced
   * that as its own root, overwriting app.json. Harmless there because the value happened to
   * match; launched from a plain terminal it would have written a pid that is NOT the installed
   * App, and every session that App hosts would then derive "neither".
   * There is nothing to gain the other way: nobody needs to route a spawn into a dev build. */
  if (!app.isPackaged) {
    log('presence not announced — dev build (a dev instance must not overwrite the real record)');
    return;
  }
  app.on('before-quit', retractPresence);   // symmetric with the write below; packaged only, same as it
  try {
    const dir = path.join(os.homedir(), '.aios', 'surfaces');
    fs.mkdirSync(dir, { recursive: true });
    /* The App's own main process — see appRoot for why the App does not walk up its ancestry. */
    const root = appRoot();
    const rec = parsePresenceRecord(readPresence());
    if (presenceVerdict(rec, root, aliveFor(rec)) === 'leave') {
      log(`presence left to pid ${rec?.pid} — it is still running, and ours (${root}) must not displace a live surface`);
      return;
    }
    const body = presenceBody(root, appVersion);
    fs.writeFileSync(path.join(dir, `${MY_SURFACE}.json`), body);
    log(`announced presence: ${MY_SURFACE} root pid ${root}${root === process.pid ? '' : ` (self ${process.pid})`}`);
  } catch (e) {
    log(`presence not announced (${e instanceof Error ? e.message : String(e)})`);   // non-fatal
  }
}

/**
 * Withdraw the presence file on a clean exit — tidy-up, never a guarantee.
 *
 * Deliberately narrow: it removes the file ONLY if the pid inside is ours. Two surfaces share
 * this directory and an App that quits must not delete a record it does not own — and the same
 * check saves us from the case where a second instance re-announced over ours while we were
 * running, in which case the live one's file is the correct one to leave behind.
 *
 * Best-effort by construction. `before-quit` does not fire on SIGKILL or a crash, which is
 * exactly why readers gate on a running pid instead of on this file existing.
 */
function retractPresence(): void {
  try {
    const f = presenceFile();
    const mine = appRoot();
    const body = parsePresenceRecord(readPresence());
    if (!mayRetract(body, mine)) { log(`presence left in place — ${f} names pid ${body?.pid}, not ours (${mine})`); return; }
    fs.unlinkSync(f);
    log(`presence retracted: ${MY_SURFACE}`);
  } catch { /* absent, unreadable, or already gone — all fine */ }
}

function emit(win: BrowserWindow | undefined, kind: string, payload: Record<string, unknown>): void {
  /* Not to a page whose process died (viewHealth): it is dropped anyway, and Electron logs each such send. */
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed() && !win.webContents.isCrashed()) {
    win.webContents.send('shell:intent', { ...payload, kind })   // kind LAST: the routing key can never be shadowed by a payload field;
  }
}

/** Live session by sanitized name, from the authoritative registry. */
function targetByName(name: string): (SendTarget & { version?: string; remoteControl?: true }) | undefined {
  /* Exact first, else the ONE live session whose name cleans to the same handle (core/nameMatch,
     app#58's idea): `--name Market-desk` is reachable as `market-desk`. Ambiguous → none, and that
     includes two sessions registered under the very same name: the first one the registry lists
     is not "the" session (@the-aios/surface-core/nameResolve). The verbs refuse an ambiguous name up
     front and say so (ambiguousNames below); this is what keeps a later step from picking one. */
  const all = aios.listRunningAgents();
  const v = resolveName(name, all.map((a) => a.name));
  const hit = v.kind === 'one' ? all.find((a) => a.name === v.name) : undefined;
  if (!hit || !Number.isInteger(hit.pid) || hit.pid <= 1) return undefined;
  return {
    name: hit.name, pid: hit.pid,
    status: String(hit.status || ''), sessionId: String(hit.sessionId || ''),
    ...(hit.version ? { version: hit.version } : {}),
    ...(hit.remoteControl ? { remoteControl: true as const } : {}),
  };
}

/* The process table: pid, parent, process group, program. Read once per kill, and only on a kill.
   Windows has no `ps` and no process groups: an empty table makes killScope answer "the pid alone". */
function processTable(): ReturnType<typeof parsePsRows> {
  if (process.platform === 'win32') return [];
  try { return parsePsRows(execFileSync('ps', ['-axo', 'pid=,ppid=,pgid=,comm='], { encoding: 'utf8', timeout: 2000 })); } catch { return []; }
}

/* What identifies a process beyond its number: when it started, and whether it has exited and is
   only waiting to be collected. Undefined when it is gone or `ps` cannot say. */
function procIdentity(pid: number): { startedAt: string; zombie: boolean } | undefined {
  try {
    const out = execFileSync('ps', ['-o', 'stat=,lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim();
    const m = /^(\S+)\s+(.+)$/.exec(out);
    return m ? { zombie: m[1].startsWith('Z'), startedAt: m[2].trim() } : undefined;
  } catch { return undefined; }
}

/**
 * The signals and the clock a kill uses, bound to ONE process: the one that is at `pid` now.
 * `running` answers for that process only. Pids are reused within minutes on a busy machine, so
 * once the session exits its number can be another process's before the grace is over; a SIGKILL
 * to "that pid's group" would then land on a stranger. A different start time is "not running".
 */
function killIoFor(pid: number, born: string | undefined): KillIo {
  return {
    signal: (pidOrGroup, sig) => { process.kill(pidOrGroup, sig); },
    running: (p) => {
      if (p !== pid || born === undefined) return false;   // identity unknown: never escalate
      const now = procIdentity(p);
      return !!now && !now.zombie && now.startedAt === born;
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
  };
}

/**
 * Close a session the bus was asked to kill (@the-aios/surface-core/killSession).
 *
 * When the session's process group is provably nothing but the session (it is `claude`; the group
 * is led by it, or by its direct parent when that is the `spawn` wrapper's launcher; every member
 * is the session's; no other session is in it), the GROUP gets SIGTERM, and SIGKILL if the session
 * is still running five seconds later. That is what ends the wrapper's loop with the session,
 * where a signal to the pid alone left the loop to start a new `claude` under the same name.
 *
 * In every other case the pid gets one SIGTERM and nothing more, exactly as before: a session
 * hosted by an editor or another app sits in its host's group, a script or a terminal profile may
 * lead it, and a registry entry can outlive its process.
 * Not awaited: the request is not settled here (settleKill holds it until the window says what it did
 * with the tabs); how the session ended is logged when known.
 */
function closeSession(name: string, pid: number): void {
  /* WHO is at this pid, read before anything else. Everything below (the table, the scope, the
     signals) is about the process that is there NOW; if the session exits and the number is
     reused at any point after this line, the start time differs and no SIGKILL follows. */
  const born = procIdentity(pid)?.startedAt;
  const others = aios.listRunningAgents().map((a) => a.pid).filter((p) => Number.isInteger(p) && p > 1 && p !== pid);
  const rows = processTable();
  const ppid = rows.find((r) => r.pid === pid)?.ppid;
  let parentCommand: string | undefined;
  if (ppid && ppid > 1) {
    try { parentCommand = execFileSync('ps', ['-o', 'command=', '-p', String(ppid)], { encoding: 'utf8', timeout: 2000 }).trim(); } catch { /* unknown: the parent cannot count as the launcher */ }
  }
  const scope = killScope(rows, pid, process.pid, others, process.platform, parentCommand);
  if (scope.scope === 'pid') {
    log(`kill '${name}': SIGTERM to pid ${pid} alone — ${rows.length ? scope.why : 'the process table could not be read'}`);
  } else {
    const members = rows.filter((r) => r.pgid === scope.pgid).map((r) => r.pid);
    log(`kill '${name}': SIGTERM to process group ${scope.pgid} (${members.length} processes: ${members.join(' ')})`);
  }
  void terminate(scope, pid, killIoFor(pid, born)).then((r) => {
    if (r.ended === 'on-kill') log(`kill '${name}': pid ${pid} still running ${Math.round(r.afterMs / 1000)} s after SIGTERM — SIGKILL sent to its process group`);
    else if (r.ended === 'on-term') log(`kill '${name}': pid ${pid} no longer running ${r.afterMs} ms after SIGTERM`);
    else if (r.ended === 'not-permitted') log(`kill '${name}': could not signal ${r.scope === 'group' ? 'its process group' : `pid ${pid}`} (${r.code})`);
    else if (r.ended === 'already-gone') log(`kill '${name}': pid ${pid} was already gone`);
  }).catch((e) => log(`kill '${name}': ${e instanceof Error ? e.message : String(e)}`));
}

/** The live sessions a name is ambiguous between, or undefined when it means one or none. */
function ambiguousNames(name: string): string[] | undefined {
  const v = resolveName(name, aios.listRunningAgents().map((a) => a.name));
  return v.kind === 'ambiguous' ? v.names : undefined;
}

/* Is the process that stamped a hold still running? A hold is always stamped by an App or a Glass of
   THIS user, which this process can always signal, so here EPERM does not mean "alive and not ours":
   it means the holder died and its pid now belongs to someone else's process (after a reboot, a
   system daemon). Reading that as alive would leave an orphan hold unadopted for a day, queue every
   later send to its target behind it, and block the unattended install, which waits for zero holds. */
const alive = (pid: number): boolean => ownPidAlive(pid);

/* The renderer's verdict on the last send it was asked to make. Fire-and-forget
   emit + wait-for-the-transcript was the old shape, and it could not tell "delivered, waiting
   to see it" from "there was nothing here to deliver to". A pane that is gone, or that is no
   longer running the session, is knowable IMMEDIATELY — and knowing it early is what stops a
   request burning its whole release budget before anyone finds out. */
/* #81 — what each pane's operator is doing, by session name (renderer → bus:composing). */
const composing = new Map<string, { composing: boolean; at: number }>();
const DEFERRED_TYPING = 'deferred: the operator is typing in this session';   // renderer BUS_DEFERRED_TYPING
ipcMain.on('bus:composing', (_e, v: { name: string; composing: boolean }) => {
  if (v && v.name) composing.set(sessionKey(v.name), { composing: !!v.composing, at: Date.now() });
});
const sendVerdicts = new Map<string, { ok: boolean; reason: string; at: number }>();
ipcMain.on('bus:sendResult', (_e, v: { name: string; ok: boolean; reason: string }) => {
  if (v && v.name) sendVerdicts.set(v.name, { ok: !!v.ok, reason: String(v.reason || ''), at: Date.now() });
});
/* What the renderer did with the last `closeByName`: tabs closed, and tabs left because a command is
   running in their shell. Without it the bus logged "closed any pane of that name" whether or not a
   pane was found, and a kill for a session that had already ended retired as done with its tab open. */
type BusyTab = { shell: number; child: number };
type CloseVerdict = { closed: number; busy: BusyTab[]; refused: boolean };
/* Keyed by a token per request, not by name: two kills for one name in a row must each read their
   own answer. Taken once and removed, so the map does not grow. */
const closeVerdicts = new Map<string, CloseVerdict>();
let closeAsks = 0;
/* Asks the bus stopped waiting for. A late answer is logged for what it says and never stored, so the
   map cannot grow with kills nobody is waiting on any more. */
const abandonedAsks = new Set<string>();
ipcMain.on('bus:closeResult', (_e, v: { ask: string; closed: number; busy: BusyTab[]; refused: boolean }) => {
  if (!v || !v.ask) return;
  const ask = String(v.ask);
  const busy = (Array.isArray(v.busy) ? v.busy : []).map((b) => ({ shell: Number(b?.shell) || 0, child: Number(b?.child) || 0 }));
  if (abandonedAsks.delete(ask)) {
    log(`late answer for ${ask}: closed ${Number(v.closed) || 0} terminal(s)${busy.length ? `, left ${busy.length} open` : ''}`);
    return;
  }
  closeVerdicts.set(ask, { closed: Number(v.closed) || 0, busy, refused: !!v.refused });
});
/** Wait for the renderer's answer about the tabs. Undefined means no window answered (none is open,
 *  or it is slow): "no information", which is logged as such and never read as "closed". */
async function awaitCloseVerdict(ask: string): Promise<CloseVerdict | undefined> {
  /* Up to 40 s: on Windows the renderer waits for a PowerShell scan of the process table, which takes
     seconds and has its own 30 s timeout. The request stays held meanwhile. */
  for (let i = 0; i < 800; i++) {
    const v = closeVerdicts.get(ask);
    if (v) { closeVerdicts.delete(ask); return v; }
    await new Promise((r) => setTimeout(r, 50));
  }
  abandonedAsks.add(ask);
  return undefined;
}

/** Wait briefly for the renderer's verdict. Undefined means it never answered — treat that as
 *  "no information", never as failure: a slow renderer must not retire a good request. */
async function awaitSendVerdict(name: string, since: number): Promise<{ ok: boolean; reason: string } | undefined> {
  for (let i = 0; i < 20; i++) {                     // ~1s, generous for an IPC round trip
    const v = sendVerdicts.get(name);
    if (v && v.at >= since) return { ok: v.ok, reason: v.reason };
    await new Promise((r) => setTimeout(r, 50));
  }
  return undefined;
}

/* Payload store for spilled prompts. NOT inside the inbox: that directory is watched for
   `*.json` requests and a stray file there is a request-shaped question nobody wants to
   answer. Files are aged out on every write — they hold arbitrary prompt text, which can be
   anything the operator has been discussing, so they must not accumulate forever.
   #361: beside the inbox this App serves (core/sendSpills payloadDirFor): ~/.aios/bus-payloads for the installed App, and a
   dev run's own folder under its user data, never the operator's real one. */
function payloadDir(): string {
  return payloadDirFor(inboxDir());
}
function sweepPayloads(): void {
  const dir = payloadDir();
  const now = Date.now();
  try {
    for (const f of fs.readdirSync(dir)) {
      const fp = path.join(dir, f);
      try { if (isStalePayload(fs.statSync(fp).mtimeMs, now)) fs.unlinkSync(fp); } catch { /* next */ }
    }
  } catch { /* no dir yet */ }
}
/** Write a long prompt to disk; returns the path, or '' if it could not be written. */
function writePayload(name: string, prompt: string): string {
  try {
    const dir = payloadDir();
    fs.mkdirSync(dir, { recursive: true });
    sweepPayloads();
    return writeUniquePayload(dir, name, prompt);   // a name no other spill can share, never overwritten (core/sendSpills)
  } catch { return ''; }
}

/**
 * The most recent CLOSED session that answers to this name.
 *
 * The registry cannot answer this — it holds only live sessions, so the moment a worker exits
 * its entry is gone. Transcripts persist and carry `agent-name` records, so they are the durable
 * name→session mapping, and `latestAgentName` takes the LAST record because a session can rename
 * itself (0.9.3) and answers to its newest name.
 *
 * NOT BOUNDED BY AGE ANY MORE. This read only the 60 newest transcripts, which on a busy fleet is
 * about a day and a half: five resumes of workers idle since the day before dead-lettered in one
 * morning with their transcripts on disk. The lookup now goes through a persisted, incremental
 * index of every transcript (main/resumeIndex), built once in the background at bus start and
 * refreshed before each lookup by reading only the files that changed. It is async, so the bus
 * never waits on a history read.
 */
const resumeIndex = new ResumeIndex(
  path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'),   // review 18: honour CLAUDE_CONFIG_DIR
  path.join(os.homedir(), '.aios', 'resume-index.json'),
);
function resumeIdFor(name: string, excludeSessionId?: string): Promise<string | undefined> {
  return resumeIndex.lookup(name, excludeSessionId).catch(() => undefined);
}
/* The session's current name as its own transcript says it NOW (the last 2 MB hold the newest records), or '' when
   it matches `want` or cannot be read. A read failure never blocks a resume: the index already matched the name. */
function currentNameIfStale(sessionId: string, want: string): string {
  const f = resumeIndex.fileOf(sessionId);
  if (!f) return '';
  try {
    const st = fs.statSync(f);
    const len = Math.min(st.size, 2 * 1024 * 1024);
    const fd = fs.openSync(f, 'r');
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      return staleResumeName(buf.toString('utf8'), want);
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

/** Every send currently held by any surface (both surfaces' `.holding` files). */
function heldSends(): (QueuedSend & { deliver?: string })[] {
  const dir = inboxDir();
  const out: (QueuedSend & { deliver?: string })[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json.holding')); } catch { return out; }
  for (const n of names) {
    try {
      const b = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as Record<string, unknown>;
      if (!isQueuedDelivery(normalizeVerb(b.action), b) || typeof b.name !== 'string') continue;   // sends + resume-to-live (should-fix 11)
      const c = parseClaim(b._claim);
      /* A hold whose holder is DEAD is not in line (review should-fix 8): it would block its target
         until someone adopts it. The periodic adoption below picks it up. */
      if (c && !alive(c.pid)) continue;
      out.push({
        key: n, target: sessionKey(b.name), from: cleanFrom(b.from), queuedAt: queuedAtOf(b, c ? c.at : fs.statSync(path.join(dir, n)).mtimeMs),
        /* #266: only a send naming the file it replaces retires it (the shared queue checks the sender). */
        replaces: normalizeVerb(b.action) === 'send' && typeof b.replaces === 'string' ? b.replaces : undefined,
        batchable: normalizeVerb(b.action) === 'send' && typeof b.prompt === 'string' && !!b.prompt && !/^\s*\//.test(b.prompt),
        bytes: typeof b.prompt === 'string' ? Buffer.byteLength(b.prompt, 'utf8') : 0,
        ...(b.deliver === DELIVER_WHEN_TURN_IDLE ? { deliver: DELIVER_WHEN_TURN_IDLE } : {}),   // #349: a batch stops where this differs
      });
    } catch { /* mid-write or gone */ }
  }
  return out;
}
/** How many sends are held mid-delivery right now — the unattended install waits for zero. */
export function heldSendCount(): number {
  return heldSends().length;
}


/** Move a request to `.undelivered`, recording why. Loud beats silent. */
/**
 * Resolve a tier rung to a model id by asking the ONE table that owns it.
 *
 * The App launches `claude` straight from a login shell rather than through the `spawn` shell
 * function, which is legitimate — it fulfils natively by design. What was not legitimate is
 * that it carried its own rung list and its own rung→model map to compensate, and both went
 * stale the moment the ladder grew from two rungs to four: three rungs were dropped and two
 * resolved to the wrong model. So there is no table here. `hooks/resolve-tier` is the table,
 * and this asks it.
 *
 * Its contract, and every branch below exists because getting one wrong reproduces the bug:
 *  · exit 0 + text   → pass `--model <text>`
 *  · exit 0 + EMPTY  → a REAL answer (`judgment` = the launcher's default). Ask the script a
 *                      second question, `--launch-model`, for the id the wrapper would start,
 *                      and let the operator's $CLAUDE_MODEL win over it as the wrapper does
 *                      (#230). A framework without that question: no flag at all, as before —
 *                      never `--model ""`, which pins the empty string.
 *  · exit 2          → an unknown rung. REFUSE the spawn and surface the script's stderr,
 *                      which lists the valid rungs. Defaulting on a typo IS this bug.
 *  · script absent   → also refuse. The App auto-updates itself, the hook arrives with
 *                      `/aios:update`, so an operator can genuinely have this build and not
 *                      the script — and a silent default there is the same silent default we
 *                      are removing. Say what is missing and how to get it.
 */
function resolveTier(tier: string): TierAnswer {
  const root = aios.frameworkRoot();
  if (!root) return { error: `cannot resolve tier '${tier}': no framework root found` };
  /* hooks/pipeline/resolve-tier since v0.8.19, hooks/resolve-tier before (aios#309): the new place first. */
  const rel = findHook('resolve-tier', (r) => fs.existsSync(path.join(root, r))) ?? hookCandidates('resolve-tier')[0];
  const hook = path.join(root, rel);
  if (!fs.existsSync(hook)) {
    return { error: `cannot resolve tier '${tier}': ${hook} is missing — run /aios:update to sync it, or pass an explicit "model" instead` };
  }
  /* An interpreter, not the bare word `bash` — see resolveBash(). Refusing by NAME is the point:
     the old failure surfaced as `spawnSync bash ENOENT`, which reads like the hook is broken when
     the truth is that this process has no shell. A dead letter that names the missing interpreter
     tells the operator what to install; `ENOENT` sends them to the wrong file. */
  const bash = resolveBash();
  if (!bash) {
    return { error: `cannot resolve tier '${tier}': no bash interpreter found for this process `
      + `(checked $SHELL, PATH via 'where bash', and the Git for Windows locations). `
      + `Install Git for Windows, or pass an explicit "model" instead — resolve-tier is a bash hook `
      + `and a Node process inherits no shell.` };
  }
  /* Both questions go through the pure core (core/tierResolve): the plain one, and for a rung that
     answers empty, `--launch-model`, which names what the launcher starts (#230). */
  return resolveTierWith(tier, (args) => {
    try {
      const out = execFileSync(bash, [hook, ...args], { encoding: 'utf8', timeout: 10_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      return { status: 0, stdout: out, stderr: '' };
    } catch (e) {
      /* execFileSync throws on any non-zero exit. The script puts the reason AND the valid rungs
         on stderr, so it is quoted rather than replaced by a message of our own. */
      const err = e as { stderr?: Buffer | string; status?: number; message?: string };
      return { status: typeof err.status === 'number' && err.status !== 0 ? err.status : 1, stdout: '', stderr: String(err.stderr ?? '').trim() || err.message || '' };
    }
  });
}


/** The plugins whose commands the bus passes on (core/busText), read when one is met: a plugin added today counts today. */
const busPlugins = (): string[] => aiosPlugins(aios.frameworkRoot());

function markUndelivered(fromPath: string, req: BusRequest | null, reason: string): void {
  log(`DEAD LETTER — a message to '${req?.name ?? '?'}' was never delivered: ${reason}`);
  const dest = undeliveredPathFor(fromPath);
  try {
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(fs.readFileSync(fromPath, 'utf8')); } catch { /* keep what we know */ }
    body._undelivered = { reason, at: Date.now(), surface: MY_SURFACE };
    fs.writeFileSync(dest, JSON.stringify(body, null, 2) + '\n');
    fs.unlinkSync(fromPath);
  } catch {
    try { fs.renameSync(fromPath, dest); } catch { /* already gone */ }
  }
  log(`UNDELIVERED ${path.basename(dest)} — ${reason}${req ? ` (${req.action} '${req.name}')` : ''}`);
}

/**
 * #182: a session the bus opened is waiting on Claude Code's folder-trust question. The request
 * was already claimed and logged as delivered, so without this the sender sees a success while
 * nothing runs. Leave a dead letter naming why (`/today` and `/close-day` surface them); the App
 * never answers the question itself. Returns the reason, for the operator's notice.
 */
export function reportTrustBlocked(name: string): string {
  const reason = trustBlockedReason(name);
  const dest = trustLetterPath(name);
  try {
    fs.writeFileSync(dest, JSON.stringify({ name, _undelivered: { reason, at: Date.now(), surface: MY_SURFACE } }, null, 2) + '\n');
  } catch { /* the log line below still records it */ }
  log(`TRUST QUESTION — '${name}' is waiting on Claude Code's folder-trust question and has not started: ${path.basename(dest)}`);
  return reason;
}
function trustLetterPath(name: string): string {
  return path.join(inboxDir(), `${String(name || 'session').replace(/[^A-Za-z0-9._-]/g, '-')}-trust-question.json${UNDELIVERED_SUFFIX}`);
}
/** The session started after all (the operator answered the question): its trust dead letter is no longer true. */
export function clearTrustBlocked(name: string): void {
  try { fs.unlinkSync(trustLetterPath(name)); log(`TRUST QUESTION answered — '${name}' started; its dead letter is removed`); } catch { /* already gone */ }
}

/* Review nit: a superseded message used to be deleted, which reads exactly like a delivery to the
   sender. It is archived with what replaced it, out of the live inbox, and pruned after a week. */
function archiveSuperseded(heldPath: string, by: string): void {
  try {
    const dir = path.join(path.dirname(heldPath), '_archive');
    fs.mkdirSync(dir, { recursive: true });
    const body = JSON.parse(fs.readFileSync(heldPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(path.join(dir, supersededName(path.basename(heldPath))), JSON.stringify(supersededBody(body, by, MY_SURFACE, Date.now(), writtenName(path.basename(heldPath))), null, 2) + '\n', { mode: ARCHIVE_MODE });
    fs.unlinkSync(heldPath);
    for (const n of fs.readdirSync(dir)) {
      if (!n.endsWith(SUPERSEDED_SUFFIX)) continue;
      try { if (Date.now() - fs.statSync(path.join(dir, n)).mtimeMs > SUPERSEDED_KEEP_MS) fs.unlinkSync(path.join(dir, n)); } catch { /* gone */ }
    }
  } catch { try { fs.unlinkSync(heldPath); } catch { /* already gone */ } }
}

/**
 * #266: take the batch `batchFor` chose. Each part is read, recorded in the carrying request's own
 * held file under `_batch` (so its dead letter, if it gets one, holds every part), and only then moved
 * to `_archive/<name>.json.batched`. A part that vanished or cannot be read is left out, never guessed.
 */
function takeBatch(heldPath: string, keys: readonly string[]): { key: string; prompt: string; from?: string; queuedAt: number }[] {
  if (!keys.length) return [];
  const dir = path.dirname(heldPath);
  const parts: { key: string; prompt: string; from?: string; queuedAt: number; body: Record<string, unknown> }[] = [];
  for (const key of keys) {
    try {
      const body = JSON.parse(fs.readFileSync(path.join(dir, key), 'utf8')) as Record<string, unknown>;
      if (typeof body.prompt !== 'string' || !body.prompt) continue;
      parts.push({ key, prompt: body.prompt, from: cleanFrom(body.from), queuedAt: queuedAtOf(body, Date.now()), body });
    } catch { /* gone or mid-write: not taken */ }
  }
  if (!parts.length) return [];
  try {
    const mine = JSON.parse(fs.readFileSync(heldPath, 'utf8')) as Record<string, unknown>;
    mine._batch = parts.map((p) => ({ key: p.key, from: p.from, prompt: p.prompt, _queuedAt: p.queuedAt }));
    fs.writeFileSync(heldPath, JSON.stringify(mine, null, 2) + '\n');
  } catch { return []; }   // cannot record them: deliver this one alone, and the others keep their own turn
  const archive = path.join(dir, '_archive');
  try { fs.mkdirSync(archive, { recursive: true }); } catch { /* exists */ }
  const taken: { key: string; prompt: string; from?: string; queuedAt: number }[] = [];
  for (const p of parts) {
    try {
      fs.writeFileSync(path.join(archive, batchedName(p.key)), JSON.stringify(batchedBody(p.body, path.basename(heldPath), MY_SURFACE, Date.now()), null, 2) + '\n', { mode: ARCHIVE_MODE });
      fs.unlinkSync(path.join(dir, p.key));
      taken.push({ key: p.key, prompt: p.prompt, from: p.from, queuedAt: p.queuedAt });
    } catch { /* still in the inbox: it keeps its own turn */ }
  }
  try {
    for (const n of fs.readdirSync(archive)) {
      if (!n.endsWith(BATCHED_SUFFIX)) continue;
      try { if (Date.now() - fs.statSync(path.join(archive, n)).mtimeMs > SUPERSEDED_KEEP_MS) fs.unlinkSync(path.join(archive, n)); } catch { /* gone */ }
    }
  } catch { /* no archive */ }
  return taken;
}

/* #70 — a kill its own `expect` refused. Kept beside superseded messages (same week-long keep), so
   the writer can still read why, and out of the live inbox, so nothing reads it as owed. */
const REFUSED_SUFFIX = '.refused.json';
function archiveRefusedKill(heldPath: string, reason: string): void {
  try {
    const dir = path.join(path.dirname(heldPath), '_archive');
    fs.mkdirSync(dir, { recursive: true });
    const body = JSON.parse(fs.readFileSync(heldPath, 'utf8')) as Record<string, unknown>;
    body._refused = { reason, at: Date.now(), surface: MY_SURFACE };
    const base = path.basename(heldPath).replace(/\.json.*$/, '');
    fs.writeFileSync(path.join(dir, `${base}-${Date.now()}${REFUSED_SUFFIX}`), JSON.stringify(body, null, 2) + '\n');
    fs.unlinkSync(heldPath);
    for (const n of fs.readdirSync(dir)) {
      if (!n.endsWith(REFUSED_SUFFIX)) continue;
      try { if (Date.now() - fs.statSync(path.join(dir, n)).mtimeMs > SUPERSEDED_KEEP_MS) fs.unlinkSync(path.join(dir, n)); } catch { /* gone */ }
    }
  } catch { markUndelivered(heldPath, null, reason); }   // could not archive: the dead letter still records it
}

/** Hand a claim back for a sibling surface/window to try, bounded by `_releases`. */
function releaseForSibling(heldPath: string, req: BusRequest, reason: string): boolean {
  if (!shouldReleaseForSibling(req.releases ?? 0, MAX_RELEASES)) return false;
  const releases = (req.releases ?? 0) + 1;
  const back = heldPath.slice(0, -HOLD_SUFFIX.length);
  try {
    const body0 = JSON.parse(fs.readFileSync(heldPath, 'utf8')) as Record<string, unknown>;
    const body = withTried(body0, fulfillerId(MY_SURFACE, process.pid));   // so I never re-claim my own release
    delete body._claim;                     // an unclaimed file is what a sibling can take
    body._releases = releases;   // the shared bookkeeping name (review nit: was `releases`, Glass reads `_releases`)
    delete body.releases;
    fs.writeFileSync(back, JSON.stringify(body, null, 2) + '\n');
    fs.unlinkSync(heldPath);
    log(`released ${path.basename(back)} for a sibling (${reason}); release ${releases}/${MAX_RELEASES}; tried=[${triedBy(body).join(',')}]`);
    /* NOTHING ROTS. My own watcher will now skip this file (I am in `_tried`), and if no sibling
       is running there is nobody left to fire. So the releaser — already awake — owns the honest
       ending: re-check after the same grace an absent addressee gets, and dead-letter if the file
       is still sitting there unclaimed. Without this, `_tried` would trade a false dead letter
       for a silent one, which is a worse bargain. */
    setTimeout(() => recheck(back), RETIRE_TTL_MS).unref?.();
    return true;
  } catch { return false; }
}

/**
 * Wait for the window's page before a step only the page can do (main/viewHealth.ts): typing a
 * `send` into its tab, opening the tab of a spawn or a resume. True when the page is ready. False
 * when it did not come back in time, or the request left the held file meanwhile. In that case the
 * request is already handed to a sibling or dead-lettered with the reason, never dropped: what was
 * dropped before was a request emitted into a page that no longer existed, then logged as done.
 */
async function waitForView(heldPath: string, req: BusRequest, verb: string): Promise<boolean> {
  if (viewHealth.isReady()) return true;
  const waitMs = viewWaitMs();
  log(`holding ${verb} '${req.name}': the App's window cannot take it (${viewHealth.reason()}); waiting up to ${Math.round(waitMs / 1000)} s for it to come back`);
  const back = await viewHealth.waitReady(waitMs);
  if (!fs.existsSync(heldPath)) return false;   // adopted, superseded or removed meanwhile
  if (back) { log(`${verb} '${req.name}': the App's window is back; going on`); return true; }
  const why = viewGoneReason(verb, req.name, viewHealth.reason(), viewHealth.goneSince(), waitMs);
  /* Handed back only when another surface is running and may take it. With none, a release just waits out the retire
     TTL and then dead-letters as "no other surface took it", which loses the reason: so the dead letter is written now. */
  if (req.surface !== MY_SURFACE && otherSurfaceRunning() && releaseForSibling(heldPath, req, why)) return false;
  markUndelivered(heldPath, req, why);
  return false;
}

/** Is a surface other than this one running (its presence record names a live pid)? */
function otherSurfaceRunning(): boolean {
  let names: string[] = [];
  try { names = fs.readdirSync(path.join(os.homedir(), '.aios', 'surfaces')); } catch { return false; }
  return names.some((f) => f.endsWith('.json') && f.slice(0, -5) !== MY_SURFACE && addresseeRunning(f.slice(0, -5), alive));
}

/**
 * `send` is the only verb its target's state can refuse, so it gets the full
 * hold → deliver → verify lifecycle. The file on disk IS the queue, so a crash mid-hold
 * leaves a recoverable artifact rather than a lost message.
 */
/**
 * #365: a send writes its payload file when it is claimed, before it knows whether it will go out alone. If it then goes
 * out inside a batch (a new payload file), or is batched into an older one, superseded or dead-lettered, the file it wrote
 * is never pointed to. So each send records the payload files it wrote and the ones whose pointer it emitted, and on the
 * way out removes every file it wrote and never pointed to. A file whose pointer went out stays (the aging sweep removes it).
 */

async function runSend(
  win: () => BrowserWindow | undefined,
  heldPath: string,
  req: BusRequest,
  claimedAt: number,
): Promise<void> {
  const spills: SendSpills = { written: [], pointed: new Set() };
  try { await runSendOnce(win, heldPath, req, claimedAt, spills); }
  finally { for (const f of unusedSpills(spills)) { try { fs.rmSync(f, { force: true }); } catch { /* the aging sweep */ } } }
}

async function runSendOnce(
  win: () => BrowserWindow | undefined,
  heldPath: string,
  req: BusRequest,
  claimedAt: number,
  spills: SendSpills,
): Promise<void> {
  if (!req.prompt) { markUndelivered(heldPath, req, "send request carried no 'prompt'"); return; }
  if (req.fieldError) { markUndelivered(heldPath, req, req.fieldError.reason); return; }
  /* Two live sessions answer to this name: typed into either, the message may reach the wrong one.
     Refused here, naming them, on both surfaces (@the-aios/surface-core/nameResolve). */
  const clash = ambiguousNames(req.name);
  if (clash) { markUndelivered(heldPath, req, ambiguousReason(req.name, clash)); return; }
  /* Spill BEFORE anything else looks at the text. A prompt over the measured
     inline ceiling is written to a payload file and what gets typed is a pointer to it.
     Nothing downstream may see the long form: the needle is taken from the DELIVERED text so
     verification proves the pointer arrived, and a verified pointer is a verified message —
     whereas verifying a needle from the long form would confirm a message we never sent.
     If the spill itself fails we mark undelivered. Loud beats a partial prompt. */
  let deliverText = req.prompt;
  let curSpill = '';   // the payload file deliverText points to, if any
  if (needsPointer(req.prompt)) {
    const spilled = writePayload(req.name, req.prompt);
    if (spilled) { spills.written.push(spilled); curSpill = spilled; }
    if (!spilled) {
      markUndelivered(heldPath, req, `prompt is ${byteLength(req.prompt)} bytes (inline limit ${INLINE_LIMIT}) and the payload file could not be written`);
      return;
    }
    deliverText = pointerText(spilled);
    log(`send → '${req.name}' ${hasControlChar(req.prompt) ? 'holds a control character, which is never typed' : `is ${byteLength(req.prompt)} bytes`}; delivering a pointer to ${spilled}`);
  }
  /* What the bus may put into a session (core/busText): anything else is refused before it waits its turn, and the text as
     it is about to be typed is checked once more below. */
  const refusal = typedTextRefusal(req.prompt, deliverText, busPlugins);
  if (refusal) { markUndelivered(heldPath, req, `send to '${req.name}' refused: ${refusal}`); return; }
  let needle = safeNeedle(deliverText);
  /* The delivered text is fixed at the FIRST type — a message that queued gets its age
     stamped on, so the needle and baseline are taken from that text, then. */
  const rawDeliver = deliverText;
  let stampDropLogged = false;   // said once per send, not on every pass of a hold
  let replaceRefusalLogged = false;   // #266: said once per send
  /* #407: what a taken batch types, built once. Its parts are archived the moment it is taken, so
     a later pass of this loop (a hold on an open draft, on background subagents) finds none of
     them held and must not fall back to this request's own prompt. */
  let batchTaken: string | undefined;
  /* When this request FIRST queued (not when this surface claimed it) — the queue order,
     the age stamp and the 24 h ceiling all read it, so an adopted hold keeps its place. */
  let queuedAt = claimedAt;
  try { queuedAt = queuedAtOf(JSON.parse(fs.readFileSync(heldPath, 'utf8')), claimedAt); } catch { /* keep the claim time */ }
  let firstTypedAt = 0;
  let heldForDraft = false;   // one log line per request when a draft holds it
  /* Count deliveries in what was appended since this send began — never the whole file. */
  const since = new TranscriptSince();
  const count = (sid: string): number | null => {
    const appended = since.read(sid);
    return appended === null ? null : countDeliveries(appended, deliverText, needle, claimedAt);
  };
  /* #179: a copy that landed in one of the target's subagents instead of the target. It ends the
     send (never typed again) with a dead letter naming where it went. */
  const subSince = new SubagentsSince();
  const landedInSubagent = (sid: string): boolean => {
    if (!firstTypedAt || baseline === undefined) return false;
    const subCopies = countDeliveries(subSince.read(sid), deliverText, needle, firstTypedAt);   // only copies written after the first type
    if (!landedInSubagentOnly(count(sid), baseline, subCopies)) return false;   // the session has its own copy: delivered
    markUndelivered(heldPath, req, landedInSubagentReason(req.name));
    return true;
  };
  let heldForSubagents = false;   // one log line per request while subagents hold it
  let subHoldSince = 0;           // when this send first found subagents running (the pre-type cap counts from here)
  /* A busy target whose TURN is idle is busy only on background agents (core/turnGate). Time held on that alone is
     counted across the send and capped like #179's hold; with `"deliver":"when-turn-idle"` it is typed at once. */
  const whenTurnIdle = req.deliver === DELIVER_WHEN_TURN_IDLE;
  let backgroundMs = 0;
  let lastBackgroundAt = 0;
  let heldForBackground = false;   // one log line per request
  let typedPastBackground = false; // one log line per request
  /* Why it is waiting, written into the held file (`_hold`) when the reason changes, so a sender can read it there. */
  let heldWhy: HoldWhy | '' = '';
  const noteHold = (why: HoldWhy | null, text = ''): void => {
    if ((why ?? '') === heldWhy) return;
    heldWhy = why ?? '';
    writeHoldNote(heldPath, why ? { why, text, since: Date.now(), surface: MY_SURFACE } : null);
  };
  /* A transcript we cannot read cannot verify anything, and re-typing on that is how one message
     arrived three times. Typed once → done, said plainly; never typed → nothing to finish here. */
  const finishUnverifiable = (): void => {
    try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
    log(`delivered → '${req.name}' (typed once; its transcript could not be read, so it is not verified and will not be re-typed)`);
  };
  let attempts = 0;   // how many times we have actually TYPED into the target
  /* Captured ONCE, before the first type, and reused by every attempt in this runSend.
     It used to be recomputed at the top of each iteration, which made a LATE delivery invisible:
     attempt 1 lands after the verify window closes, attempt 2 re-reads the baseline and absorbs
     attempt 1's own turn into it, so `now - baseline` is 0 forever and the loop re-types a message
     that already arrived. A baseline that moves cannot detect the thing it is a baseline for.
     This is the other half of the 2026-08-12 four-deliveries bug, and the half that made it
     unrecoverable: even after the text had landed, no later poll could ever prove it. */
  let baseline: number | undefined;
  /* The name stopped meaning one session while this send was in flight (a second session took
     it). The lookup below then finds nobody, and without this the request would end as "no live
     session by that name", which is false. It ends here instead, saying what happened: refused
     if nothing was typed yet; and if the text WAS typed once, that it may have arrived and could
     not be verified, so the sender checks before sending it again. The lookup itself is unchanged:
     the loop follows the name, as it always did, and never types into a name two sessions share. */
  const stoppedByAmbiguity = (): boolean => {
    /* The request is no longer ours to end: deleted by hand, retired by a newer message, or taken
       elsewhere while this pass slept. Stop without writing a dead letter for it. */
    if (!fs.existsSync(heldPath)) return true;
    const clash = ambiguousNames(req.name);
    if (!clash) return false;
    markUndelivered(heldPath, req, firstTypedAt ? ambiguousAfterTypedReason(req.name, clash) : ambiguousReason(req.name, clash));
    return true;
  };
  /* #288: a `/remote-control` send is settled by the target's registry entry (core/remoteControl). Before it is typed, a
     target that has Remote Control again needs nothing, and typing it would open the panel: the request is done, untyped,
     with no dead letter. After it is typed, Remote Control attached is the proof of delivery, because Claude Code 2.1.347
     and later writes no transcript record for the command. Checked on every pass, so a held request ends as soon as the
     registry answers. */
  const rcPrompt = req.prompt ?? '';
  const isRc = isRemoteControlSend(rcPrompt);
  const settledByRegistry = (t: { remoteControl?: true } | undefined): boolean => {
    const settle = remoteControlSettle(rcPrompt, !!firstTypedAt, t ? t.remoteControl === true : undefined);
    if (settle === 'none') return false;
    if (!fs.existsSync(heldPath)) return true;   // no longer ours to end
    try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
    log(settle === 'delivered'
      ? `delivered → '${req.name}' (verified in the registry: Remote Control is attached)`
      : `send → '${req.name}' done without typing: Remote Control is already attached (registry), and typing ${rcPrompt.trim().split(/\s/)[0]} would open its panel`);
    return true;
  };
  for (;;) {
    const target = targetByName(req.name);
    if (!target && stoppedByAmbiguity()) return;
    if (isRc && settledByRegistry(target)) return;
    /* A live but busy target is waited on until its next idle (QUEUE_CEILING_MS), not
       30 min. Text is never typed into a running turn; a target busy only on background agents is
       told apart from one by its transcript, just below. */
    const decision = decideSend(target, Date.now() - queuedAt, TIMINGS.QUEUE_CEILING_MS);
    if (decision.do === 'undeliverable') { markUndelivered(heldPath, req, decision.reason); return; }
    /* The sender opted in and the target's turn is idle: typed even with background agents running (the #179
       subagent hold below is skipped too; its landed-in-a-subagent guard is not). */
    let typeIntoIdleTurn = decision.do === 'deliver' && whenTurnIdle;
    if (decision.do === 'hold') {
      if (!fs.existsSync(heldPath)) return;   // adopted or cleaned up elsewhere
      /* Once typed, the hold is MAX_HOLD_MS, not the 24 h queue ceiling. The budget was checked only on the branches a
         deliverable target reaches, so a target that stayed busy after a type that never landed held its request for as
         long as it stayed busy, silently: measured over an hour against a session that works nearly without pause.
         Same outcome decideAfterVerifyMiss gives a held, typed send: a late arrival first, then retire. */
      if (firstTypedAt && Date.now() - firstTypedAt >= MAX_HOLD_MS) {
        const late = target ? count(target.sessionId) : null;
        if (late === null) { finishUnverifiable(); return; }
        if (baseline !== undefined && verifyVerdict(baseline, late) !== 'pending') {
          try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
          log(`delivered → '${req.name}' (verified late)`);
          return;
        }
        markUndelivered(heldPath, req, `sent to '${req.name}' ${attempts}x; it has been busy since, and in ${Math.round((Date.now() - firstTypedAt) / 60000)} min the message never appeared in its transcript`);
        return;
      }
      if (target && isBusy(target.status)) {
        /* Claude Code says busy for a running turn AND for background agents with the turn idle, and does not say
           which. The transcript does: a turn (or no answer) holds as always; agents alone get #179's cap back. */
        const step = busyHoldStep({ turn: turnStateOf(target.sessionId), whenTurnIdle, backgroundMs, lastBackgroundAt, now: Date.now() });
        backgroundMs = step.backgroundMs;
        lastBackgroundAt = step.lastBackgroundAt;
        if (step.do === 'give-up') {
          if (firstTypedAt && landedInSubagent(target.sessionId)) return;
          const late = firstTypedAt && baseline !== undefined ? count(target.sessionId) : null;
          if (late !== null && baseline !== undefined && late > baseline) {
            try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
            log(`delivered → '${req.name}' (verified late)`);
            return;
          }
          markUndelivered(heldPath, req, backgroundGiveUpReason(req.name, backgroundMs, !!firstTypedAt));
          return;
        }
        if (step.do === 'hold') {
          if (step.why === 'background' && !heldForBackground) { heldForBackground = true; log(`holding a message for '${req.name}': it is idle at its prompt with background agents running`); }
          noteHold(step.why, holdText(step.why, req.name, step.why === 'background' ? writtenName(path.basename(heldPath)) : ''));
          await new Promise((r) => setTimeout(r, HOLD_TICK_MS));
          continue;
        }
        if (!typedPastBackground) { typedPastBackground = true; log(`send → '${req.name}': its turn is idle with background agents running; it does not wait for them, as the sender asked (deliver: ${DELIVER_WHEN_TURN_IDLE})`); }
        typeIntoIdleTurn = true;
      } else {
        noteHold('status', holdText('status', req.name, decision.reason, target?.status ?? ''));
        await new Promise((r) => setTimeout(r, HOLD_TICK_MS));
        continue;
      }
    }
    /* One at a time, oldest first; a newer message from the same sender replaces an older
       one still waiting. Only before the first type: once typed, a message is in flight. */
    if (!firstTypedAt) {
      /* Retired before its first type by the newer message that replaces it (below, on either
         surface): it must not be delivered. */
      if (!fs.existsSync(heldPath)) return;
      const me = { key: path.basename(heldPath), target: sessionKey(req.name), from: req.from, queuedAt, replaces: req.replaces, batchable: !/^\s*\//.test(req.prompt), bytes: Buffer.byteLength(req.prompt, 'utf8') };
      const turn = queueTurn(me, heldSends());
      if (turn.do === 'superseded') {
        archiveSuperseded(heldPath, turn.by);   // review nit: archived with what replaced it, never silently deleted
        log(`send → '${req.name}' SUPERSEDED by a newer message from '${req.from}' (${turn.by}) — the older one is not delivered`);
        return;
      }
      if (turn.do === 'wait') {
        if (!fs.existsSync(heldPath)) return;
        noteHold('queue', holdText('queue', req.name, turn.behind));
        await new Promise((r) => setTimeout(r, HOLD_TICK_MS));
        continue;
      }
      /* Going out: retire every older message this one replaces NOW, rather than trusting each of
         them to notice later (0.11.0 test 6.4 — the older resume checked after this send was
         delivered and removed, found nothing newer, and went out too, after its own correction). */
      const replaced = supersedes(me, heldSends());
      for (const old of replaced) {
        archiveSuperseded(path.join(path.dirname(heldPath), old.key), me.key);
        log(`retired ${old.key} — superseded by ${me.key}`);
      }
      /* #266: a replace that names nothing it may replace (missing, another sender's, another target) replaces nothing. */
      if (req.replaces && !replaced.length && !replaceRefusalLogged) { replaceRefusalLogged = true; log(`send → '${req.name}' names '${req.replaces}' to replace, but no held send to '${req.name}' from '${req.from ?? '?'}' has that name: nothing is replaced, and this one is delivered as written`); }
      /* #266, nothing lost: the newer messages from this sender still waiting go out WITH this one,
         as one prompt, oldest first, each with its own queue line. Each is first recorded in this
         request's own file (`_batch`), so a dead letter for it carries every part, then archived as
         `.batched`. A batch is spilled to a payload file like any long prompt. */
      const heldNow = heldSends();
      /* #349: one turn per run of the same `deliver`. #407: one batch per carrier; newer sends wait their turn. */
      const batchKeys = batchTaken === undefined ? batchSameDeliver(batchFor(me, heldNow), heldNow, req.deliver) : [];
      /* A carried part that replaces a held send never runs its own turn: retire what it replaces here, first. */
      for (const r of batchRetires(heldNow.filter((h) => batchKeys.includes(h.key)), heldNow)) {
        archiveSuperseded(path.join(path.dirname(heldPath), r.old.key), r.by);
        log(`retired ${r.old.key} — superseded by ${r.by}, which rides with ${me.key}`);
      }
      const batch = takeBatch(heldPath, batchKeys);
      if (batch.length) {
        const now = Date.now();
        const combined = batchText([{ text: req.prompt, waitedMs: now - queuedAt, from: req.from },
          ...batch.map((b) => ({ text: b.prompt, waitedMs: now - b.queuedAt, from: b.from }))], batchMarker());
        /* Several parts hold line breaks: always one payload file, whole, and one pointer line typed. */
        if (batchDelivery(batch.length + 1, combined) === 'payload') {
          const spilled = writePayload(req.name, combined);
          if (!spilled) { markUndelivered(heldPath, req, `a batch of ${batch.length + 1} messages is ${byteLength(combined)} bytes and the payload file could not be written`); return; }
          spills.written.push(spilled); curSpill = spilled;
          deliverText = pointerText(spilled);
        } else { deliverText = combined; curSpill = ''; }
        batchTaken = deliverText;
        log(`send → '${req.name}' carries ${batch.length} newer message(s) from '${req.from}' in one prompt: ${batch.map((b) => b.key).join(', ')}`);
      } else if (batchTaken !== undefined) {
        deliverText = batchTaken;   // #407: held after the batch was taken; the same text, every part
      } else {
        /* The inline-or-pointer decision is made once, above. A stamp that would push an inline
           message past the limit is left off (and said), so what is typed is what was measured. */
        const stamped = stampAge(rawDeliver, Date.now() - queuedAt, req.from);
        if (needsPointer(stamped) && !needsPointer(rawDeliver) && !stampDropLogged) { stampDropLogged = true; log(`send → '${req.name}': delivered without its queue-age stamp, which would take it past the inline limit`); }
        deliverText = needsPointer(stamped) && !needsPointer(rawDeliver) ? rawDeliver : stamped;
      }
      needle = safeNeedle(deliverText);
    }
    // idle → deliver, then prove it in the target's own transcript
    const sessionId = target ? target.sessionId : '';
    if (!firstTypedAt) subSince.read(sessionId);   // #179: the subagent baseline, before anything is typed (the first read fixes it)
    if (baseline === undefined) baseline = count(sessionId) ?? 0;
    if (firstTypedAt && landedInSubagent(sessionId)) return;
    /* #179: background subagents still running → busy, like a session mid-turn. Typed input can
       reach one of them instead of the session, so wait until they finish (a stale one stops
       counting after SUBAGENT_STALE_MS, so this cannot hold forever). */
    /* One pure decision (core/subagentGate preTypeStep): a late arrival is recognised BEFORE the subagent hold, or a
       session that went on to start agents of its own would hold a delivered message until it dead-lettered; an
       unreadable transcript after a type is finished, never retyped; the hold clock counts only time on subagents. */
    const step = preTypeStep({
      firstTypedAt, mainNow: firstTypedAt ? count(sessionId) : 0, baseline, now: Date.now(), maxHoldMs: MAX_HOLD_MS,
      subLive: typeIntoIdleTurn ? 0 : liveSubagents(subagentStates(sessionId), Date.now()), holdSince: subHoldSince,
    });
    subHoldSince = step.holdSince;
    const subHold = step.do;
    if (subHold === 'unverifiable') { finishUnverifiable(); return; }
    if (subHold === 'delivered') {
      try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
      log(`delivered → '${req.name}' (verified late)`);
      return;
    }
    if (subHold !== 'go') {
      if (!heldForSubagents) { heldForSubagents = true; log(`holding a message for '${req.name}': it has background subagents running`); }
      if (subHold === 'give-up') {
        markUndelivered(heldPath, req, `'${req.name}' kept background subagents running for ${Math.round((Date.now() - (firstTypedAt || subHoldSince)) / 60000)} min, so this message was not typed into it`);
        return;
      }
      if (!fs.existsSync(heldPath)) return;
      noteHold('subagents', holdText('subagents', req.name));
      await new Promise((r) => setTimeout(r, HOLD_TICK_MS));
      continue;
    }
    const before = baseline;
    /* THE CAP HAS TO SIT HERE, before the send — not only in the after-a-miss decision.
       A 'wait' verdict does `continue`, which re-enters this branch, so a cap enforced only
       downstream changed a log line and nothing else: the loop would still re-type the message
       every cycle for the full hold. Caught by tracing the control flow rather than trusting
       the counter, which is the same lesson as everything else in this ticket. */
    if (attempts >= maxAttemptsFor(deliverText)) {
      const late = count(sessionId);
      if (late === null) { finishUnverifiable(); return; }
      if (verifyVerdict(before, late) !== 'pending') {
        try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
        log(`delivered → '${req.name}' (verified late)`);
        return;
      }
      if (Date.now() - firstTypedAt >= MAX_HOLD_MS) {
        markUndelivered(heldPath, req, `sent to '${req.name}' ${attempts}x over ${Math.round((Date.now() - firstTypedAt) / 60000)} min without it ever appearing in that session's transcript`);
        return;
      }
      await new Promise((r) => setTimeout(r, HOLD_TICK_MS));
      if (!fs.existsSync(heldPath)) return;
      continue;   // watch, never type again
    }
    /* 26 Oct: a re-type after a busy-wait must first look for the earlier copy (landedBeforeRetype). */
    const sofar = count(sessionId);
    if (sofar === null && firstTypedAt) { finishUnverifiable(); return; }
    if (landedBeforeRetype(!!firstTypedAt, before, sofar ?? before)) {
      try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
      log(`delivered → '${req.name}' (verified late, before a re-type)`);
      return;
    }
    /* #81: the operator is writing in that pane — hold like a busy target, never type into the draft.
       Before the first type this waits under the queue ceiling; after it, under MAX_HOLD_MS (below). */
    const stash = hasPromptStash(target?.version);   // the target's own Claude Code decides the draft limit
    if (operatorComposing(composing.get(sessionKey(req.name)), Date.now(), composeStaleMs(stash))) {
      if (!heldForDraft) { heldForDraft = true; log(`holding a message for '${req.name}': its operator is writing in that session`); }
      if (firstTypedAt && Date.now() - firstTypedAt >= MAX_HOLD_MS) {
        markUndelivered(heldPath, req, `the operator kept a draft open in '${req.name}' for ${Math.round(MAX_HOLD_MS / 60000)} min`);
        return;
      }
      if (!fs.existsSync(heldPath)) return;
      noteHold('draft', holdText('draft', req.name));
      await new Promise((r) => setTimeout(r, HOLD_TICK_MS));
      continue;
    }
    /* The page types it (renderer sendByName). A page that is gone or still loading types nothing and answers nothing, and
       the old path read that silence as "no information", spent all three attempts on it, and then held the request. So wait
       for the page here, before an attempt is spent; nothing has been typed, so a sibling can still be handed it. */
    if (!viewHealth.isReady()) {
      if (!(await waitForView(heldPath, req, 'send'))) return;
      continue;   // the target may have changed while the page was away: decide again from the top
    }
    /* The text exactly as it will be typed: stamped, merged with others, or a line naming its file. */
    const refusedNow = typedTextRefusal(deliverText, deliverText, busPlugins);
    if (refusedNow) { markUndelivered(heldPath, req, `send to '${req.name}' refused: ${refusedNow}`); return; }
    attempts++;
    const firstTry = !firstTypedAt;
    if (!firstTypedAt) firstTypedAt = Date.now();
    const emittedAt = Date.now();
    /* The request must still exist at the moment of typing. A hold deleted by hand (or
       retired by a newer message) between attempts was typed anyway — the "re-send from memory". */
    if (!fs.existsSync(heldPath)) return;
    noteHold(null);   // no longer waiting: being typed, then verified
    if (curSpill) spills.pointed.add(curSpill);   // #365: this file's pointer may now be typed: it stays
    recordTyped(deliverText, req.name, 'send', req.from);   // before typing, so the label can never lose the race
    emit(win(), 'sendByName', { name: req.name, text: deliverText, stash, staleMs: composeStaleMs(stash) });
    /* If the surface says it could not deliver, stop here. Waiting out the verification window
       on a message that was never typed is how one request consumed its entire sibling-release
       budget and then retired — 20 minutes after the fact, with nobody watching. */
    /* An undeliverable verdict means undeliverable HERE — never globally. Contract 2 has the
       surfaces race, so "no pane by that name in this window" is precisely the case a sibling
       may be able to serve. Retiring on it would make a message die FASTER than the bug this
       was meant to fix: observed today, a second App with no matching pane claimed a request,
       spent both sibling releases, and killed a brief the other App could have delivered.
       So: hand it back first, and only retire when the release budget is genuinely gone. */
    const sendResult = await awaitSendVerdict(req.name, emittedAt);
    if (sendResult && !sendResult.ok && sendResult.reason === DEFERRED_TYPING) {
      /* #81: the pane typed nothing because its operator is writing. Not a failure and not an
         attempt: give the attempt back, keep the request, and wait for the draft to be sent. */
      attempts--;
      if (firstTry) firstTypedAt = 0;
      const prev = composing.get(sessionKey(req.name));   // keep the pane's own draft state: this is a timed hold
      /* A reported draft keeps ITS clock. The pane reports at most every 2 s, so its last key can be
         up to 2 s newer than prev.at; restarting at now turned a 3 min hold into 6 (measured in the
         0.13.0 round). Keeping prev.at re-asks every HOLD_TICK_MS until the pane's own limit passes.
         With no reported draft (the pane deferred on a key just pressed), hold briefly from now. */
      composing.set(sessionKey(req.name), { composing: !!prev && prev.composing, at: prev && prev.composing ? prev.at : Date.now() });
      if (!fs.existsSync(heldPath)) return;
      await new Promise((r) => setTimeout(r, HOLD_TICK_MS));
      continue;
    }
    if (sendResult && !sendResult.ok) {
      if (releaseForSibling(heldPath, req, sendResult.reason)) return;   // let another surface try
      markUndelivered(heldPath, req, sendResult.reason);
      return;
    }
    const until = Date.now() + VERIFY_WINDOW_MS;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, VERIFY_TICK_MS));
      if (isRc && settledByRegistry(targetByName(req.name))) return;   // #288
      const now = count(sessionId);
      if (now === null) { finishUnverifiable(); return; }
      if (now <= before && landedInSubagent(sessionId)) return;
      const verdict = verifyVerdict(before, now);
      if (verdict === 'pending') continue;
      try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
      if (verdict === 'duplicate') {
        log(`DUPLICATE DELIVERY → '${req.name}': ${now - before} user turns from one send — INVESTIGATE`);
      } else {
        log(`delivered → '${req.name}' (verified)`);
      }
      return;
    }
    /* It never landed. The four-way decision is SHARED with the other fulfiller (see
       decideAfterVerifyMiss in core/sendQueue) rather than re-derived here: both surfaces got
       this wrong in the same way independently, which is exactly what a hand-copied policy
       produces. Retiring is now reachable only two ways — a dead target, or a genuinely spent
       hold budget. "No sibling left to try" is not one of them. */
    /* Re-read the target: its status matters as much as its existence now. A session that went
       busy while we were verifying has not had the chance to surface the turn, and treating that
       as a failed delivery is what produced four deliveries of one request. */
    const after = targetByName(req.name);
    if (!after && stoppedByAmbiguity()) return;
    const miss = decideAfterVerifyMiss({
      targetAlive: !!after,
      targetBusy: !!after && !isDeliverable(after.status),
      heldMs: Date.now() - firstTypedAt,   // the verification budget runs from the first type
      attempts,
      maxAttempts: maxAttemptsFor(deliverText),
    });
    log(`send → '${req.name}' not verified — ${miss.do}: ${miss.reason}`);
    /* No `release` branch: decideAfterVerifyMiss can no longer return one, because reaching it
       means the text WAS typed and handing it to a sibling means typing it twice. Release lives
       only on the !sendResult.ok path above, where nothing was typed. */
    if (miss.do === 'retry') continue;
    if (miss.do === 'wait') {
      /* Out of sends, not out of hope: watch for a late arrival and never type again. A turn
         that lands after the window closed must not be sent twice. */
      const late = count(sessionId);
      if (late === null) { finishUnverifiable(); return; }
      if (verifyVerdict(before, late) !== 'pending') {
        try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
        log(`delivered → '${req.name}' (verified late)`);
        return;
      }
      await new Promise((r) => setTimeout(r, HOLD_TICK_MS));
      if (!fs.existsSync(heldPath)) return;
      continue;
    }
    markUndelivered(heldPath, req, `sent to '${req.name}' — ${miss.reason}`);
    return;
  }
}

/**
 * Start a fresh session for this request.
 *
 * Extracted from runImmediate so `resume` can reach it for its opt-in `"fallback":"spawn"`.
 * Deliberately a separate CALL rather than a shared flag: the two outcomes are a fresh something
 * and the same someone, and the whole point of the `resume` verb is that those must not be one code path
 * with a boolean deciding which you get.
 */
function runSpawn(win: () => BrowserWindow | undefined, heldPath: string, req: BusRequest): void {
    const where = launchCwd(heldPath, req);
    if (!where) return;
    const addDirs = launchAddDirs(heldPath, req);
    if (!addDirs) return;
    let taskFile: string | undefined;
    let taskVia: TaskTransport | undefined;
    /* The worker's model is decided first: the consult instruction depends on it, and appending it
       can turn a short inline task into a multi-line one that must spill to a file.
       An explicit `model` wins over `tier`, matching the `spawn` wrapper
       (`[ -n "$model" ] && spawn_model="$model"`) — so a caller pinning an id is never
       second-guessed. */
    /* Set when the rung names the launcher's default (`judgment`): the operator's $CLAUDE_MODEL,
       read by the pane's own shell, wins over the id, exactly as in the wrapper (#230). */
    let envModelWins: PaneShell | undefined;
    let model = req.model;
    /* A written tier is always put to the script, even beside a model that will win over it: the
       wrapper refuses an unknown --tier before it looks at --model, and a rung nobody checked is a
       rung dropped in silence. */
    if (req.tier) {
      const r = resolveTier(req.tier);
      if ('error' in r) { markUndelivered(heldPath, req, r.error); return; }
      if (model) { /* the caller's pin stands */ }
      else if (r.launcherDefault) {
        model = r.model;
        envModelWins = paneShellKind(process.platform, process.env.SHELL);
        if (envModelWins === 'other') log(`spawn '${req.name}': this shell is not one whose syntax the App writes, so $CLAUDE_MODEL is not read; started on ${model}`);
      } else {
        model = r.model;                  // undefined only on a framework without --launch-model
        if (r.note) log(`spawn '${req.name}': ${r.note}`);
      }
    }
    /* A task is a message too (core/busText). */
    const refusal = firstPromptRefusal(req.task, busPlugins);
    if (refusal) { markUndelivered(heldPath, req, `${req.action} '${req.name}' refused, no session was started: ${refusal}`); return; }
    /* On Windows the pane's shell is PowerShell. EVERY task goes through a temp file there: the
       command becomes `claude --name X 'Read <file>…'` and the worker reads the task verbatim, with
       nothing of the operator's text on the typed line. The line itself is quoted in the pane's
       dialect (shell below): the file's path holds the Windows user name, which can carry a quote
       (aios-app#253). On POSIX, only long/multiline tasks spill, as before. */
    if (needsTaskFile(req.task) || (process.platform === 'win32' && req.task)) {
      /* A PRIVATE file (privateRun: ~/.aios/run, never the shared /tmp), and a failed write is a
         dead letter. Falling back to typing the task inline brought back the Windows apostrophe
         mangling and flooded the terminal with a long POSIX task — Glass already refused here;
         the App now does the same. */
      try { taskFile = writeHandoffFile(`aios-spawn-task-${req.name}.md`, req.task as string); }
      catch (e) {
        markUndelivered(heldPath, req, `could not write the task file safely (${(e as Error).message}) — not spawned; the task is never typed inline instead`);
        return;
      }
      /* In a POSIX shell the pane's shell reads the file into the prompt, so the session is granted
         no folder and Claude Code has no folder-trust question to stop it on (core TaskTransport). */
      taskVia = taskTransport(req.task as string, paneShellKind(process.platform, process.env.SHELL));
    }
    // No task → a bootstrap prompt, so the worker runs its Session Start Ritual on turn
    // one instead of sitting idle (mirrors the `spawn` wrapper).
    const c4 = contract4Args(req);
    if ('error' in c4) { markUndelivered(heldPath, req, c4.error); return; }
    const cmd = buildSpawnCmd(aios.shellSettings().claudeCmd, req.name, {
      task: req.task || 'Start session', model, envModelWins, taskFile, taskVia, addDirs, extraArgs: c4.args, shell: typedShellFor(process.platform),
    });
    // the first prompt the worker receives is bus-typed too — record exactly that text.
    recordTyped(firstPromptText(req.task || 'Start session', taskFile, taskVia) as string, req.name, 'spawn');
    // background like every other bus path (#47): a fresh spawn was the one that still switched the
    // operator's screen, whatever busFocus said (operator-tested on 0.10.1).
    emit(win(), 'terminal', { name: req.name, cmd, background: true, ...where, group: req.group, color: req.groupColor, bus: true });
    if (req.groupNote) log(`spawn '${req.name}': ${req.groupNote}`);
    log(`spawn '${req.name}'${req.group ? ` in group '${req.group}'` : ''}${req.task ? ' with task' : ''}${where.cwd ? ` in ${where.cwd}` : ''}${addDirs.length ? ` (+${addDirs.length} add-dir)` : ''}${req.tier && !req.model ? ` [tier ${req.tier} → ${model ? (envModelWins && envModelWins !== 'other' ? `$CLAUDE_MODEL, else ${model}` : model) : 'default'}]` : model ? ` [model ${model}]` : ''}${taskFile ? (taskVia === 'shell' ? ' (task via file, read by the shell)' : ' (task via file)') : ''}`);
}

/**
 * The closed-session half of `resume`, async because the name lookup reads transcripts: the bus
 * hands it off and keeps claiming other requests. The request file stays held until this lands,
 * exactly as a deferred `send` does, so nothing is lost if the lookup takes a while on a cold index.
 */
/** `resume`: reveal-and-deliver when the session is really running, else reopen it (#78). */
async function resumeOrReveal(win: () => BrowserWindow | undefined, heldPath: string, req: BusRequest): Promise<void> {
  /* ALREADY AWAKE → reveal and deliver, never reopen. The caller asked for a specific
     someone; that someone is already running, so resuming would create a SECOND process for
     one identity — the duplication this verb exists to avoid, arrived at from the other
     side. The prompt still has to land, so this routes through the same send path a
     `{"action":"send"}` would take. */
  let live = targetByName(req.name);
  /* #78: a registry entry whose pid now belongs to another process is NOT running — awaited
     here, because this is the decision that used to swallow a resume whole. */
  if (live && !(await aios.registryPidIsSession(live.pid))) {
    log(`resume '${req.name}' — registry pid ${live.pid} now belongs to another process; reopening`);
    live = undefined;
  }
  if (live) {
    /* Background, like every other bus reveal. A worker that finishes reports to its
       coordinator with exactly this request, so without the flag every finished worker pulled
       the operator's screen onto the coordinator's tab, mid-sentence. */
    emit(win(), 'focusByName', { name: req.name, background: true });
    log(`resume '${req.name}' — already running, revealing and delivering${req.effort || req.advisor || req.addDirs !== undefined ? ' (effort/advisor/addDirs NOT applied: a running session cannot change them)' : ''}${req.group ? ` (group '${req.group}' NOT applied: a running session keeps its tab where it is)` : ''}`);
    if (req.prompt) void runSend(win, heldPath, { ...req, action: 'send' }, Date.now());
    else try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
    return;
  }
  await runResume(win, heldPath, req);
}

async function runResume(win: () => BrowserWindow | undefined, heldPath: string, req: BusRequest): Promise<void> {
  try {
    const sid = await resumeIdFor(req.name, process.env.CLAUDE_CODE_SESSION_ID);
    if (!sid) {
      /* NO TRANSCRIPT. Falling back to a spawn unasked would hand back a fresh something when
         the caller asked for the same someone — so the default is to refuse and SAY the name
         that could not be found, which is what makes the dead letter actionable. */
      if (req.fallback !== 'spawn') {
        markUndelivered(heldPath, req,
          `resume '${req.name}': no transcript found for that name — nothing to resume `
          + `(it may never have run under that name, or it was renamed since). `
          + `Pass "fallback":"spawn" to start a fresh one instead.`);
        return;
      }
      log(`resume '${req.name}' — no transcript; falling back to spawn as asked`);
    } else {
      const now = currentNameIfStale(sid, req.name);
      if (now) {
        markUndelivered(heldPath, req, `resume '${req.name}': that session is now called '${now}', so resume it as '${now}'. `
          + 'It was not reopened under the old name: its terminal and its tab would carry different names, and bus messages to either would be lost.');
        return;
      }
      const held = aios.listRunningAgents().find((a) => a.sessionId === sid);   // #299: found by its transcript, though not by that name
      if (held) {
        markUndelivered(heldPath, req, `resume '${req.name}': that session is already running as '${held.name}' (pid ${held.pid}), so it was not started a second time. Send to '${held.name}' instead.`);
        return;
      }
      const refusal = firstPromptRefusal(req.prompt, busPlugins);   // a resume's prompt is a message too (core/busText)
      if (refusal) { markUndelivered(heldPath, req, `resume '${req.name}' refused, the session was not reopened: ${refusal}`); return; }
      const where = launchCwd(heldPath, req);
      if (!where) return;
      const addDirs = launchAddDirs(heldPath, req);
      if (!addDirs) return;
      let taskFile: string | undefined;
      let taskVia: TaskTransport | undefined;
      /* Same Windows rule as spawn: every prompt goes through a file there, and the line is
         quoted in the pane's dialect. And the same transport: in a POSIX shell the shell reads
         the file, so the resumed session is granted no new folder and asks nothing (core TaskTransport). */
      if (needsTaskFile(req.prompt) || (process.platform === 'win32' && req.prompt)) {
        try { taskFile = writeHandoffFile(`aios-resume-task-${req.name}.md`, req.prompt as string); }
        catch (e) {
          markUndelivered(heldPath, req, `could not write the prompt file safely (${(e as Error).message}) — not resumed; the prompt is never typed inline instead`);
          return;
        }
        taskVia = taskTransport(req.prompt as string, paneShellKind(process.platform, process.env.SHELL));
      }
      const c4 = contract4Args(req);
      if ('error' in c4) { markUndelivered(heldPath, req, c4.error); return; }
      const cmd = buildResumeCmd(aios.shellSettings().claudeCmd, sid, { prompt: req.prompt, taskFile, taskVia, addDirs, extraArgs: c4.args, shell: typedShellFor(process.platform), name: req.name });
      const typed = firstPromptText(req.prompt, taskFile, taskVia);
      if (typed) recordTyped(typed, req.name, 'resume', req.from);
      // background: the new session opens as a tab with an activity mark; the operator's
      // current tab and keyboard focus stay where they are (setting `busFocus`).
      emit(win(), 'terminal', { name: req.name, cmd, background: true, ...where, group: req.group, color: req.groupColor, bus: true });
      if (req.groupNote) log(`resume '${req.name}': ${req.groupNote}`);
      log(`resume '${req.name}'${req.group ? ` in group '${req.group}'` : ''} → session ${sid.slice(0, 8)}${req.prompt ? ' with prompt' : ''}${where.cwd ? ` in ${where.cwd}` : ''}${addDirs.length ? ` (+${addDirs.length} add-dir)` : ''}${taskFile ? (taskVia === 'shell' ? ' (via file, read by the shell)' : ' (via file)') : ''}`);
      try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
      return;
    }
    /* fallbackSpawnRequest moves the resume's `prompt` into the spawn's `task` — without it the
       fresh session opened with the generic bootstrap and the caller's message was lost. */
    runSpawn(win, heldPath, fallbackSpawnRequest(req));
    try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
  } catch (e) {
    markUndelivered(heldPath, req, `resume '${req.name}' failed: ${String((e as Error)?.message ?? e)}`);
  }
}

/**
 * The directory a launched session opens in: `{}` (the framework root, as before) when the request
 * names none, `{ cwd }` when it names a valid one, or null after dead-lettering one it cannot honour
 * — never a silent fallback, since a session started in the wrong directory looks just like one
 * started in the right one.
 */
function launchCwd(heldPath: string, req: BusRequest): { cwd?: string } | null {
  if (req.cwd === undefined) return {};
  const r = resolveBusCwd(req.cwd);
  if ('error' in r) { markUndelivered(heldPath, req, r.error); return null; }
  grantBusCwd(r.cwd);
  return { cwd: r.cwd };
}

/**
 * The extra directories a launched session is granted with `--add-dir`: `[]` when the request names
 * none, the resolved list when every entry is valid, or null after dead-lettering the first one it
 * cannot honour — never a launch with the rest, for the same reason as `cwd`.
 */
function launchAddDirs(heldPath: string, req: BusRequest): string[] | null {
  if (req.addDirs === undefined) return [];
  const r = resolveBusAddDirs(req.addDirs);
  if ('error' in r) { markUndelivered(heldPath, req, r.error); return null; }
  return r.dirs;
}

/** spawn / kill act immediately once claimed — nothing about the target can refuse them. */
/**
 * The arguments contract 4 adds to a launch: `--effort` and the advisor (as
 * `--settings {"advisorModel":…}`). A rung names a fixed model from the contract's table.
 */
function contract4Args(req: BusRequest): { args: string[] } | { error: string } {
  /* A rung names a FIXED advisor model from the contract's own table (judgment = claude-opus-5-6),
     never hooks/resolve-tier, which answers judgment with '' ("inherit the default"). */
  return { args: settingsToFile(contract4LaunchArgs({ effort: req.effort, advisorModel: advisorModelFor(req.advisor, req.advisorRung) })) };
}

/* Contract 5: show a file in the viewer for a session that asked (@the-aios/surface-core/openRequest holds
   the checks; inbox-contract-5.md in the framework is the rule).
   THE ROOT is the framework root only: the workspace-folder list lives in a
   file any session can write, so it does not count for a session's request. It is resolved ONCE, when
   the bus starts (openRoots), never inside a hidden home folder, and it must look like a framework
   root, or `open` stays off and says so.
   What the operator gets: a SNAPSHOT, read only, never reloaded from disk.
   Main reads the content here, from the file it checked (readChecked: same file, one link, still
   inside the root), and sends the text itself; the renderer never reads that path for this pane. A
   button reopens the file as the operator's own, and from then on it is the operator's path, not the
   bus's. In front inside the App unless the operator is typing in a session (then in a background tab,
   with a notice). The App window is never raised. */
let decidedOpens: DecidedOpen[] = [];
let openRoots: PreparedRoot[] = [];
let openOff = '';
function prepareOpenRoots(): void {
  /* The root AS WRITTEN (the configured folder, ~/aios by default), not frameworkRoot()'s realpath: prepareRoots keeps
     both the written and the resolved form, so a path a session gives through ~/aios (a link to wherever the folder
     really is) and the same path through its real folder both pass. Handing it the resolved form made the two forms
     equal, and every ~/aios path was refused as "not available" (0.20.0 hand test, A6). */
  const fw = aios.frameworkRoot() ? aios.frameworkTarget() : undefined;
  openRoots = fw ? prepareRoots([fw], os.homedir()) : [];
  /* prepareRoots already drops a root without vault/ and plugins/aios/. Read once, when the bus starts. */
  openOff = !openRoots.length ? 'there is no usable framework root (missing, the home folder, inside a hidden folder, or without vault/ and plugins/aios/); it is read when the App starts, so restart it after setting the AIOS folder' : '';
  if (openOff) log(`open is OFF: ${openOff}`);
}
/* What "Open to edit" needs to check the real file again: the snapshot's identity, by a token the
   renderer holds. Bounded; an old token simply cannot be re-checked and opens nothing. */
const snapshotChecks = new Map<string, { path: string; identity: { dev: number; ino: number }; asset: boolean }>();
function rememberSnapshot(s: { path: string; identity: { dev: number; ino: number }; asset: boolean }): string {
  const token = crypto.randomBytes(8).toString('hex');
  snapshotChecks.set(token, s);
  while (snapshotChecks.size > 200) snapshotChecks.delete(snapshotChecks.keys().next().value as string);
  return token;
}
ipcMain.handle('bus:recheckSnapshot', (_e, token: unknown) => {
  const s = typeof token === 'string' ? snapshotChecks.get(token) : undefined;
  if (!s) return { reason: 'old' };
  return readChecked(s.path, s.identity, { roots: openRoots, asBytes: s.asset }).ok ? { real: s.path } : { reason: 'changed' };
});
function runOpen(win: () => BrowserWindow | undefined, heldPath: string, req: BusRequest, body: Record<string, unknown>, seen: { seenAgoMs: number; atStart: boolean }): void {
  const now = Date.now();
  /* Open off: no roots, so the decision refuses at check 8, after the flood and rate counting. */
  const d = decideOpen({ body, seenAgoMs: seen.seenAgoMs, presentAtStart: seen.atStart, nowMs: now, roots: openRoots, decided: decidedOpens });
  if (d.do === 'open' || d.counted) decidedOpens = rememberDecided(decidedOpens, { name: d.do === 'open' ? d.name : (d.name ?? req.name), at: now }, now);
  if (d.do === 'refuse') {
    if (d.why === 'flood') { noteFlood(heldPath, body); return; }
    markUndelivered(heldPath, req, d.why === 'unavailable' && openOff
      ? `open refused (unavailable): open is off on this App: ${openOff}` : `open refused (${d.why}): ${d.reason}`);
    return;
  }
  /* A PDF a session asks for is not shown: the viewer is Chromium's plugin in a frame, whose links and
     scripts this App cannot keep inert. The operator's own PDFs open as before. */
  if (/\.pdf$/i.test(d.path)) { markUndelivered(heldPath, req, 'open refused (unreadable): the App does not show a PDF a session asks for'); return; }
  /* Text and assets alike are read HERE, from the checked descriptor; the renderer shows what it is
     sent (an image or a PDF through a blob, never by its path), so a swap after the decision shows
     nothing. */
  const asset = ASSET_EXT.test(d.path);
  const r = readChecked(d.path, d.identity, { roots: openRoots, asBytes: asset });
  if (!r.ok) { markUndelivered(heldPath, req, `open refused (unavailable): ${r.reason}`); return; }
  const w = win();
  if (!w || w.isDestroyed()) { markUndelivered(heldPath, req, 'open refused (unavailable): the App has no window to show it in'); return; }
  const typing = [...composing.values()].some((rec) => operatorComposing(rec, now));
  emit(w, 'openFile', { path: d.path, line: asset ? undefined : d.line, mode: d.mode, background: typing, bus: true, by: d.name,
    content: asset ? undefined : String(r.content), bytes: asset ? new Uint8Array(r.content as Buffer) : undefined, asset,
    snap: rememberSnapshot({ path: d.path, identity: d.identity, asset }) });
  log(`open ${path.basename(d.path)} for '${d.name}', read only${typing ? ', in the background (the operator is typing)' : ''}`);
  try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
}
/* A flood (20 open requests a minute): each extra request is removed at once, WITHOUT a dead letter
   of its own, so a flood cannot bury the dead letters that matter. A minute after the flood's first
   drop ONE dead letter, under a name of its own (never a request's: a session may reuse its file name),
   says how many were dropped and carries the last one's fields, so it reaches the session that flooded.
   Written on quit too, rather than lost. */
let floodDropped = 0;
let floodLast: { dir: string; body: Record<string, unknown> } | null = null;
let floodTimer: NodeJS.Timeout | null = null;
function noteFlood(heldPath: string, body: Record<string, unknown>): void {
  floodDropped++;
  floodLast = { dir: path.dirname(heldPath), body: { action: 'open', name: body.name, path: body.path } };
  try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
  if (!floodTimer) floodTimer = setTimeout(flushFlood, 60_000);
}
function flushFlood(): void {
  if (floodTimer) { clearTimeout(floodTimer); floodTimer = null; }
  const last = floodLast; const n = floodDropped;
  floodLast = null; floodDropped = 0;
  if (!last || !n) return;
  const reason = `open refused (flood): ${n} open request(s) dropped in the last minute; more than 20 a minute are not shown`;
  const dest = path.join(last.dir, `open-flood-${Date.now()}-${process.pid}.json.undelivered`);
  try {
    fs.writeFileSync(dest, JSON.stringify({ ...last.body, _undelivered: { reason, at: Date.now(), surface: MY_SURFACE } }, null, 2) + '\n');
    log(`UNDELIVERED ${path.basename(dest)} — ${reason}`);
  } catch (e) { log(`flood notice NOT written (${e instanceof Error ? e.message : String(e)}) — ${reason}`); }
}
app.on('before-quit', flushFlood);
/* A local image in a note a session opened is shown only when it passes the same checks as the note
   itself (inside the roots once resolved, not a secret by name, one link). Remote images keep waiting
   for the operator's click, as in every note. */
ipcMain.handle('bus:imageBytes', (_e, p: unknown) => {
  /* A local image in a note a session opened: shown only if a request for it would pass the same
     checks, and then as the BYTES of the checked file (the renderer makes a blob of them), never by
     its path. `..` is applied as text first, as a browser would. */
  if (openOff || typeof p !== 'string') return null;
  /* Bounded: a note can name the same image thousands of times. The renderer asks once per path and
     at most IMAGE_PER_NOTE times a note; here, at most IMAGE_RATE checked reads a minute, each at most
     IMAGE_LIMIT bytes. */
  const now = Date.now();
  imageReads = imageReads.filter((r) => r.at > now - 60_000);
  if (imageReads.length >= IMAGE_RATE || imageReads.reduce((n, r) => n + r.bytes, 0) >= IMAGE_BYTES_PER_MINUTE) return null;
  const norm = path.posix.normalize(p.replace(/\\/g, '/'));
  const d = decideOpen({ body: { name: 'viewer', path: norm }, seenAgoMs: 0, nowMs: now, roots: openRoots, decided: [] });
  if (d.do !== 'open' || !/\.(png|jpe?g|gif|webp|svg)$/i.test(d.path)) return null;
  const r = readChecked(d.path, d.identity, { roots: openRoots, asBytes: true, limit: IMAGE_LIMIT });
  imageReads.push({ at: now, bytes: r.ok ? (r.content as Buffer).length : 0 });
  return r.ok ? { bytes: new Uint8Array(r.content as Buffer), type: mimeOf(d.path) } : null;
});
const IMAGE_RATE = 300;
const IMAGE_LIMIT = 8 * 1024 * 1024;
const IMAGE_BYTES_PER_MINUTE = 64 * 1024 * 1024;
let imageReads: { at: number; bytes: number }[] = [];
function mimeOf(p: string): string {
  const e = path.extname(p).toLowerCase();
  return e === '.svg' ? 'image/svg+xml' : e === '.jpg' || e === '.jpeg' ? 'image/jpeg' : 'image/' + e.slice(1);
}

/* `seen` defaults to TOO OLD: only consume() knows when a request was first seen, and an `open` reaching
   here any other way (an adopted or recovered hold) is late by definition. */
function runImmediate(win: () => BrowserWindow | undefined, heldPath: string, req: BusRequest, body: Record<string, unknown>, seen = { seenAgoMs: Infinity, atStart: true }): void {
  try {
    if (req.fieldError) {
      /* Contract 4: a field we cannot honour is dead-lettered NAMING it, never silently dropped —
         a worker launched without the effort it was asked for is the quiet failure. */
      markUndelivered(heldPath, req, req.fieldError.reason);
      return;
    }
    if (req.action === 'unknown') {
      /* Refuse a verb we do not implement rather than defaulting it to spawn — see BusAction. */
      markUndelivered(heldPath, req,
        `unknown action '${req.rawAction ?? ''}' — this surface implements spawn, kill, send, `
        + `resume and open. Omit "action" entirely for a plain spawn.`);
      return;
    }
    /* Contract 5. `name` is who ASKS, not a target, so the ambiguity rule below does not apply. */
    if (req.action === 'open') { runOpen(win, heldPath, req, body, seen); return; }
    /* An ambiguous name is refused for every verb, naming the sessions that collided. A kill used
       to find "no target", close any pane of that name and retire as done; a spawn found "not
       running" and started one more session under a name two already shared. */
    const clash = ambiguousNames(req.name);
    if (clash) { markUndelivered(heldPath, req, ambiguousReason(req.name, clash)); return; }
    if (req.action === 'kill') {
      // The registry pid reaches resumed and external sessions too. What is closed is that pid's
      // process group when the group is the session's own (closeSession); closeByName then asks the
      // window to close the session's tabs, and settleKill settles the request on its answer.
      /* app#65: a session renamed after it started is still reachable by the name it had — the
         kill used to log "no live pid" and leave it running. Current names always win. */
      let t = targetByName(req.name);
      const renamed = t ? undefined : resolveFormerName(req.name, aios.listRunningAgents());
      if (!t && renamed) {
        /* The session that used to carry this name now shares its new one with another live
           session: there is no telling which of the two is meant, and "no target" below would
           close a pane and retire the kill as done with both still running. */
        const renamedClash = ambiguousNames(renamed);
        if (renamedClash) { markUndelivered(heldPath, req, `'${req.name}' was renamed to '${renamed}', and ${ambiguousReason(renamed, renamedClash)}`); return; }
        t = targetByName(renamed);
      }
      /* A conditional kill (core/killGuard): the writer said what it saw, and a session that no
         longer matches is left running. Checked here, immediately before the SIGTERM, which
         narrows the window between the writer's check and the kill (it does not remove it).
         The guard comes from `body`, the request as claimed; the held file is re-read only to
         confirm it did not change, so a rewrite without `expect` cannot turn into a plain kill.
         decideKill refuses on ANY failure, re-reading the request included. */
      const verdict = decideKill(body, () => fs.readFileSync(heldPath, 'utf8'), t, () => (t ? readTranscript(t.sessionId) : ''));
      if (!verdict.kill) {
        /* #70, on top: a kill refused because the session moved on is the guard working — archived
           with its reason, not dead-lettered as work still owed. Malformed or rewritten → dead letter. */
        if (verdict.byExpect) { log(`kill '${req.name}' — ${verdict.reason} (archived)`); archiveRefusedKill(heldPath, verdict.reason); }
        else markUndelivered(heldPath, req, verdict.reason);
        return;
      }
      if (t) closeSession(t.name, t.pid);
      const ask = `close-${process.pid}-${++closeAsks}`;
      const w = win();
      const windowOpen = !!w && !w.isDestroyed() && !w.webContents.isDestroyed();
      /* The session id rides along (#261): a session the App adopted in a plain terminal tab carries a tab
         name that is not the session's, so the name alone found nothing and its tab stayed. */
      emit(w, 'closeByName', { name: t ? t.name : req.name, id: t ? t.sessionId : undefined, ask });
      /* The request is settled when the window says what it did with the tabs: settleKill owns the
         held file from here. */
      void settleKill(heldPath, req, t ? { name: t.name, pid: t.pid, renamed: !!renamed } : undefined, windowOpen ? ask : undefined);
      return;
    } else if (req.action === 'resume') {
      void resumeOrReveal(win, heldPath, req);
      return;              // resumeOrReveal owns the held file from here
    } else if (targetByName(req.name)) {
      /* Never duplicate — but never steal the screen either. An agent's request is not the operator
         asking to look somewhere: the pane is marked, and the operator chooses when to switch. */
      emit(win(), 'focusByName', { name: req.name, background: true });
      log(`'${req.name}' already running — revealed`);
    } else {
      runSpawn(win, heldPath, req);
    }
    /* One cleanup for every branch that did NOT already return: spawn, and a reveal. The branches
       that return (kill, which hands its held file to settleKill; resume, to runResume) clean up their own. */
    try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
  } catch (e) {
    markUndelivered(heldPath, req, `${req.action} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Finish a kill once the window has said what it did with the tabs.
 *
 * A kill is asked to do two things: end the session, and close its tab. The second used to be sent
 * to the window and assumed: the log said "closed any pane of that name" whatever happened. For a
 * session that had already ended it did nothing, because the tab a finished session leaves is
 * renamed "<name> (ended)" and was looked up by the session's name. The window now closes those
 * too, reports the count, and this says what happened:
 *   · the session was live: it was signalled; the tabs closed are logged.
 *   · no live session, and a tab it left was closed: done.
 *   · no live session, and its tab was LEFT because a command is running in that shell: a dead
 *     letter, with that reason. Closing an idle shell is what was asked; taking a running command
 *     with it is not.
 *   · no live session and no tab of that name: nothing to do, and the log says so.
 */
async function settleKill(
  heldPath: string, req: BusRequest,
  killed: { name: string; pid: number; renamed: boolean } | undefined,
  /** Undefined when no window is open: there is no tab to close and nobody to wait for. */
  ask: string | undefined,
): Promise<void> {
  /* The same sentences as Glass, so the bus log reads the same whichever surface took the request. */
  const leftLine = (busy: BusyTab[]): string => {
    const known = busy.filter((b) => b.shell && b.child);
    const unknown = busy.length - known.length;
    const parts: string[] = [];
    if (known.length) parts.push(`left ${known.length} open because something is running in it (${known.map((b) => `shell ${b.shell} is running pid ${b.child}`).join('; ')})`);
    if (unknown) parts.push(`left ${unknown} open because what is running in it could not be read`);
    return parts.join('; ');
  };
  try {
    const v = ask === undefined ? undefined : await awaitCloseVerdict(ask);
    const who = `kill '${req.name}'`;
    if (v?.refused) {
      const why = `more than one terminal is named '${req.name}': none was closed`;
      log(`${who}: ${killed ? `pid ${killed.pid} signalled; ` : 'no live session; '}${why}`);
      if (!killed) { markUndelivered(heldPath, req, `no live session is named '${req.name}', and ${why}. Close the right one by hand`); return; }
    } else if (killed) {
      const tabs = v === undefined ? 'no window answered about its terminal'
        : `closed ${v.closed} terminal(s)${v.busy.length ? `; ${leftLine(v.busy)}` : ''}`;
      log(`${who}${killed.renamed ? ` → renamed '${killed.name}'` : ''} (pid ${killed.pid}); ${tabs}`);
    } else if (v && v.closed > 0) {
      log(`${who}: no live session; closed the terminal it left${v.closed > 1 ? ` (${v.closed})` : ''}${v.busy.length ? `; ${leftLine(v.busy)}` : ''}`);
    } else if (v && v.busy.length > 0) {
      log(`${who}: no live session; ${leftLine(v.busy)}`);
      markUndelivered(heldPath, req, `no live session is named '${req.name}', and the terminal it left was not closed: ${leftLine(v.busy)}. Close it by hand when it is free`);
      return;
    } else {
      log(v === undefined
        ? `${who}: no live session, and no window answered about the terminal it may have left: nothing closed`
        : `${who}: no live session and no terminal left by one: nothing to close`);
    }
    try { fs.unlinkSync(heldPath); } catch { /* already gone */ }
  } catch (e) {
    markUndelivered(heldPath, req, `kill failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Claim a `*.json` request: decide whether it is ours at all, then take it by ATOMIC
 * RENAME out of the watch glob, stamping who holds it. Returns undefined when we
 * deliberately left it alone.
 */
function claim(fsPath: string): { heldPath: string; req: BusRequest; at: number; body: Record<string, unknown> } | undefined {
  /* The order of the writes is the shared one (@the-aios/surface-core/claim): read, decide, take the file
     under a private name, stamp it there, and only then publish it as the hold. This function used
     to stamp by rewriting the request and rename after; when Glass had already renamed it away,
     that rewrite re-created the file and the rename replaced Glass's hold, so both surfaces
     fulfilled one request. */
  const r = claimRequest(fsPath, { surface: MY_SURFACE, pid: process.pid, nowMs: Date.now(), retireTtlMs: RETIRE_TTL_MS, parseGraceMs: PARSE_GRACE_MS,
    unclaimedReason: (req, ageMs) => unclaimedReason(String(req.surface), ageMs, addresseeRunning(String(req.surface), pidAlive)),
  });
  if (r.kind === 'gone' || r.kind === 'skip') return undefined;   // lost the race, vanished, addressed elsewhere, or already tried here
  if (r.kind === 'wait') {
    // Probably still being written (fs.watch fires on create). Leave it and look once more.
    setTimeout(() => recheck(fsPath), r.afterMs);
    return undefined;
  }
  if (r.kind === 'malformed') { markUndelivered(fsPath, null, r.reason); return undefined; }
  if (r.kind === 'retire') {
    /* Two ways to reach this: addressed to an absent surface, or handed back by me and left
       untaken. The reason names which. */
    markUndelivered(fsPath, parseRequest(JSON.stringify(r.body)), r.reason);
    return undefined;
  }
  const req = parseRequest(r.raw);
  if (!req) { markUndelivered(r.heldPath, null, 'unparseable request (bad JSON, or no usable name)'); return undefined; }
  return { heldPath: r.heldPath, req, at: r.at, body: r.body };
}

/** Set by initCommandBus so the parse-grace re-check can reach the same pipeline. */
let recheck: (fsPath: string) => void = () => { /* until the bus starts */ };

/* A request addressing a LIVE session uses its real registry name from here on, so every later step
   (the pane lookup, the verdict, the log) agrees. A spawn creates the name, so it is left alone. */
function withRealName(req: BusRequest): BusRequest {
  if (req.action !== 'send' && req.action !== 'kill' && req.action !== 'resume') return req;
  const real = resolveSessionName(req.name, aios.listRunningAgents().map((a) => a.name));
  return real && real !== req.name ? { ...req, name: real } : req;
}

/* When THIS App first saw each request file, by its own clock: contract 5 drops an `open` seen more
   than a minute ago, and one already waiting at startup. Never the file's timestamps, which whoever
   writes the request sets. Forgotten once the request is claimed or gone. */
/* Keyed by path AND inode: the same name written again later is a new request, not an old one. */
const firstSeen = new Map<string, { ino: number; at: number }>();
const presentAtStart = new Set<string>();
let draining = false;
const recoveredClaims = new Set<string>();
function consume(win: () => BrowserWindow | undefined, fsPath: string): void {
  const recovered = recoveredClaims.delete(fsPath);
  let ino = -1;
  try { ino = fs.statSync(fsPath).ino; } catch { /* gone: the claim will say so */ }
  const prior = firstSeen.get(fsPath);
  if (!prior || prior.ino !== ino) { firstSeen.set(fsPath, { ino, at: Date.now() }); presentAtStart.delete(fsPath); }
  if (draining || recovered) presentAtStart.add(fsPath);
  const seen = { seenAgoMs: Date.now() - (firstSeen.get(fsPath) as { at: number }).at, atStart: presentAtStart.has(fsPath) };
  const held0 = claim(fsPath);
  if (held0 || !fs.existsSync(fsPath)) { firstSeen.delete(fsPath); presentAtStart.delete(fsPath); }
  if (!held0) return;
  const held = { ...held0, req: withRealName(held0.req) };
  if (held.req.action === 'send') { void runSend(win, held.heldPath, held.req, held.at); return; }
  const go = (): void => runImmediate(win, held.heldPath, held.req, held.body, seen);
  /* A spawn or a resume opens its tab through the page (renderer `terminal`), and then the held file is removed and the
     request logged as done. With the page gone or still loading, that tab never opened and nothing said so. Wait for
     the page first; runImmediate decides everything else exactly as before once it is back. */
  if (needsView(held.req) && !viewHealth.isReady()) void waitForView(held.heldPath, held.req, held.req.action).then((ok) => { if (ok) go(); });
  else go();
}

/** The verbs whose work needs the page: a spawn and a resume open a tab there. A kill signals the session from here and
 *  closes its tab only if there is a page to answer, so it never waits; a request with a field error is dead-lettered
 *  by runImmediate at once, page or not. */
function needsView(req: BusRequest): boolean {
  return (req.action === 'spawn' || req.action === 'resume') && !req.fieldError;
}

/** Recover `.holding` files left by a crash — but never steal a live sibling's hold. */
function adoptHolds(win: () => BrowserWindow | undefined, dir: string): void {
  /* First, the requests a process that died mid-claim had taken and not yet published as holds:
     they go back under their own names and are claimed like any other (@the-aios/surface-core/claim). */
  for (const back of recoverClaims(dir, { pid: process.pid, isAlive: (pid) => alive(pid), join: path.join })) {
    log(`restored ${path.basename(back)} — the process that was claiming it is gone`);
    recoveredClaims.add(back);   // an `open` recovered from a dead claimer is late by definition
    consume(win, back);
  }
  let files: string[] = [];
  try { files = fs.readdirSync(dir); } catch { return; }
  for (const f of files) {
    if (!isHoldPath(f)) continue;
    const p = path.join(dir, f);
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { continue; }
    const stamp = parseClaim(body._claim);
    /* A hold stamped with MY OWN pid is mine and IN FLIGHT — never adopt it.
     *
     * This ran `stamp.pid !== process.pid`, which forced holderAlive=false for our own stamp and
     * therefore adopted it. The reasoning was that adoptHolds runs once at startup, so a
     * self-stamped hold could only be a predecessor whose pid we recycled. That reasoning was
     * wrong, and measured wrong on 2026-08-14: the startup DRAIN runs immediately before this and
     * claims every pending request, so this loop then finds a `.holding` stamped with our own pid
     * microseconds old and starts a SECOND runSend on it. Two delivery loops, one process, one
     * request — observed as duplicated `attempt 2/3` lines and two output files from one send.
     *
     * The trade is deliberate: we lose the pid-recycle case, where a crashed predecessor's pid
     * happens to equal ours. That costs a 45-minute wait (HOLD_STALE_MS still rescues the orphan)
     * against a DOUBLE DELIVERY, which this protocol calls its worst outcome. Glass never had the
     * clause and was right not to. */
    if (stamp && stamp.pid === process.pid) {
      log(`leaving ${f} — already in flight in this process (pid ${stamp.pid})`);
      continue;
    }
    const holderAlive = !!stamp && alive(stamp.pid);
    /* A hold with no stamp yet is a sibling between its rename and its stamp (a Glass that still
       claims its own way renames first): left alone until it has been a hold longer than that. */
    /* How long it has BEEN a hold: a rename keeps the request's mtime, so the age is taken from
       the later of mtime and ctime. A hold we can no longer stat was just finished, released or
       dead-lettered by its owner: skip it, or the re-stamp below would re-create it. */
    let age: number;
    try { age = holdAgeMs(fs.statSync(p), Date.now()); } catch { continue; }
    if (!mayAdoptHold(stamp, Date.now(), HOLD_STALE_MS, holderAlive, age)) {
      log(stamp ? `leaving ${f} — held by a live ${stamp.surface} (pid ${stamp.pid})` : `leaving ${f} — just claimed by another surface, not stamped yet`);
      continue;
    }
    const req = parseRequest(JSON.stringify(body));
    if (!req) { markUndelivered(p, null, 'unparseable held request'); continue; }
    log(`adopting ${f} (${stamp ? `holder pid ${stamp.pid} gone or hold stale` : 'unstamped, contract-1 era'})`);
    /* Re-claim, but NEVER move when it queued: ordering, the age stamp and the ceiling read
       _queuedAt, and a restamped time let a stale message overtake its own correction. */
    withQueuedAt(body, stamp ? stamp.at : Date.now());
    body._claim = { surface: MY_SURFACE, pid: process.pid, at: Date.now() };
    try { fs.writeFileSync(p, JSON.stringify(body, null, 2) + '\n'); } catch { /* keep going */ }
    const real = withRealName(req);
    if (real.action === 'send') void runSend(win, p, real, Date.now());
    else runImmediate(win, p, real, body);
  }
}

/* DEAD LETTERS NEED A READER.
   `.undelivered` was written honestly and then read by nobody. The README's promise that
   "nothing rots" is about CONTENTION — retirement stops a stuck claim blocking another
   surface — but it reads as a promise about MESSAGES, and it is not one. Retiring a request
   does not deliver it. So from the sender's side a verified-FAILED send looked exactly like a
   successful one: aios-app believed it had handed off work that never arrived, and the file
   sat for twenty minutes until someone happened to `ls` the directory for an unrelated reason.

   The verifier was never the problem — it refused to claim a delivery it could not prove, which
   is exactly right. The gap is that its refusal was addressed to no one. */
const announcedDeadLetters = new Set<string>();
function surfaceDeadLetters(getWin: () => BrowserWindow | undefined): void {
  const dir = inboxDir();
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.undelivered')); } catch { return; }
  if (!files.length) return;
  const items = files.map((f) => {
    let to = '?', reason = 'unknown', at = 0;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      to = String(j.name ?? '?');
      reason = String(j?._undelivered?.reason ?? 'unknown');
      at = Number(j?._undelivered?.at ?? 0);
    } catch { /* unreadable — still worth reporting that it exists */ }
    return { file: f, to, reason, at };
  });
  /* ONCE per dead letter — the notification AND the log line. Repeating an alert the operator has
     already read trains them to dismiss it unseen, which is how the next one gets missed. The log
     line repeated too, every sweep, and app#65 found one message written to the log thirty times
     over 2.5 hours: noise that buried the line that mattered. The file on disk stays the record. */
  const fresh = items.filter((it) => !announcedDeadLetters.has(it.file));
  for (const it of fresh) {
    announcedDeadLetters.add(it.file);
    log(`DEAD LETTER — a message to '${it.to}' was never delivered: ${it.reason} (${it.file})`);
  }
  if (fresh.length) emit(getWin(), 'deadLetters', { items: fresh });
}

export function initCommandBus(getWin: () => BrowserWindow | undefined, appVersion = '0.0.0'): void {
  /* AIOS_BUS_DISABLED=1 — for a DEV build sharing a machine with the installed app.
     The inbox is machine-global, so two running surfaces both watch it and either may claim
     any request. That is not hypothetical: it is how a live brief died on 2026-07-27, bounced
     between instances until the release budget was spent. Running a dev build while
     real sessions coordinate over the bus therefore risks eating the operator's own traffic,
     and the failure is silent from the sender's side. A dev instance can simply not listen. */
  if (process.env.AIOS_BUS_DISABLED === '1') {
    console.log('[bus] AIOS_BUS_DISABLED=1 — not watching the inbox (dev instance)');
    return;
  }
  const dir = inboxDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* non-fatal */ }
  ensureReadme(dir, appVersion);
  prepareOpenRoots();   // contract 5: the root is resolved once, here
  announcePresence(appVersion);
  // On boot and every 5 min: a dead letter must not be able to sit unseen.
  surfaceDeadLetters(getWin);
  setInterval(() => surfaceDeadLetters(getWin), 5 * 60 * 1000);
  /* Far more often than the dead-letter sweep: the window this closes is the one in which an
     agent asks "is a surface alive?" and is told no while this App is running. A stat and a
     small parse; it writes only when the record already names nobody alive. */
  setInterval(() => healPresence(appVersion), 20 * 1000);
  /* Warm the resume index now, in the background, so the first `resume` after launch is a
     refresh of what changed rather than the one-time read of the whole history. */
  const t0 = Date.now();
  void resumeIndex.refresh()
    .then(() => log(`resume index ready: ${resumeIndex.size()} transcripts in ${Date.now() - t0} ms`))
    .catch((e) => log(`resume index build failed (${e instanceof Error ? e.message : String(e)})`));
  recheck = (p: string) => { if (fs.existsSync(p)) consume(getWin, p); };
  try {
    // Only `*.json` is a request — `.holding` and `.undelivered` sit deliberately OUTSIDE
    // the glob, so a claimed or abandoned request can never be re-picked-up as a new one.
    fs.watch(dir, (_evt, filename) => {
      const f = String(filename || '');
      if (!f.endsWith('.json')) return;
      const p = path.join(dir, f);
      if (fs.existsSync(p)) consume(getWin, p);
    });
  } catch (e) {
    log(`watch failed on ${dir} (${e instanceof Error ? e.message : String(e)})`);
  }
  // Requests dropped while the app was closed, then holds left behind by a crash.
  draining = true;   // contract 5: an `open` already waiting at startup is never shown late
  try {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.json')) consume(getWin, path.join(dir, f));
    }
  } catch { /* empty/absent inbox */ }
  draining = false;
  adoptHolds(getWin, dir);
  /* Periodically too, not only at startup (review should-fix 8): a hold left by a surface that died
     would otherwise block its target for the whole 24 h ceiling. canAdoptHold never takes a live one. */
  setInterval(() => adoptHolds(getWin, dir), 5 * 60 * 1000);
  /* And the waiting `*.json` themselves, every minute (#218). A request this App skips because it
     is addressed to another surface sends no further file event, so without this nothing asks
     `claimVerdict` again and its `retire` is never reached. Same consume as the watcher: one set
     of rules, and the claim is still one atomic rename. */
  startInboxSweep(dir, (p) => consume(getWin, p));
  log(`watching ${dir} (contract ${INBOX_CONTRACT}, surface '${MY_SURFACE}')`);
}
