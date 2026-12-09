/**
 * The window's page comes back by itself when its process dies.
 *
 * The page runs in its own process; the terminals run in main (main.ts `ptys`). When the page's
 * process ends — a crash, or a signal from outside (measured: a `pkill` whose options were read as
 * patterns took every Chromium renderer on the machine with it) — the window went blank and nothing
 * brought it back. The sessions kept running in main with no tab to reach them, and the only ways out
 * were quitting (which ends every session) or Reload (which, by design, ends every session too:
 * see the reload rule in main.ts).
 *
 * Now main reloads ONLY the page, marks that reload as a recovery so the reload rule leaves the
 * terminals alone, and the new page mounts a tab on every terminal still running (renderer
 * adoptLivePtys). Bounded, so a page that dies while starting cannot loop forever.
 *
 * The decisions here are pure and tested (viewRecovery.test.ts); the Electron wiring is the thin
 * `installViewRecovery` at the end.
 */
import type { BrowserWindow, RenderProcessGoneDetails } from 'electron';

/** At most this many recoveries inside RECOVERY_WINDOW_MS. A page that dies more often than this is
 *  dying while it starts, and reloading it again only repeats that. */
export const RECOVERY_MAX = 3;
export const RECOVERY_WINDOW_MS = 60_000;
/** The wait before each attempt within the window: the first is near-immediate, the next ones give a
 *  page that died while starting a moment for whatever killed it to pass. */
export const RECOVERY_DELAYS_MS = [500, 2_000, 5_000] as const;

/**
 * A page that stops answering input (Electron's `unresponsive`) for this long is treated as gone.
 *
 * WHY 20 s. Electron reports `unresponsive` only after Chromium's own hang timeout has already passed,
 * so the page has been stuck for that long plus these 20 s before anything happens. A page busy with
 * real work (a large file rendered, a long chat laid out) recovers well within that. A page stuck for
 * that long is not coming back, and the operator's only other ways out end every session.
 *
 * WHY IT ONLY LOGS FOR NOW (UNRESPONSIVE_ACTION = 'log'). On a machine whose load sits at 30-40, a
 * renderer starved of CPU can look hung without being hung, and crashing a page that would have
 * recovered costs the operator its tabs' view state for nothing. Until the hangs this sees in the log
 * are measured on loaded machines, it records them and leaves the page alone. Switching to 'crash'
 * makes it end the page, which then comes back through the same recovery as a crash.
 */
export const UNRESPONSIVE_AFTER_MS = 20_000;
export const UNRESPONSIVE_ACTION: 'log' | 'crash' = 'log';

export type RecoveryStep = { do: 'reload'; attempt: number; delayMs: number } | { do: 'give-up'; recent: number };

/** Should a page that just died be reloaded? `history` holds the times of earlier recoveries; the
 *  caller keeps it (and passes it back) so the decision stays a pure function of its inputs. */
export function recoveryStep(history: readonly number[], now: number): RecoveryStep {
  const recent = history.filter((t) => now - t < RECOVERY_WINDOW_MS).length;
  if (recent >= RECOVERY_MAX) return { do: 'give-up', recent };
  return { do: 'reload', attempt: recent + 1, delayMs: RECOVERY_DELAYS_MS[Math.min(recent, RECOVERY_DELAYS_MS.length - 1)] };
}

/** A process end that is not a failure: the window closing, or the App quitting. Everything else —
 *  crashed, killed, oom, launch-failed, integrity-failure, abnormal-exit — is recovered. */
export function isRecoverable(reason: RenderProcessGoneDetails['reason'] | string, quitting: boolean): boolean {
  return !quitting && reason !== 'clean-exit';
}

export interface RecoveryHooks {
  quitting(): boolean;
  /** Called right before the page reloads, so main can drop what belonged to the old page (the
   *  chat views' watchers) and let the reload rule know this reload must not end the terminals. */
  beforeReload(): void;
  /** No more attempts: tell the operator, who still has every session running. */
  gaveUp(recent: number): void;
  log(msg: string): void;
}

/** Wire it to the main window. Returns `retry()`, which clears the history and tries once more. */
export function installViewRecovery(win: BrowserWindow, hooks: RecoveryHooks): { retry: () => void } {
  const history: number[] = [];
  let pending: ReturnType<typeof setTimeout> | undefined;
  const reload = (): void => {
    pending = undefined;
    if (win.isDestroyed() || hooks.quitting()) return;
    hooks.beforeReload();
    win.webContents.reload();
  };
  win.webContents.on('render-process-gone', (_e, d) => {
    if (!isRecoverable(d.reason, hooks.quitting())) return;
    if (pending) return;   // already coming back
    const step = recoveryStep(history, Date.now());
    if (step.do === 'give-up') {
      hooks.log(`the window's page ended (${d.reason}, exit code ${d.exitCode}) for the ${step.recent + 1}th time in ${RECOVERY_WINDOW_MS / 1000} s; not reloading it again. The terminals are still running`);
      hooks.gaveUp(step.recent);
      return;
    }
    history.push(Date.now());
    hooks.log(`the window's page ended (${d.reason}, exit code ${d.exitCode}); reloading it in ${step.delayMs} ms (attempt ${step.attempt}/${RECOVERY_MAX}), terminals kept`);
    pending = setTimeout(reload, step.delayMs);
  });
  let hung: ReturnType<typeof setTimeout> | undefined;
  win.on('unresponsive', () => {
    if (hung) return;
    hung = setTimeout(() => {
      hung = undefined;
      if (win.isDestroyed()) return;
      if (UNRESPONSIVE_ACTION === 'crash') {
        hooks.log(`the window's page has not answered for ${UNRESPONSIVE_AFTER_MS / 1000} s past Chromium's hang timeout; ending it so it comes back`);
        win.webContents.forcefullyCrashRenderer();
      } else {
        hooks.log(`the window's page has not answered for ${UNRESPONSIVE_AFTER_MS / 1000} s past Chromium's hang timeout (left alone: UNRESPONSIVE_ACTION is 'log')`);
      }
    }, UNRESPONSIVE_AFTER_MS);
  });
  win.on('responsive', () => { if (hung) { clearTimeout(hung); hung = undefined; hooks.log("the window's page answers again"); } });
  return {
    retry: () => { history.length = 0; if (!pending) pending = setTimeout(reload, 0); },
  };
}
