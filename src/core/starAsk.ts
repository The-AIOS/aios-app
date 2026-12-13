/**
 * #200: What's New asks once for a star on the App repo, through the framework's shared check.
 *
 * The check (`hooks/pipeline/aios-star-check`, and its `.ps1` twin on Windows) owns every rule: the tenure, the decline
 * record in `.aios-update`, the link-shown record, fail closed. The App never re-implements any of it. It reads the
 * verdict, shows what the verdict allows, and passes the operator's answer back to the same script.
 *
 * Pure: what the script printed comes in as text, so every verdict is tested without a framework or `gh`.
 */

export type StarVerdict = 'starred' | 'unstarred' | 'declined' | 'link' | 'unknown';
export interface StarAnswer { verdict: StarVerdict; repos: string[]; urls: string[] }

/** What What's New shows: nothing, the star ask, or the links (no `gh` to star with). */
export type StarAsk = { kind: 'none' } | { kind: 'ask'; repos: string[] } | { kind: 'link'; repos: string[]; urls: string[] };

const VERDICTS: readonly StarVerdict[] = ['starred', 'unstarred', 'declined', 'link', 'unknown'];
/** The check's allowlist is The-AIOS's public repos; anything else in its answer is not acted on. */
const REPO = /^The-AIOS\/[A-Za-z0-9._-]+$/;

/**
 * The verdict from `--json` output, or null when there is none to act on: no output (an older framework that does not
 * know `--surface` prints only an error), output that is not the check's JSON, or a repo or link outside the allowlist.
 */
export function parseStarAnswer(out: string | null | undefined): StarAnswer | null {
  const line = String(out ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop();
  if (!line) return null;
  let j: unknown;
  try { j = JSON.parse(line); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const o = j as { verdict?: unknown; repos?: unknown; urls?: unknown };
  if (!VERDICTS.includes(o.verdict as StarVerdict)) return null;
  const verdict = o.verdict as StarVerdict;
  if (!Array.isArray(o.repos) || !o.repos.every((r) => typeof r === 'string' && REPO.test(r))) return null;
  const repos = o.repos as string[];
  if (verdict !== 'link') return { verdict, repos, urls: [] };
  /* Each link is its repo's page, in the same order: nothing else is ever opened. */
  if (!Array.isArray(o.urls) || o.urls.length !== repos.length
    || !o.urls.every((u, i) => u === `https://github.com/${repos[i]}`)) return null;
  return { verdict, repos, urls: o.urls as string[] };
}

/** `unstarred` asks, `link` offers the links; `starred`, `declined`, `unknown` and no answer show nothing. */
export function starAskFor(a: StarAnswer | null): StarAsk {
  if (!a || a.repos.length === 0) return { kind: 'none' };
  if (a.verdict === 'unstarred') return { kind: 'ask', repos: a.repos };
  if (a.verdict === 'link') return { kind: 'link', repos: a.repos, urls: a.urls };
  return { kind: 'none' };
}

/**
 * What `--star` printed (`starred=<repo>`, `failed=<repo>:<why>`), per repo asked. A repo the output does not mention
 * counts as failed: the operator is told only what the script confirmed.
 */
export function parseStarResult(out: string, asked: readonly string[]): { starred: string[]; failed: string[] } {
  const said = new Map<string, boolean>();
  for (const raw of String(out ?? '').split(/\r?\n/)) {
    const l = raw.trim();
    const ok = /^starred=(\S+)$/.exec(l);
    const bad = /^failed=([^:\s]+):/.exec(l);
    if (ok && asked.includes(ok[1])) said.set(ok[1], true);
    else if (bad && asked.includes(bad[1]) && !said.get(bad[1])) said.set(bad[1], false);
  }
  return { starred: asked.filter((r) => said.get(r) === true), failed: asked.filter((r) => said.get(r) !== true) };
}

/** The script and its arguments for each action, per platform: the `.ps1` twin on Windows, bash elsewhere. */
export type StarAction = { check: true } | { star: string } | { decline: true } | { shown: true };
export function starArgs(action: StarAction, platform: NodeJS.Platform): string[] {
  const ps = platform === 'win32';
  if ('check' in action) return ps ? ['-Json', '-Surface', 'app'] : ['--json', '--surface', 'app'];
  if ('star' in action) return ps ? ['-Star', action.star] : ['--star', action.star];
  if ('decline' in action) return ps ? ['-Decline'] : ['--decline'];
  return ps ? ['-Shown'] : ['--shown'];
}
