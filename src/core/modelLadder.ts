/**
 * The model picker's current models come from the framework, never from a copy in the App (#211).
 *
 * The framework's `resolve-tier --list` names one model per rung (frontier, judgment, scale, fast),
 * and `--launch-model judgment` names what the launcher starts for the rung the plain list leaves to
 * the default. Those ids ARE the current family: when the framework moves to a new model (Fable 5.1
 * to 5.2), the picker follows with no App release. The App keeps its own list only for what the
 * framework does not name (the 1M-context variants, the previous generation) so an operator pinned
 * to one still sees a name. Pure: the caller runs the script and hands its output in.
 */

/** A Claude model id as the picker may offer it. Anything else from the script is ignored. */
const ID = /^claude-[a-z0-9][a-z0-9.-]*(\[1m\])?$/;

/** The name an id is shown under: claude-fable-5-2 → Fable 5.2, claude-opus-5-5[1m] → Opus 5.5 — 1M context. */
export function modelLabel(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?(\[1m\])?$/.exec(id);
  if (!m) return id;
  const family = m[1][0].toUpperCase() + m[1].slice(1);
  return `${family} ${m[2]}${m[3] ? `.${m[3]}` : ''}${m[4] ? ' — 1M context' : ''}`;
}

/**
 * The framework's ladder, strongest first, from `resolve-tier --list` (lines `<rung> <id>`) and the
 * answer of `--launch-model judgment` (null when the framework cannot say). The legacy `mechanical`
 * alias and a rung that inherits the default are skipped; duplicates are dropped; an unreadable
 * answer gives an empty ladder (the App's own list then stands alone, as before).
 */
export function frameworkLadder(listOut: string, judgmentLaunch: string | null): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const add = (id: string | null | undefined) => {
    const v = (id ?? '').trim();
    if (ID.test(v) && !out.some((o) => o.value === v)) out.push({ label: modelLabel(v), value: v });
  };
  for (const line of String(listOut ?? '').split(/\r?\n/)) {
    const m = /^\s*([a-z]+)\s+(.+?)\s*$/.exec(line);   // the value can be "<inherit default>"
    if (!m || m[1] === 'mechanical') continue;
    if (m[1] === 'judgment' && !ID.test(m[2])) { add(judgmentLaunch); continue; }   // "<inherit default>": the launcher's pin
    add(m[2]);
  }
  return out;
}

/* The ladder's families, strongest first (MODEL-ROUTING: frontier → judgment → scale → fast). */
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];
/** `claude-opus-5-5[1m]` → `opus 5-5`: one generation of one family, whatever its context variant. */
function generation(id: string): string | null {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)?)(?:-\d{8})?(\[1m\])?$/.exec(id);
  return m ? `${m[1]} ${m[2]}` : null;
}
function rank(id: string): number {
  const f = FAMILIES.indexOf((generation(id) ?? '').split(' ')[0]);
  return (f < 0 ? FAMILIES.length : f) * 2 + (id.endsWith('[1m]') ? 0 : 1);
}

/**
 * The picker's list. The current models are the framework's, plus every variant of the same generation the App names
 * (Opus 5.5 beside Opus 5.5 — 1M context), ranked as the ladder ranks: family strongest first, the 1M-context variant
 * before the plain one. Then the App's other names (previous generations, and its fallback frontier once the framework
 * names a newer one) in the App's own order. With no framework answer, the App's list as it is.
 */
export function mergeLadder<T extends { label: string; value: string }>(framework: readonly T[], appLadder: readonly T[]): T[] {
  const all: T[] = [];
  for (const m of [...framework, ...appLadder]) if (!all.some((o) => o.value === m.value)) all.push(m);
  const current = new Set(framework.map((m) => generation(m.value)).filter((g): g is string => !!g));
  const isCurrent = (m: T) => current.has(generation(m.value) ?? '');
  const ranked = all.filter(isCurrent).map((m, i) => ({ m, i })).sort((a, b) => rank(a.m.value) - rank(b.m.value) || a.i - b.i).map((x) => x.m);
  return [...ranked, ...all.filter((m) => !isCurrent(m))];
}

/**
 * The cached framework ladder after a refresh. A run that failed (null) or gave nothing readable keeps the previous
 * models, so a timeout never empties a menu that was already showing the current family.
 */
export function ladderAfterRefresh<T extends { label: string; value: string }>(previous: readonly T[], listOut: string | null, judgmentLaunch: string | null): { label: string; value: string }[] {
  if (listOut === null) return [...previous];
  const next = frameworkLadder(listOut, judgmentLaunch);
  return next.length ? next : [...previous];
}
