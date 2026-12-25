/**
 * The install count (#366), written from the count service's privacy contract, The-AIOS/forum
 * COUNT-PRIVACY.md (The-AIOS/forum#54). No file and no clock of its own, so every rule below is tested as it is
 * written; the one network call, sendPing, takes its URL, so the tests read its exact bytes from a local stand-in.
 * The files and the timer are main's (src/main/installCount.ts).
 *
 * What the contract fixes, and this file follows:
 *   - Off until the operator turns it on: no secret before "Count this install" (or the switch), which makes it, 32 random
 *     bytes kept only here and never sent, with the notice-ack marker. "Don't count", or turning it off, leaves the plain
 *     off record and is not asked again. Closing the question leaves a plain asked record with the App's version and the
 *     day: asked once more, at least 7 days later (#425), then only Settings. A question never answered or closed leaves nothing, and is asked again.
 *     DO_NOT_TRACK=1 is a limit that keeps counting off, even after a yes: no question, no ping and no new secret while it
 *     is set; a yes already given is kept, and the pings resume when it is lifted (COUNT-PRIVACY.md § 1).
 *   - Once in each UTC ISO week the App is used, one ping: exactly week_id, surface, surface_version,
 *     framework_release and week, with week_id = hex(HMAC-SHA256(install_secret, "aios-count/v1/week:" + week)).
 *   - The request carries no cookie and no Authorization, and its User-Agent is fixed: `aios-count/1`.
 *   - 400 or 413: dropped, not retried. Network failure, 429 or 5xx: retried after a random 1 to 6 hours, within the same
 *     week; dropped when the week ends.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';

/** The endpoint, from the contract (section 1). */
export const COUNT_URL = 'https://count.the-aios.com/v1/ping';
/** The one User-Agent the ping carries: no platform, version or machine detail. */
export const COUNT_USER_AGENT = 'aios-count/1';
/** The contract this code is written from: COUNT-PRIVACY.md of The-AIOS/forum#54, by sha256. The test pins the
 *  fixture copy to it, and the disclosure to the fixture's fields, so a new contract fails here until both follow. */
export const COUNT_CONTRACT_SHA256 = '3c1206c93cbb982a22bb9f954d9e16eaa694938d2ba6769e0ca2289f28ec2265';

export const RETRY_MIN_MS = 60 * 60 * 1000;
export const RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/** A new install secret: 32 bytes from the OS's secure random source, as 64 hex characters. */
export function newInstallSecret(rand: (n: number) => Buffer = crypto.randomBytes): string {
  return rand(32).toString('hex');
}

export function isInstallSecret(s: unknown): s is string {
  return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
}

/** The ISO 8601 week of an instant, in UTC: `YYYY-Www`. */
export function isoWeekUTC(at: Date): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const day = d.getUTCDay() || 7;            // Monday 1 … Sunday 7
  d.setUTCDate(d.getUTCDate() + 4 - day);    // the Thursday of this week names its year
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The instant the UTC ISO week holding `at` ends (the next Monday, 00:00 UTC). */
export function weekEndsAt(at: Date): number {
  const d = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const day = new Date(d).getUTCDay() || 7;
  return d + (8 - day) * 86_400_000;
}

/** The contract's week id: hex(HMAC-SHA256(install_secret, "aios-count/v1/week:" + week)). The secret is used as its 32 bytes. */
export function weekId(installSecret: string, week: string): string {
  return crypto.createHmac('sha256', Buffer.from(installSecret, 'hex')).update('aios-count/v1/week:' + week).digest('hex');
}

/** The contract's version format: X.Y.Z, an optional leading v, an optional -suffix of up to 32 of [0-9A-Za-z.-]. */
export function countVersion(v: unknown): string | null {
  const s = String(v ?? '').trim();
  return /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/.test(s) ? s : null;
}

export interface PingFields { week_id: string; surface: 'app'; surface_version: string; framework_release: string; week: string }

/** The ping's fields, in the contract's order, or null when one would not pass the contract (then nothing is sent). */
export function pingFields(installSecret: string, week: string, appVersion: string, frameworkRelease: string | null): PingFields | null {
  const sv = countVersion(appVersion), fr = countVersion(frameworkRelease);
  if (!isInstallSecret(installSecret) || !/^\d{4}-W\d{2}$/.test(week) || !sv || !fr) return null;
  return { week_id: weekId(installSecret, week), surface: 'app', surface_version: sv, framework_release: fr, week };
}

/** Every header the ping sends, in order, and nothing else: no cookie, no Authorization, the fixed User-Agent. */
export function pingHeaders(host: string, body: string): Array<[string, string]> {
  return [
    ['Host', host],
    ['User-Agent', COUNT_USER_AGENT],
    ['Content-Type', 'application/json'],
    ['Content-Length', String(Buffer.byteLength(body))],
    ['Connection', 'close'],
  ];
}

