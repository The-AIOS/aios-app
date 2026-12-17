/**
 * The install count (#366): the files, the timer and the request. Every rule is in core/installCount.ts; this side only
 * holds the state, asks the rules what to do, and sends.
 *
 *   - State: `install-count.json` in the App's userData (never the vault), owner-only. With no file, counting starts on
 *     (ensureDefault). Turning counting off replaces the file with the off record: the secret is gone, nothing is sent,
 *     and the default never turns it back on (COUNT-PRIVACY.md § 1).
 *   - When: a check shortly after launch, every hour while the App runs, when the operator turns it on, and when the notice
 *     is acknowledged. Nothing goes before the notice-ack marker; a week already settled sends nothing; a retry waits for its time.
 *   - The request: Node's own https, so none of Chromium's headers go out. Exactly the headers in pingHeaders.
 */
import { app } from 'electron';
import * as path from 'path';
import { OFF_RECORD, afterPing, ensureCountDefault, newInstallSecret, nextStep, pingFields, readCountState, sendPing, writeCountState, type CountState } from '../core/installCount';
import { installedFramework } from './frameworkPair';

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

export function status(): { on: boolean; acked: boolean } {
  const st = readState();
  return { on: st !== null, acked: st?.noticeAck === true };
}

/** The operator's switch. On: a new secret (choosing it is an interaction with the notice, so it carries the marker), then a check. Off: the
 *  secret is replaced by the off record, which keeps the default from turning it back on, and nothing is sent. */
export function setEnabled(on: boolean): { on: boolean; acked: boolean } {
  if (on) {
    if (!readState()) writeState({ secret: newInstallSecret(), noticeAck: true });
    void checkNow();
  } else {
    if (waitTimer) { clearTimeout(waitTimer); waitTimer = undefined; }
    try { writeCountState(OFF_RECORD, stateFile()); } catch { /* reported by status() below */ }
  }
  return status();
}

/** The operator interacted with the notice (kept counting on, or dismissed it): the notice-ack marker. From now on the
 *  weekly ping may go. Called only from a click, never from showing the notice. */
export function noticeAck(): { on: boolean; acked: boolean } {
  const st = readState();
  if (st && st.noticeAck !== true) { writeState({ ...st, noticeAck: true }); void checkNow(); }
  return status();
}

/** On by default: with no record on this machine (a new install, or one updating to this version), counting starts on,
 *  with a new secret and no ping until the notice-ack marker exists. DO_NOT_TRACK=1 makes the default off. An off record
 *  stays off. */
export function ensureDefault(file: string = stateFile()): void { ensureCountDefault(file); }

/** Started once the App is ready. Off, or before the notice was shown, every check reads one file and stops. */
export function start(): void {
  if (timer) return;
  try { ensureDefault(); } catch { /* not written: counting stays unset this launch, and nothing is sent */ }
  const first = setTimeout(() => void checkNow(), FIRST_CHECK_MS);
  first.unref?.();
  timer = setInterval(() => void checkNow(), CHECK_EVERY_MS);
  timer.unref?.();
}
