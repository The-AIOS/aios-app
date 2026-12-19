/**
 * #163, step 1: each terminal belongs to the window that opened it. Main records which window (its webContents id) spawned
 * each pty, and the actions that act on a terminal (write, resize, kill, run, record, and reading its output back after a
 * page recovers) are refused for an id main never created or that another window owns. Pure, so the rule is tested as written.
 */
export class PtyOwners {
  private owner = new Map<number, number>();
  private refusedAt = new Map<string, number>();

  claim(pty: number, window: number): void { this.owner.set(pty, window); }
  release(pty: number): void { this.owner.delete(pty); }

  /** True only for a pty id main created, asked about by the window that created it. */
  owns(pty: unknown, window: number): boolean {
    return typeof pty === 'number' && Number.isInteger(pty) && this.owner.get(pty) === window;
  }

  /** The ids a window owns, for reading back its own terminals. */
  ownedBy(window: number): Set<number> {
    return new Set([...this.owner].filter(([, w]) => w === window).map(([p]) => p));
  }

  /** Whether a refusal should be logged: once a minute per action and id, so a stream of keystrokes cannot flood the log. */
  shouldLog(action: string, pty: unknown, now: number): boolean {
    const k = `${action}:${String(pty)}`;
    const last = this.refusedAt.get(k);
    if (last !== undefined && now - last < 60_000) return false;
    this.refusedAt.set(k, now);
    if (this.refusedAt.size > 500) this.refusedAt.clear();
    return true;
  }
}
