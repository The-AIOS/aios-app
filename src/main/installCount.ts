/**
 * The install count (#366): the files, the timer and the request. Every rule is in core/installCount.ts; this side only
 * holds the state, asks the rules what to do, and sends.
 *
 *   - State: `install-count.json` in the App's userData (never the vault), owner-only. It exists only while counting is
 *     on. Turning counting off deletes it, secret and all, and sends nothing (COUNT-PRIVACY.md § 1).
 *   - When: a check shortly after launch, every hour while the App runs, and at once when the operator turns it on. A week
 *     already settled sends nothing; a retry waits for its time.
 *   - The request: Node's own https, so none of Chromium's headers go out. Exactly the headers in pingHeaders.
 */
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { afterPing, isInstallSecret, newInstallSecret, nextStep, pingFields, sendPing, type CountState } from '../core/installCount';
import { installedFramework } from './frameworkPair';

const CHECK_EVERY_MS = 60 * 60 * 1000;
const FIRST_CHECK_MS = 30 * 1000;

function stateFile(): string { return path.join(app.getPath('userData'), 'install-count.json'); }

export function readState(file: string = stateFile()): CountState | null {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')) as CountState;
    return s && isInstallSecret(s.secret) ? s : null;
  } catch { return null; }
}

export function writeState(s: CountState, file: string = stateFile()): void {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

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

export function status(): { on: boolean } {
  return { on: readState() !== null };
}

/** The operator's switch. On: a new secret, then a check. Off: the file is deleted, and nothing is sent. */
export function setEnabled(on: boolean): { on: boolean } {
  if (on) {
    if (!readState()) writeState({ secret: newInstallSecret() });
    void checkNow();
  } else {
    if (waitTimer) { clearTimeout(waitTimer); waitTimer = undefined; }
    try { fs.rmSync(stateFile(), { force: true }); } catch { /* reported by status() below */ }
    try { fs.rmSync(stateFile() + '.tmp', { force: true }); } catch { /* nothing */ }
  }
  return status();
}

/** Started once the App is ready. With counting off, every check reads one missing file and stops. */
export function start(): void {
  if (timer) return;
  const first = setTimeout(() => void checkNow(), FIRST_CHECK_MS);
  first.unref?.();
  timer = setInterval(() => void checkNow(), CHECK_EVERY_MS);
  timer.unref?.();
}
