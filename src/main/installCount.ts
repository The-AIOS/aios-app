/**
 * The install count (#366): the files, the timer and the request. Every rule is in core/installCount.ts; this side only
 * holds the state, asks the rules what to do, and sends.
 *
 *   - State: `install-count.json` in the App's userData (never the vault), owner-only. With no file, counting is off and
 *     nothing is written: the file is made only when the operator chooses to count ("Count this install", or the switch).
 *     Turning counting off replaces it with the off record: the secret is gone and nothing is sent.
 *   - When: a check shortly after launch, every hour while the App runs, and when the operator turns it on. Nothing goes
 *     before the notice-ack marker; a week already settled sends nothing; a retry waits for its time.
 *   - The request: Node's own https, so none of Chromium's headers go out. Exactly the headers in pingHeaders.
 */
import { app } from 'electron';
import * as path from 'path';
import { execFile } from 'child_process';
import { DNT_PROBE, OFF_RECORD, afterPing, countAsk, countEnv, ensureCountDefault, needsDntProbe, readCountFile, shellDoNotTrack, newInstallSecret, nextStep, pingFields, readCountState, sendPing, writeCountState, type CountState } from '../core/installCount';
import { installedFramework } from './frameworkPair';
import { probeShell } from './aios';

const CHECK_EVERY_MS = 60 * 60 * 1000;
const FIRST_CHECK_MS = 30 * 1000;

function stateFile(): string { return path.join(app.getPath('userData'), 'install-count.json'); }

export function readState(file: string = stateFile()): CountState | null { return readCountState(file); }

export function writeState(s: CountState, file: string = stateFile()): void { writeCountState(s, file); }

let timer: NodeJS.Timeout | undefined;
let waitTimer: NodeJS.Timeout | undefined;
let inFlight = false;

/** One pass: ask the rules, send if it is time, record the answer. */
export async function checkNow(now: () => number = Date.now, send: (body: string) => Promise<number> = sendPing): Promise<void> {
  if (inFlight) return;
  await settle();
  const state = readState();
  const step = nextStep(state, now());
  if (step.act === 'none' || !state) return;
  if (step.act === 'wait') {
    if (waitTimer) clearTimeout(waitTimer);
    waitTimer = setTimeout(() => { waitTimer = undefined; void checkNow(now, send); }, Math.max(0, step.until - now()));
    waitTimer.unref?.();
    return;
  }
  const fields = pingFields(state.secret, step.week, app.getVersion(), installedFramework());
  if (!fields) { console.warn('[aios] install count: no ping this check (the framework release or the App version is not in the contract\'s format)'); return; }
  inFlight = true;
  let armRetry = false;
  try {
    const status = await send(JSON.stringify(fields));
    const fresh = readState();
    if (!fresh || fresh.secret !== state.secret) return;   // turned off, or off and on, while it was in flight: the answer is for nothing now
    const next = afterPing(fresh, step.week, status, now());
    writeState(next);
    armRetry = !!(next.retryWeek && next.retryAt);
  } catch { /* the next check tries again */ } finally { inFlight = false; }
  if (armRetry) void checkNow(now, send);   // the retry's wait, armed once the pass is over
}

export async function statusSettled(): Promise<{ on: boolean; ask: boolean }> { await settle(); return status(); }
export async function setEnabledSettled(on: boolean): Promise<{ on: boolean; ask: boolean }> { await settle(); return setEnabled(on); }

/** On: counting is on. Ask: no choice is recorded and DO_NOT_TRACK is not set, so the App may ask "Count this install?". */
export function status(): { on: boolean; ask: boolean } {
  const f = readCountFile(stateFile());
  return { on: f.kind === 'on', ask: countAsk(f, countEnv(process.env, shellDnt)) };
}

/** The operator's choice, and the only writer of a secret. On ("Count this install", or the switch): a new secret with the
 *  marker, then a check. Off: the secret is replaced by the off record, and nothing is sent. "Don't count" on an install that
 *  never counted does not come here: it writes nothing. */
export function setEnabled(on: boolean): { on: boolean; ask: boolean } {
  if (on) {
    if (!readState()) writeState({ secret: newInstallSecret(), noticeAck: true });
    void checkNow();
  } else {
    if (waitTimer) { clearTimeout(waitTimer); waitTimer = undefined; }
    try { writeCountState(OFF_RECORD, stateFile()); } catch { /* reported by status() below */ }
  }
  return status();
}

/** Opt-in: nothing is made at launch. A record that is on without the operator's choice (left by a build that counted by
 *  default) is withdrawn. */
export function ensureDefault(file: string = stateFile()): void { ensureCountDefault(file); }

/**
 * DO_NOT_TRACK from the operator's login shells, the way their terminal sets it: a Dock or Finder launch does not inherit a
 * variable exported in ~/.zshrc or ~/.bash_profile, so each shell is asked once, login and interactive, with the value
 * between markers. Windows apps inherit the user's environment, so there it is process.env alone.
 */
function probeShellDnt(): Promise<boolean> {
  if (process.platform === 'win32') return Promise.resolve(false);
  if (!needsDntProbe(readCountFile(stateFile()), process.env)) return Promise.resolve(false);   // nothing it could change (review)
  const shells = [...new Set([probeShell(), process.env.SHELL].filter((s): s is string => !!s && /\/(bash|zsh)$/.test(s)))];
  return Promise.all(shells.map((sh) => new Promise<string | null>((res) => {
    /* SIGKILL at the timeout: an interactive zsh ignores SIGTERM, Node's default, so a profile that blocks would outlive it
       (measured: a .zshrc reading stdin, still running 30 s on). And stdin is closed at once, so a profile that reads it gets
       end-of-file and goes on (review; measured 12 ms). */
    const cp = execFile(sh, ['-ilc', DNT_PROBE], { timeout: 8000, killSignal: 'SIGKILL', windowsHide: true }, (err, out) => res(err ? null : String(out)));
    cp.stdin?.end();
  }))).then(shellDoNotTrack, () => false);
}

/* Settled once per launch, after the shell probe answers (at most a few seconds). The switch, the question and status wait
   for it, so nothing reads a record that has not been settled yet, and the question is not asked under a shell's DO_NOT_TRACK. */
let settled: Promise<void> | null = null;
let shellDnt = false;
function settle(): Promise<void> {
  if (!settled) {
    settled = probeShellDnt().catch(() => false).then((dnt) => {
      shellDnt = dnt;
      try { ensureDefault(); } catch { /* not withdrawn this launch; the next launch tries again */ }
    });
  }
  return settled;
}

/** Started once the App is ready. Off, every check reads one file and stops. */
export function start(): void {
  if (timer) return;
  void settle();
  const first = setTimeout(() => void checkNow(), FIRST_CHECK_MS);
  first.unref?.();
  timer = setInterval(() => void checkNow(), CHECK_EVERY_MS);
  timer.unref?.();
}
