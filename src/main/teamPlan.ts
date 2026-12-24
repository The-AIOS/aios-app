/**
 * The team cards' two questions to the framework (#187): what does this plan say now, and, on the operator's click, launch it.
 * Both go through hooks/agents/team-plan.py (core/teamPlan says why).
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as aios from './aios';
import { inboxDir } from './commandBus';
import { isPlanHash, noteForTeam, parseTeamCheck, parseTeamLaunch, type TeamLaunch, type TeamPlan } from '../core/teamPlan';

const TIMEOUT_MS = 20_000;

function scriptPath(): string {
  const root = aios.frameworkRoot();
  const p = root ? path.join(root, 'hooks', 'agents', 'team-plan.py') : '';
  try { return p && fs.statSync(p).isFile() ? p : ''; } catch { return ''; }
}

/** The project note of that name, or ''. A link is not one: the plan is read from the projects folder, nowhere else. */
function notePath(team: string): string {
  const v = aios.vaultRoot();
  if (!v) return '';
  const dir = path.join(v, '00 - notes', 'projects');
  try {
    const f = noteForTeam(team, fs.readdirSync(dir));
    const p = f && path.join(dir, f);
    return p && fs.lstatSync(p).isFile() ? p : '';
  } catch { return ''; }
}

function run(args: string[]): Promise<string> {
  const py = aios.pythonRunner(), script = scriptPath(), root = aios.frameworkRoot();
  if (!py || !script || !root) return Promise.resolve('');
  return new Promise((res) => {
    execFile(py.bin, [...py.args, script, ...args], { cwd: root, timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 1 << 20, env: { ...process.env, PYTHONIOENCODING: 'utf-8', AIOS_INBOX_DIR: inboxDir() } },
      (_err, stdout) => res(String(stdout || '')));   // a refusal exits 1 and says why on stdout
  });
}

/* One answer per state of the note: the card asks again while it is on screen, and an unchanged note costs one stat. */
const seen = new Map<string, { stamp: string; answer: Promise<TeamPlan | null> }>();

/** The plan as the note says now, with the note's path. Null: no such note, or a framework without the fixed lines. */
export async function teamCheck(team: unknown): Promise<(TeamPlan & { note: string }) | null> {
  if (typeof team !== 'string' || !scriptPath()) return null;
  const note = notePath(team);
  if (!note) return null;
  let stamp = '';
  try { const s = fs.statSync(note); stamp = `${note}|${s.mtimeMs}|${s.size}`; } catch { return null; }
  let hit = seen.get(team);
  if (!hit || hit.stamp !== stamp) {
    hit = { stamp, answer: run(['check', note, '--json']).then((out) => parseTeamCheck(out, team)) };
    seen.set(team, hit);
  }
  const plan = await hit.answer;
  if (!plan) seen.delete(team);   // no answer is not an answer to keep
  return plan && { ...plan, note };
}

/** The operator clicked Launch on the plan with this hash. The script compares it with the note again, right before it writes. */
export async function teamLaunch(team: unknown, hash: unknown): Promise<TeamLaunch> {
  const note = typeof team === 'string' ? notePath(team) : '';
  if (!note || !isPlanHash(hash)) return { ok: false, why: '' };
  return parseTeamLaunch(await run(['launch', note, '--approved', hash]), team as string);
}
