/**
 * Can the window's page take a request right now? The bus asks before every step that only the
 * page can perform: typing a `send` into a tab, opening the tab of a spawn or a resume.
 *
 * WHY THE BUS CANNOT JUST SEND AND HOPE. The page runs in its own process, and when that process
 * dies (a crash, or a signal from outside) the window and its webContents stay valid objects:
 * `isDestroyed()` is false and `webContents.send` raises nothing. Every intent sent to it is
 * dropped. Measured on a real fleet: a `send` "typed" three times into a page that no longer existed,
 * and then held for over an hour; a spawn sent to that page would have been logged as done and its
 * request deleted, with no tab and no dead letter.
 *
 * The same holds for a page that is still loading. The bus starts right after the window is created
 * and claims whatever was left in the inbox, before the page has registered its intent handler.
 *
 * So readiness is something the PAGE states, not something main infers. The page says
 * `shell:viewReady` once its script has run to the end, which is after its intent handler exists.
 * Main takes the state back when the page's process ends, when a new page commits (a reload, a
 * recovery) and when the window closes. Nothing here touches Electron, so it is tested directly.
 */

/** How long a request waits for the page before it is handed to a sibling or dead-lettered. The page
 *  normally comes back in seconds or not at all; two minutes is past every real reload and short enough
 *  that a sender hears about it. `AIOS_VIEW_WAIT_MS` overrides it for the end-to-end test only. */
export const VIEW_WAIT_MS = 2 * 60 * 1000;

export function viewWaitMs(env: Record<string, string | undefined> = process.env): number {
  const v = Number(env.AIOS_VIEW_WAIT_MS);
  return Number.isFinite(v) && v > 0 ? v : VIEW_WAIT_MS;
}

export class ViewHealth {
  private ready = false;
  private since: number;
  private why = 'the window has not loaded yet';
  private waiters = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) { this.since = now(); }

  /** The page said it can take intents. Wakes every request waiting for it. */
  markReady(): void {
    this.ready = true;
    this.why = '';
    for (const w of [...this.waiters]) w();
  }

  /** The page can no longer take intents. The clock starts at the FIRST loss: a reload that follows a
   *  crash does not restart it, so the time a request reports is the time the page was really gone. */
  markGone(reason: string): void {
    if (this.ready) this.since = this.now();
    this.ready = false;
    this.why = reason;
  }

  isReady(): boolean { return this.ready; }
  /** Why it is not ready; '' when it is. */
  reason(): string { return this.why; }
  /** When it stopped being ready (epoch ms). Meaningless while ready. */
  goneSince(): number { return this.since; }

  /** Resolves true as soon as the page is ready, false once `maxMs` pass without it. */
  waitReady(maxMs: number): Promise<boolean> {
    if (this.ready) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (ok: boolean): void => {
        this.waiters.delete(onReady);
        if (timer) clearTimeout(timer);
        resolve(ok);
      };
      const onReady = (): void => done(true);
      this.waiters.add(onReady);
      timer = setTimeout(() => done(this.ready), Math.max(0, maxMs));
    });
  }
}

/** The one instance main and the bus share: there is one window that fulfils the inbox. */
export const viewHealth = new ViewHealth();

/** The dead letter's sentence, so a sender reads what happened and that nothing was typed or opened. */
export function viewGoneReason(verb: string, name: string, why: string, goneSince: number, waitedMs: number): string {
  const at = new Date(goneSince).toISOString().slice(11, 19);
  return `${verb} '${name}': the App's window could not take it (${why || 'not ready'}, since ${at} UTC) and did not come back `
    + `within ${Math.round(waitedMs / 1000)} s. Nothing was typed and no tab was opened; send it again once the App's window is back`;
}
