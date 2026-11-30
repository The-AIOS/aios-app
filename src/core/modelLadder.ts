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
