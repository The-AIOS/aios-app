/**
 * #199: how guarded this AIOS is, as the framework's switch reports it (The-AIOS/aios#346, `hooks/install/defenses.py`).
 *
 * The App never writes a permission or sandbox rule itself: the switch owns them, and the App only reads its answer and asks
 * it to change the level. This file reads those answers and decides nothing the switch did not say. An answer it cannot
 * read is "unknown", never a level.
 */

export type DefenseLevel = 'standard' | 'raised' | 'custom' | 'lowered';
const LEVELS: readonly DefenseLevel[] = ['standard', 'raised', 'custom', 'lowered'];

/** What `defenses.py --check --json` says, kept only where it has the expected shape. */
export interface DefenseCheck {
  level: DefenseLevel;
  /** When it was lowered for an update (`lowered` only). */
  since?: string;
  /** What differs from Raised (`custom` and `lowered`). */
  missing: string[];
  /** Commands that run outside the sandbox (`sandbox.excludedCommands`): each one is a hole. */
  holes: string[];
  /** Internet hosts session commands may reach beyond Raised's own (`extra_hosts`): each one is a hole too. `github` marks a
   *  host that also lets a session push to every repo the git credentials reach (the switch's own rule). */
  extraHosts: { host: string; github: boolean }[];
  connectorsAsking: string[];
  pendingPushes: number;
  notes: string[];
  restart: string;
}

const strings = (v: unknown, max = 50): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, max).map((x) => x.slice(0, 400)) : [];

/** A host that is GitHub itself (not its raw-file host): allowing it lets a session push wherever the git credentials reach. */
export const isGithubHost = (h: string): boolean => /github\.com/i.test(h) && !/githubusercontent/i.test(h);

/** Read `--check --json`. Undefined when it is not JSON, or its level is not one the switch defines. */
export function parseDefenseCheck(out: string): DefenseCheck | undefined {
  let j: unknown;
  try { j = JSON.parse(String(out || '')); } catch { return undefined; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const o = j as Record<string, unknown>;
  const level = o.level;
  if (typeof level !== 'string' || !(LEVELS as readonly string[]).includes(level)) return undefined;
  const lv = level as DefenseLevel;
  return {
    level: lv,
    ...(lv === 'lowered' && typeof o.since === 'string' && o.since.trim() ? { since: o.since.trim().slice(0, 40) } : {}),
    missing: lv === 'custom' || lv === 'lowered' ? strings(o.missing) : [],
    holes: strings(o.excluded_commands),
    extraHosts: strings(o.extra_hosts).map((host) => ({ host, github: isGithubHost(host) })),
    connectorsAsking: strings(o.connectors_asking),
    pendingPushes: Number.isInteger(o.pending_pushes) && (o.pending_pushes as number) > 0 ? (o.pending_pushes as number) : 0,
    notes: strings(o.notes, 20),
    restart: typeof o.restart === 'string' ? o.restart.slice(0, 300) : '',
  };
}

/**
 * The lines `--set standard` (without `--yes`, exit 3) prints of what it would loosen: each starts with "- " under the
 * "Lowering to Standard loosens:" heading. Empty when nothing would be loosened, or the heading is missing.
 */
export function parseLoweringPlan(out: string): string[] {
  const lines = String(out || '').split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim() === 'Lowering to Standard loosens:');
  if (at < 0) return [];
  const plan: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (/^- \S/.test(l)) plan.push(l.slice(2).slice(0, 400));
    else if (l.startsWith('Run again with --yes')) break;
  }
  return plan.slice(0, 200);
}

/** The exit code `--set standard` uses for "this lowering needs --yes; here is the list". */
export const LOWER_NEEDS_YES = 3;