/** What a ping's answer means. `status` is the HTTP status, or 0 when the network failed. */
export function pingOutcome(status: number): 'done' | 'drop' | 'retry' {
  if (status >= 200 && status < 300) return 'done';
  if (status === 0 || status === 429 || status >= 500) return 'retry';
  return 'drop';   // 400 and 413 by the contract; any other refusal, and any 3xx (never followed), is not retried either
}

/** A retry delay, uniformly random in [1 h, 6 h]. */
export function retryDelayMs(rand: () => number = Math.random): number {
  return RETRY_MIN_MS + Math.floor(rand() * (RETRY_MAX_MS - RETRY_MIN_MS + 1));
}

/** What the App keeps on this machine while counting is on. Nothing else, and none of it is sent. */
export interface CountState {
  secret: string;
  /** The last week whose ping is settled (sent, or dropped). */
  settled?: string;
  /** A retry waiting: the week it is for and when it may go. */
  retryWeek?: string;
  retryAt?: number;
  /** The notice-ack marker: the operator chose to count on this machine ("Count this install", or the switch), written with
   *  the secret. Showing or closing the question, or "Don't count", never writes it. No ping goes before it. */
  noticeAck?: boolean;
}

/** What the file says: never asked or never answered (no file); the question closed without a choice (an asked record:
 *  the App version it was closed in, and whether that was already the second time); turned off ("Don't count" or the
 *  switch: an off record); or on. The asked and off records hold no secret and no id. */
export type CountFile = { kind: 'unset' } | { kind: 'asked'; version: string; day: string | null; last: boolean } | { kind: 'off' } | { kind: 'on'; state: CountState };

/** The off record: "Don't count", or the switch turned off. It holds no secret and no id. */
export const OFF_RECORD = { off: true } as const;

/** The asked record: the question was closed without a choice, in this App version, on this day. `last`: it was already asked again.
 *  0.21.0 wrote no day; it reads a record that has one as off, so going back to it asks nothing and leaves the file as it is. */
export function askedRecord(version: string, last: boolean, now: number): { asked: string; day: string; last?: true } {
  const day = new Date(now).toISOString().slice(0, 10);
  return last ? { asked: version, day, last: true } : { asked: version, day };
}

/** The question comes once more when 7 whole days have passed. The record has the UTC day and not the hour, so they count from
 *  that day's end. Without a day that can be read: never by itself. */
function weekPassed(day: string | null, now: number): boolean {
  return !!day && now >= Date.parse(day) + 8 * 24 * 60 * 60 * 1000;
}

export function readCountFile(file: string): CountFile {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return { kind: 'unset' }; }
  try {
    const s = JSON.parse(raw) as CountState & { off?: unknown; asked?: unknown; day?: unknown; last?: unknown };
    if (s && s.off === true) return { kind: 'off' };
    if (s && isInstallSecret(s.secret)) return { kind: 'on', state: s };
    if (s && typeof s.asked === 'string' && s.asked.length <= 64 && Object.keys(s).every((k) => k === 'asked' || k === 'day' || k === 'last')
      && (s.day === undefined || (typeof s.day === 'string' && /^\d{4}-\d\d-\d\d$/.test(s.day) && !Number.isNaN(Date.parse(s.day))))) {
      return { kind: 'asked', version: s.asked, day: (s.day as string | undefined) ?? null, last: s.last === true };
    }
  } catch { /* unreadable */ }
  /* Present but unreadable is NOT unset: reading it as unset would ask again over a file that may have been an off record. It
     reads as off, and the operator's switch writes a valid one. */
  return { kind: 'off' };
}

/** The state while counting is on, or null (unset, or off). */
export function readCountState(file: string): CountState | null {
  const f = readCountFile(file);
  return f.kind === 'on' ? f.state : null;
}

/**
 * Write the state owner-only, atomically. A `mode` on write applies only when the file is CREATED, so a temp file left by
 * an earlier crash would keep its own mode: it is removed first, and the mode is set again after the write (review).
 */
