/**
 * #199: the defense level, through the framework's switch (`hooks/install/defenses.py`, The-AIOS/aios#346).
 *
 * The App never writes a permission or sandbox rule. It asks the switch:
 *   --check --json          the level actually in force (core/defenseLevel reads it);
 *   --set raised            raise it (no confirmation: raising only adds rules);
 *   --set standard          without --yes: the list of what lowering loosens (exit 3), nothing written;
 *   --set standard --yes    lower it, and only after main's own dialog showed that list and the operator said yes;
 *   --update-lower [--yes]  the same for an update: under Raised an update cannot lower the level itself, so the operator
 *                           does it here, in the App's own process, outside any sandbox. The switch records the lowering;
 *                           the update session adopts it and brings Raised back when it ends.
 * The switch reads ~/.claude and the framework folder (AIOS_ROOT); the App passes its own framework folder.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { frameworkRoot, pythonRunner } from './aios';
import { parseDefenseCheck, parseLoweringPlan, LOWER_NEEDS_YES, type DefenseCheck } from '../core/defenseLevel';

/** What the sidebar shows: the level, or why there is none. */
export type DefensesView =
  | { state: 'ok'; check: DefenseCheck }
  | { state: 'unavailable'; reason: 'no-framework' | 'no-switch' | 'no-python' }
  | { state: 'unreadable'; message: string };

const SCRIPT = ['hooks', 'install', 'defenses.py'];
const TIMEOUT_MS = 30_000;

function switchPath(): string | undefined {
  const r = frameworkRoot();
  if (!r) return undefined;
  const p = path.join(r, ...SCRIPT);
  try { return fs.statSync(p).isFile() ? p : undefined; } catch { return undefined; }
}

function runSwitch(flags: string[]): Promise<{ code: number | null; out: string; err: string } | DefensesView> {
  const root = frameworkRoot();
  if (!root) return Promise.resolve({ state: 'unavailable', reason: 'no-framework' });
  const script = switchPath();
  if (!script) return Promise.resolve({ state: 'unavailable', reason: 'no-switch' });
  const py = pythonRunner();
  if (!py) return Promise.resolve({ state: 'unavailable', reason: 'no-python' });
  /* The App's own action, never a session's: an inherited session id (an App started from a Claude Code session) would tie an
     update's lowering to that session, and the switch keeps it lowered while that session runs. The update adopts it instead. */
  const env: NodeJS.ProcessEnv = { ...process.env, AIOS_ROOT: root };
  delete env.CLAUDE_CODE_SESSION_ID;
  return new Promise((res) => {
    execFile(py.bin, [...py.args, script, ...flags], { timeout: TIMEOUT_MS, windowsHide: true, env },
      (err, out, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0;
        res({ code, out: String(out || ''), err: String(stderr || (err && !out ? err.message : '') || '').trim().slice(0, 400) });
      });
  });
}
const isView = (r: unknown): r is DefensesView => !!r && typeof r === 'object' && 'state' in (r as object);

/** The level in force, asked fresh. */
export async function defensesCheck(): Promise<DefensesView> {
  const r = await runSwitch(['--check', '--json']);
  if (isView(r)) return r;
  const check = r.code === 0 ? parseDefenseCheck(r.out) : undefined;
  return check ? { state: 'ok', check } : { state: 'unreadable', message: r.err || 'the switch gave no answer the App can read' };
}

/** Raise to Raised. Returns the switch's own lines (what it added, and the restart sentence). */
export async function defensesRaise(): Promise<{ ok: boolean; lines: string[]; message: string }> {
  const r = await runSwitch(['--set', 'raised']);
  if (isView(r)) return { ok: false, lines: [], message: r.state };
  return r.code === 0 ? { ok: true, lines: r.out.split(/\r?\n/).filter(Boolean).slice(0, 200), message: '' } : { ok: false, lines: [], message: r.err };
}

/** Which lowering: to Standard for good, or for an update (Raised comes back when the update ends). */
export type LowerKind = 'standard' | 'update';
const PLAN_FLAGS: Record<LowerKind, string[]> = { standard: ['--set', 'standard'], update: ['--update-lower'] };

