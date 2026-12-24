/**
 * Spawn-inbox contract 4: three optional request fields, decided in ONE place both
 * fulfillers run (shared core, synced into the App). Canonical's spec and its conformance fixture
 * (skills/aios/orchestration-ladder/inbox-contract-4.*) are the authority; this is the decision
 * that fixture tests, so "two implementations of one protocol" is one function and one test.
 *
 *   from     send, resume   the writer's registry name. A CLAIM, never an identity: it informs
 *                           the receiver and authorises nothing. Unusable values are dropped.
 *   effort   spawn, resume  low · medium · high · xhigh · max → `claude --effort <v>`.
 *                           Anything else is dead-lettered NAMING the field and value.
 *   advisor  spawn, resume  accepted, with no effect: Claude Code turns its advisor off on 5 January 2027. Nothing reads the value, so
 *                           no value is refused; the surface notes it in its log.
 * Verbs are unchanged. A contract-3 request decides exactly as before.
 */
import { normalizeVerb, type BusVerb, type BusVerbResult } from './busVerbs';

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = typeof EFFORT_LEVELS[number];

export function cleanFrom(v: unknown): string | undefined {
  return typeof v === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(v) ? v : undefined;
}

export type Contract4 =
  | { accept: true; from?: string; effort?: Effort; advisorIgnored?: true }
  | { accept: false; field: 'effort'; value: string };

/** Validate the three fields for one request. `action` is the already-normalised verb. */
export function contract4Fields(j: Record<string, unknown>, action: BusVerbResult): Contract4 {
  const takesLaunch = action === 'spawn' || action === 'resume';
  const out: Extract<Contract4, { accept: true }> = { accept: true };
  if (action === 'send' || action === 'resume') { const f = cleanFrom(j.from); if (f) out.from = f; }
  if (takesLaunch && j.effort !== undefined) {
    const e = typeof j.effort === 'string' ? j.effort.trim().toLowerCase() : '';
    if (!(EFFORT_LEVELS as readonly string[]).includes(e)) return { accept: false, field: 'effort', value: String(j.effort) };
    out.effort = e as Effort;
  }
  if (takesLaunch && j.advisor !== undefined) out.advisorIgnored = true;
  return out;
}

/** The arguments a contract-4 request ADDS to the claude command line (model already resolved). */
export function contract4LaunchArgs(c: { effort?: string }): string[] {
  return c.effort ? ['--effort', c.effort] : [];
}

export type Contract4Decision =
  | { accept: true; verb: BusVerb; launchArgs: string[]; record?: { to: string; action: string; via: 'surface'; from?: string } }
  | { accept: false; field: string; value: string; reason: string };

/** The whole contract-4 decision for one request — exactly what the conformance fixture tests. */
export function contract4Decide(j: Record<string, unknown>): Contract4Decision {
  const verb = normalizeVerb(j.action);
  if (verb === 'unknown') {
    const v = typeof j.action === 'string' ? j.action.trim() : String(j.action);
    return { accept: false, field: 'action', value: v, reason: `unknown action '${v}'` };
  }
  const f = contract4Fields(j, verb);
  if (!f.accept) return { accept: false, field: f.field, value: f.value, reason: `${f.field} '${f.value}' is not one of: ${EFFORT_LEVELS.join(', ')}` };
  const name = typeof j.name === 'string' ? j.name : '';
  const launchArgs = verb === 'spawn' || verb === 'resume' ? contract4LaunchArgs({ effort: f.effort }) : [];
  /* Nothing is typed into a session by a kill or an open (contract 5), so neither has a delivery record. */
  const record = verb === 'kill' || verb === 'open' ? undefined : { to: name, action: verb, via: 'surface' as const, ...(f.from ? { from: f.from } : {}) };
  return { accept: true, verb, launchArgs, record };
}