export function writeCountState(s: CountState | typeof OFF_RECORD | ReturnType<typeof askedRecord>, file: string): void {
  const tmp = file + '.tmp';
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

/** `DO_NOT_TRACK=1` in the environment: the operator has already declined telemetry, so the default is off. */
export function doNotTrack(env: NodeJS.ProcessEnv): boolean {
  return String(env.DO_NOT_TRACK ?? '').trim() === '1';
}

/** The snippet the login-shell probe runs: the variable between markers, so whatever the operator's profile prints around it
 *  (a banner, a greeting) cannot be read as its value. */
export const DNT_PROBE = `printf '\\n@@DNT=%s@@\\n' "\${DO_NOT_TRACK-}"`;

/** DO_NOT_TRACK as the operator's login shells set it: true when any probe's marked value is 1. Unreadable output is false. */
export function shellDoNotTrack(outputs: Array<string | null>): boolean {
  return outputs.some((o) => [...String(o ?? '').matchAll(/@@DNT=([^@\n]*)@@/g)].some((m) => m[1].trim() === '1'));
}

/** Whether the shell needs asking at all. DO_NOT_TRACK is a limit on every record (it hides the question, holds the pings
 *  of a yes, and is shown beside the switch), so only DO_NOT_TRACK=1 already in the App's environment spares the login
 *  shells. */
export function needsDntProbe(env: NodeJS.ProcessEnv): boolean {
  return !doNotTrack(env);
}

/** The environment the default reads: the App's own, with DO_NOT_TRACK=1 when the operator's shell exports it. A Dock or
 *  Finder launch does not inherit a shell export, so the shell is asked too. */
export function countEnv(env: NodeJS.ProcessEnv, shellDnt: boolean): NodeJS.ProcessEnv {
  return shellDnt && !doNotTrack(env) ? { ...env, DO_NOT_TRACK: '1' } : env;
}

/** Whether to ask "Count this install?": never under DO_NOT_TRACK=1. With no record, yes. With an asked record, once more,
 *  at least 7 days later, unless that was already done; an update changes nothing. Off, or on: no. */
export function countAsk(f: CountFile, env: NodeJS.ProcessEnv, now: number): boolean {
  if (doNotTrack(env)) return false;
  if (f.kind === 'unset') return true;
  if (f.kind === 'asked') return !f.last && weekPassed(f.day, now);
  return false;
}

/** The record closing the question leaves, or null when it leaves nothing (the question was not one the App would show). */
export function afterClose(f: CountFile, env: NodeJS.ProcessEnv, appVersion: string, now: number): ReturnType<typeof askedRecord> | null {
  if (!countAsk(f, env, now)) return null;
  return askedRecord(appVersion, f.kind === 'asked', now);
}

/**
 * Opt-in: nothing is made here, whatever the file says. A record that is on without the operator's click (no notice-ack
 * marker: left by a build that counted by default) was not chosen, so it is withdrawn, secret and all, back to unset. An
 * asked record from 0.21.0 has no day: it gets today's, and keeps its version; one already asked twice stays as it is. Any other
 * asked record, an off record, a record the operator chose, or anything present but unreadable is left as it is. Returns what the
 * file now says.
 */
export function ensureCountDefault(file: string, now: number = Date.now()): CountFile {
  const f = readCountFile(file);
  if (f.kind === 'on' && f.state.noticeAck !== true) fs.rmSync(file, { force: true });
  if (f.kind === 'asked' && !f.last && !f.day) writeCountState(askedRecord(f.version, false, now), file);
  return readCountFile(file);
}

/**
 * What to do now. `null` state = counting is off: nothing. Before the notice-ack marker exists on this machine: nothing. While a
 * limit holds (`limited`: DO_NOT_TRACK=1): nothing, and the state is kept, so the pings resume when it is lifted. A week
 * already settled: nothing. A retry for this week whose time has not come: wait until then. A retry left from a week that has
 * ended is dropped, never sent.
 */
export function nextStep(state: CountState | null, now: number, limited = false): { act: 'none' } | { act: 'send'; week: string } | { act: 'wait'; until: number; week: string } {
  if (!state || !isInstallSecret(state.secret) || state.noticeAck !== true || limited) return { act: 'none' };
  const week = isoWeekUTC(new Date(now));
  if (state.settled === week) return { act: 'none' };
  if (state.retryWeek === week && typeof state.retryAt === 'number' && state.retryAt > now) return { act: 'wait', until: state.retryAt, week };
  return { act: 'send', week };
}

/** The state after a ping for `week` was answered. A retry that would land after the week ends is a drop. */
export function afterPing(state: CountState, week: string, status: number, now: number, rand: () => number = Math.random): CountState {
  const outcome = pingOutcome(status);
  const base: CountState = { secret: state.secret, settled: state.settled, ...(state.noticeAck === true ? { noticeAck: true } : {}) };
  if (outcome !== 'retry') return { ...base, settled: week };
  const at = now + retryDelayMs(rand);
  if (at >= weekEndsAt(new Date(now))) return { ...base, settled: week };
  return { ...base, retryWeek: week, retryAt: at };
}

/** Send one body to the endpoint. Resolves with the HTTP status, or 0 when the network failed. */
export function sendPing(body: string, url: string = COUNT_URL, timeoutMs = 30_000): Promise<number> {
  return new Promise((resolve) => {
    let u: URL;
    try { u = new URL(url); } catch { resolve(0); return; }
    const mod = u.protocol === 'http:' ? http : https;   // http only for the tests' local stand-in; the endpoint is https
    const headers: Record<string, string> = {};
    for (const [k, v] of pingHeaders(u.host, body)) headers[k] = v;
    let done = false;
    const finish = (n: number) => { if (!done) { done = true; resolve(n); } };
    const req = mod.request({ protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: u.pathname, method: 'POST', headers, agent: false, timeout: timeoutMs }, (res) => {
      res.resume();
      res.on('end', () => finish(res.statusCode ?? 0));
      res.on('error', () => finish(res.statusCode ?? 0));
    });
    req.on('timeout', () => { req.destroy(); finish(0); });
    req.on('error', () => finish(0));
    req.end(body);
  });
}
