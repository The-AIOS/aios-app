/**
 * Rotate on the limit message (#357): the files, the timer and the actions. Every rule is in @the-aios/surface-core/limitRotate.
 *
 *   - Which sessions: the operator sessions open in this App's panes (inAppSessionIds). Each transcript is read only from
 *     where it stood when first seen, so a limit from before the App started is history, not a trigger.
 *   - A session whose last record is Claude Code's own limit error, with no prompt after it, is "stopped", under the account
 *     current at that moment.
 *   - A new stop under the current account asks the rule once: rotation on, not paused, cooldown passed (the swap log), and an
 *     account the framework calls available. Then claude-identity.sh switch, the watcher's own command (it logs the swap, so
 *     the watcher's cooldown sees it, and reattaches Remote Control). No account: the operator is told once, with the reset.
 *   - Once the account has changed, by the App or by the watcher, each stopped session is sent one resume line through the
 *     spawn inbox (the bus waits while the session is busy or someone is typing in it), and the operator is told once.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as aios from './aios';
import { inboxDir } from './commandBus';
import { transcriptPath } from './transcriptSince';
import { t } from '../i18n';
import { RESUME_LINE, afterAppended, lastSwapAt, limitDecision, seeAccount, toResume, type AccountSeen, type LimitHit, type Stopped } from '@the-aios/surface-core/limitRotate';

const TICK_MS = 15_000;
/** A stop the rule kept (cooldown, pause, no account yet) is asked again this often while the session stays stopped. */
const ASK_AGAIN_MS = 5 * 60_000;
const MAX_READ = 8 * 1024 * 1024;

const offsets = new Map<string, number>();
const stopped = new Map<string, Stopped & { name: string; askedAt: number; told: boolean }>();
let account: AccountSeen = { last: '', changedAt: 0 };
let appSwitchedAt = 0;
let deciding = false;
let notify: (text: string) => void = () => undefined;
let timer: NodeJS.Timeout | undefined;

/** What the session appended since it was first seen here; '' the first time (that sets the starting point). */
function appended(id: string): string {
  const f = transcriptPath(id);
  if (!f) return '';
  try {
    const size = fs.statSync(f).size;
    if (!offsets.has(id)) { offsets.set(id, size); return ''; }
    const from = offsets.get(id) as number;
    if (size < from) { offsets.set(id, size); return ''; }   // rewritten: start over from here
    if (size === from) return '';
    const len = Math.min(size - from, MAX_READ);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(f, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    offsets.set(id, size);
    const text = buf.toString('utf8');
    return size - from > MAX_READ ? text.slice(text.indexOf('\n') + 1) : text;   // a cut first line is not a record
  } catch { return ''; }
}

const kindWord = (h: LimitHit) => t(h.kind === 'weekly' ? 'limit.kindWeekly' : 'limit.kindFiveHour');

/** What the operator is told once the account has changed: `n` sessions were sent the line, which can be one, or none (#465). */
export function resumedText(byApp: boolean, hit: LimitHit, n: number): string {
  const form = n > 1 ? '' : n === 1 ? '1' : '0';
  return byApp ? t(`limit.switchedResumed${form}`, { kind: kindWord(hit), n }) : t(`limit.changedResumed${form}`, { n });
}

/** One resume line to a session, through the spawn inbox: the bus delivers it when the session is idle and nobody is typing. */
function sendResume(name: string): boolean {
  if (!name || name === '(unnamed)') return false;
  try {
    const dir = inboxDir();
    const base = `${name.replace(/[^a-z0-9-]/gi, '-').slice(0, 40)}-limit-resume-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const tmp = path.join(dir, `.${base}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify({ action: 'send', name, from: 'aios-app-limit', prompt: RESUME_LINE }));
    fs.renameSync(tmp, path.join(dir, `${base}.json`));
    return true;
  } catch { return false; }
}

async function decide(current: string, hit: LimitHit, tell: boolean): Promise<boolean> {
  await aios.anthropicAccounts().catch(() => undefined);   // fresh numbers: the rule is the framework's, read now
  const rule = aios.rotationRuleNow();
  let swapLog = '';
  try { swapLog = fs.readFileSync(path.join(aios.claudeConfigDir(), 'swap-log.jsonl'), 'utf8'); } catch { /* no swaps yet */ }
  const d = limitDecision({ rotationEnabled: rule.enabled, pausedUntil: rule.pausedUntil, rows: rule.rows, current, lastSwap: lastSwapAt(swapLog), now: Math.floor(Date.now() / 1000) });
  if (d.act === 'switch') {
    const r = await aios.swapAccount(d.to);
    if (r.ok) { appSwitchedAt = Date.now(); console.log(`[limit] a session hit its limit; switched to ${d.to}`); return false; }
    console.warn('[limit] switch failed:', r.message);
    if (tell) notify(t('limit.switchFailed', { kind: kindWord(hit) }));
    return tell;
  }
  console.log(`[limit] a session hit its limit; staying (${d.why})`);
  if (d.why !== 'none' || !tell) return false;
  notify(hit.resets ? t('limit.noAccount', { kind: kindWord(hit), resets: hit.resets }) : t('limit.noAccountNoReset', { kind: kindWord(hit) }));
  return true;
}

export async function tick(): Promise<void> {
  const now = Date.now();
  const all = aios.listRunningAgents();
  const ids = aios.inAppSessionIds(all);
  const names = new Map(all.map((a) => [a.sessionId, a.name]));
  const current = aios.claudeConfig().account || '';
  const look = seeAccount(account, current, now);
  if (!look) return;   // no account to be read just now: everything is left for the next look
  account = look.seen;
  for (const id of ids) {
    const text = appended(id);
    if (!text) continue;
    const s = afterAppended(text, stopped.has(id));
    if (s === 'movedOn') stopped.delete(id);
    else if (s) stopped.set(id, { hit: s, account: look.stopsUnder, at: now, name: names.get(id) || '', askedAt: 0, told: false });
  }
  for (const id of [...stopped.keys()]) if (!ids.has(id)) stopped.delete(id);   // the session ended
  for (const id of [...offsets.keys()]) if (!ids.has(id)) offsets.delete(id);

  /* Resume what stopped, once the account has changed (by the App or by the watcher) and settled. */
  const ready = toResume(stopped, current, account.changedAt, now);
  if (ready.length) {
    let n = 0;
    const first = stopped.get(ready[0]);
    for (const id of ready) { const s = stopped.get(id); if (s && sendResume(s.name)) n++; stopped.delete(id); }
    const byApp = appSwitchedAt > 0 && account.changedAt >= appSwitchedAt - 1000;
    if (first) notify(resumedText(byApp, first.hit, n));
    appSwitchedAt = 0;
  }

  /* A stop under the current account: ask the rule once for the whole wave, and again every few minutes while it stays
     stopped (a cooldown or a pause ends; another account's window rolls over). The operator is told once per wave. */
  const waiting = [...stopped.values()].filter((s) => s.account === current && now - s.askedAt >= ASK_AGAIN_MS);
  if (waiting.length && !deciding) {
    for (const s of waiting) s.askedAt = now;
    const tell = waiting.some((s) => !s.told);
    deciding = true;
    try { if (await decide(current, waiting[0].hit, tell)) for (const s of waiting) s.told = true; } finally { deciding = false; }
  }
}

/** Started once the App is ready. `say` shows the operator one line (a toast). */
export function start(say: (text: string) => void): void {
  if (timer) return;
  notify = say;
  timer = setInterval(() => { void tick().catch((e) => console.warn('[limit] tick failed:', String(e))); }, TICK_MS);
  timer.unref?.();
}
