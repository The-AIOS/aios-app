/**
 * The all-or-nothing release gate (operator's decision, 0.11.0).
 *
 * The old order: macOS created the Release PUBLIC, then Linux and Windows attached to it. A Mac
 * failure could never ship without Mac, but the reverse was open — Mac publishes, Linux or Windows
 * then fails, and the release is live with only Mac's feed, so every Windows/Linux updater fails
 * against the newest release until someone repairs it by hand.
 *
 * Now macOS creates it as a DRAFT (electron-updater ignores drafts, so nobody sees it), every lane
 * attaches to the draft, and each lane ends by asking this function whether the set is complete.
 * The lane that completes it checks every feed and leaves it a draft for the hand check; it is published
 * only by a gate run with --publish (#342, gateMode below). A missing manifest is not a failure here —
 * another lane may still be running — it simply leaves the draft a draft. Pure.
 */
import { createHash } from 'crypto';

export const REQUIRED_MANIFESTS = ['latest-mac.yml', 'latest.yml', 'latest-linux.yml'] as const;

export type GateDecision =
  | { do: 'publish' }
  | { do: 'wait'; missing: string[] }
  | { do: 'already-public' };

export function gateDecision(release: { isDraft: boolean; assets: string[] }): GateDecision {
  if (!release.isDraft) return { do: 'already-public' };
  const have = new Set(release.assets);
  const missing = REQUIRED_MANIFESTS.filter((m) => !have.has(m));
  return missing.length ? { do: 'wait', missing } : { do: 'publish' };
}

/**
 * #194: two lanes can reach the gate in the same second. The one that loses the race reads the release while the other
 * is publishing it, gets "not found" or a failed feed check, and used to fail its run on a good release. So when a
 * lane's read or check fails, it reads again: a release that is now PUBLIC with every manifest attached was published
 * by the other lane, and that is success. Anything else is still a failure. Pure: the caller does the reading.
 */
export function publishedByAnotherLane(release: { isDraft: boolean; assets: string[] } | null): boolean {
  if (!release || release.isDraft) return false;
  const have = new Set(release.assets);
  return REQUIRED_MANIFESTS.every((m) => have.has(m));
}

/**
 * How the gate publishes a tag (#259's beta). A release tag (`v0.18.1`) goes public as the LATEST
 * release, which is the one electron-updater's stable feed reads (`releases/latest`). A pre-release
 * tag (`v0.18.2-beta.1`) goes public as a PRE-RELEASE and is never marked latest, so no stable install
 * is offered it; only a machine where it is installed by hand runs it. Any other shape is refused:
 * the gate never guesses which of the two a tag is.
 */
export function publishArgs(tag: string): string[] | null {
  if (/^v\d+\.\d+\.\d+$/.test(tag)) return ['release', 'edit', tag, '--draft=false', '--latest'];
  if (/^v\d+\.\d+\.\d+-beta\.\d+$/.test(tag)) return ['release', 'edit', tag, '--draft=false', '--prerelease', '--latest=false'];   // only -beta.N, as the refusal says
  return null;
}

/**
 * #342: the hold for the hand check. A release lane that completes the set no longer publishes: the release stays a
 * DRAFT with every file attached and every feed checked, and the gate says it is ready. It goes public only when the
 * gate is run with `--publish`, which only `.github/workflows/release-publish.yml` does: a run someone starts by hand
 * after the hand check, in the `release` environment, so it waits for the owner's approval. Holding is the default,
 * so a gate run without the flag (every lane, or a hand run) can never publish. The flag must be exactly `--publish`.
 */
export type GateMode = 'hold' | 'publish';

export function gateMode(argv: readonly string[]): GateMode {
  return argv.includes('--publish') ? 'publish' : 'hold';
}

/**
 * #342: publish what was checked. Files on a draft can be replaced (a lane re-run uploads with --clobber), so the hand
 * check is tied to the exact files it saw by one pin: the sha256 of every asset's `name digest` line, sorted. The lane
 * that completes the set prints it with each file's digest; the hand check records it; the publish run is given it and
 * refuses unless the draft still gives the same pin. Any asset without a sha256 digest gives no pin, so nothing can be
 * published from it.
 */
export interface PinAsset { name: string; digest?: string | null }

export function assetPin(assets: readonly PinAsset[]): string | null {
  if (!assets.length) return null;
  const lines: string[] = [];
  for (const a of assets) {
    if (!a.digest || !/^sha256:[0-9a-f]{64}$/.test(a.digest) || !a.name || /[\s]/.test(a.name)) return null;
    lines.push(`${a.name} ${a.digest}`);
  }
  lines.sort();
  return createHash('sha256').update(lines.join('\n') + '\n').digest('hex');
}

/** The pin a publish run was given: the value after `--pin`, exactly 64 lowercase hex characters, or null. */
export function pinFrom(argv: readonly string[]): string | null {
  const i = argv.indexOf('--pin');
  const v = i !== -1 ? argv[i + 1] : undefined;
  return v && /^[0-9a-f]{64}$/.test(v) ? v : null;
}

/**
 * #342: fail closed. A workflow that names an environment that does not exist gets one created with no protection, and
 * its job runs straight through. So a publish run first reads the `release` environment and goes on only when it
 * requires at least one reviewer. An unreadable answer, or any other shape, is a refusal.
 */
export const PUBLISH_ENVIRONMENT = 'release';

export function hasRequiredReviewer(environment: unknown): boolean {
  const rules = (environment as { protection_rules?: unknown } | null)?.protection_rules;
  if (!Array.isArray(rules)) return false;
  return rules.some((r) => !!r && (r as { type?: unknown }).type === 'required_reviewers'
    && Array.isArray((r as { reviewers?: unknown }).reviewers) && (r as { reviewers: unknown[] }).reviewers.length > 0);
}