/**
 * The operator's yes for a lowering, asked in MAIN, never in the window: main installs a native dialog that shows the switch's
 * list (setLowerConfirm, in main.ts). Nothing the window sends can stand in for it, so a page that was taken over cannot lower
 * the level. Until main installs it, every lowering is refused.
 */
export type LowerConfirm = (kind: LowerKind, plan: string[]) => Promise<boolean>;
let confirmLowering: LowerConfirm = async () => false;
export function setLowerConfirm(fn: LowerConfirm): void { confirmLowering = fn; }

/**
 * Lower, the operator's own action: ask the switch what it would loosen (exit 3, nothing written), show that list in main's
 * dialog, and only on its yes run the same lowering with --yes. The window only says which kind it was asked for.
 */
/* One lowering at a time: while one is in flight (its list being read, or its dialog open), another is refused; and after a no
   (Cancel, Escape, a dialog that failed), another is refused for LOWER_AFTER_NO_MS. So a page that was taken over cannot stack
   dialogs, or reopen one straight away, hoping for a misclick. */
export const LOWER_AFTER_NO_MS = 10_000;
let lowering = false;
let lastNoAt = -Infinity;
let now: () => number = () => Date.now();
/** Tests only: the clock the cooldown reads. */
export function setDefensesClock(fn: () => number): void { now = fn; }
export async function defensesLower(kind: LowerKind): Promise<{ ok: boolean; lines: string[]; message: string }> {
  if (lowering || now() - lastNoAt < LOWER_AFTER_NO_MS) return { ok: false, lines: [], message: 'busy' };
  lowering = true;
  try {
    const r = await lowerOnce(kind);
    if (r.message === 'cancelled') lastNoAt = now();
    return r;
  } finally { lowering = false; }
}
async function lowerOnce(kind: LowerKind): Promise<{ ok: boolean; lines: string[]; message: string }> {
  const r = await runSwitch(PLAN_FLAGS[kind]);
  if (isView(r)) return { ok: false, lines: [], message: r.state };
  if (r.code !== LOWER_NEEDS_YES) return { ok: false, lines: [], message: r.err || r.out.trim().split(/\r?\n/)[0] || `the switch answered ${r.code}` };
  if (!(await confirmLowering(kind, parseLoweringPlan(r.out)).catch(() => false))) return { ok: false, lines: [], message: 'cancelled' };
  const y = await runSwitch([...PLAN_FLAGS[kind], '--yes']);
  if (isView(y)) return { ok: false, lines: [], message: y.state };
  return y.code === 0 ? { ok: true, lines: y.out.split(/\r?\n/).filter(Boolean).slice(0, 200), message: '' } : { ok: false, lines: [], message: y.err };
}

/**
 * Tell the window when the settings the switch reads may have changed: Claude Code's ~/.claude folder (the user settings,
 * the switch's ledger and update marker) and the framework's own .claude folder. The FOLDERS are watched, never the files:
 * an atomic replace ends a file watch. Debounced; a folder that cannot be watched is skipped (the window also asks on focus).
 */
export function watchDefenses(onChange: () => void): () => void {
  const dirs = [path.join(os.homedir(), '.claude')];
  const root = frameworkRoot();
  if (root) dirs.push(path.join(root, '.claude'));
  const watched = /^(settings(\.local)?\.json|aios-defenses(-update)?\.json)$/;
  let timer: NodeJS.Timeout | undefined;
  const fire = () => { if (timer) clearTimeout(timer); timer = setTimeout(onChange, 400); };
  const ws: fs.FSWatcher[] = [];
  for (const d of dirs) {
    try { ws.push(fs.watch(d, (_e, f) => { if (!f || watched.test(String(f))) fire(); })); } catch { /* missing or unwatchable */ }
  }
  return () => { if (timer) clearTimeout(timer); for (const w of ws) { try { w.close(); } catch { /* closed */ } } };
}
