/**
 * What the framework's team-plan.py answers, read strictly (#187). The plan, its hash and every decision about it are the
 * script's; the App only shows the answer, and asks the script to launch when the operator clicks Launch.
 */
export interface TeamMember { role: string; session: string; agent: string; tier: string; kind: 'standing' | 'crew'; owns: string; reportsTo: string; task: string }
/** `plan` is '' when the script refuses the note as it is now; `refused` says why. */
export interface TeamPlan { team: string; plan: string; charter: string; members: TeamMember[]; refused: string[]; warnings: string[] }

const HASH = /^[0-9a-f]{12}$/;
const SESSION = /^[a-z0-9][a-z0-9-]*$/;
const MAX_MEMBERS = 40;

export const isPlanHash = (v: unknown): v is string => typeof v === 'string' && HASH.test(v);

/** The note a line's team name stands for: one of the names in the projects folder, whole, or ''. The name comes from a chat
 *  line, so it is only ever compared with what is there, never made into a path. */
export function noteForTeam(team: unknown, files: readonly string[]): string {
  return typeof team === 'string' && team ? files.find((f) => f === `${team}.md`) ?? '' : '';
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20) : []);

/** `check <note> --json`. Null for anything that is not that answer: an older framework, an error, another team. */
export function parseTeamCheck(out: string, team: string): TeamPlan | null {
  let j: Record<string, unknown>;
  try { j = JSON.parse(out) as Record<string, unknown>; } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || typeof j.ok !== 'boolean' || j.group !== team) return null;
  const base = { team, refused: lines(j.refused), warnings: lines(j.warnings) };
  if (!j.ok) return { ...base, plan: '', charter: '', members: [] };
  if (!isPlanHash(j.plan) || !Array.isArray(j.members) || !j.members.length || j.members.length > MAX_MEMBERS) return null;
  const members: TeamMember[] = [];
  for (const m of j.members as Array<Record<string, unknown>>) {
    if (!m || typeof m !== 'object' || !SESSION.test(str(m.session)) || (m.kind !== 'standing' && m.kind !== 'crew')) return null;
    members.push({ role: str(m.role), session: str(m.session), agent: str(m.agent), tier: str(m.tier), kind: m.kind, owns: str(m.owns), reportsTo: str(m.reports_to), task: str(m.task) });
  }
  return { ...base, plan: j.plan, charter: str(j.charter), members };
}

export type TeamLaunch = { ok: true; sessions: string[] } | { ok: false; why: string };

/** `launch <note> --approved <hash>`: the sessions it asked for, or its reason for asking for none. */
export function parseTeamLaunch(out: string, team: string): TeamLaunch {
  const text = out.replace(/\r\n/g, '\n').split('\n');
  const said = text.find((l) => l.startsWith(`Launching team: ${team} · `) && l.endsWith('.'));
  if (said) {
    const sessions = said.slice(`Launching team: ${team} · `.length, -1).split(', ');
    if (sessions.every((s) => SESSION.test(s))) return { ok: true, sessions };
  }
  const refused = text.filter((l) => l.startsWith('refused: ')).map((l) => l.slice('refused: '.length));
  return { ok: false, why: refused.join(' ').slice(0, 400) };
}
