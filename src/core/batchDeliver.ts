/**
 * #349: a batch of held sends stops at a part whose `deliver` differs from the carrier's.
 *
 * Newer sends from one sender to one session ride the oldest one as one prompt (#266, `batchFor` in
 * @the-aios/surface-core/sendQueue, which returns them in queue order). A carrier with
 * `"deliver": "when-turn-idle"` is typed as soon as the session's turn is idle, its background agents
 * still running; parts that did not ask for that must not ride along, and a part that did ask for it
 * must not wait behind a plain carrier. So the batch ends at the first part whose `deliver` differs,
 * and the rest wait for their own turn, in order. App only: Glass does not read `deliver`. The shared
 * package and the framework's queue case follow with its next release.
 */

/** The batch `batchFor` chose, cut at the first part whose `deliver` is not the carrier's. */
export function batchSameDeliver(
  keys: readonly string[],
  held: readonly { key: string; deliver?: string }[],
  carrierDeliver: string | undefined,
): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const h = held.find((x) => x.key === k);
    if (!h || (h.deliver ?? '') !== (carrierDeliver ?? '')) break;
    out.push(k);
  }
  return out;
}
