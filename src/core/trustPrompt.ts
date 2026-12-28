/**
 * #182: a session the bus starts can stop on Claude Code's folder-trust question, and nobody sees it.
 *
 * A bus spawn or resume that passes `--add-dir` on a folder Claude Code has not seen raises
 * "Adding a new directory … Is this a directory you created or one you trust?" before the session
 * starts (since Claude Code 2.1.326). The bus opens that tab in the background, so the request looked
 * delivered while the session waited on a question nobody saw: no transcript, no registry entry, no
 * dead letter. A long task no longer causes it on macOS and Linux with a POSIX shell, where the shell
 * reads the task file and the session is granted nothing (core/commandBus TaskTransport). It still can
 * on Windows, in a shell that is not POSIX, for a task too big for one argument, and for a request's
 * own `addDirs`.
 *
 * The App never answers it: trusting a folder is the operator's call (canonical aios#323). It notices
 * the question, marks the tab, tells the operator once, and leaves a dead letter naming why, so the
 * sender knows the work has not started. Trusting ~/.aios/run once covers every later handoff folder.
 * Pure, so the matching can be tested without a terminal.
 */

import { typedShellFor, type TypedShell } from './spawnShell';

/** How long after a bus tab opens it is watched for the question. The question is the first thing it shows. */
export const TRUST_WATCH_MS = 120_000;

/* The wordings Claude Code uses for its folder-trust question: the added-directory form and the
   working-folder form. Matched on whitespace-collapsed plain text, because a TUI breaks lines and
   pads with spaces wherever it likes. */
const TRUST_PATTERNS: readonly RegExp[] = [
  /is this a directory you created or one you trust/i,
  /do you trust the files in this folder/i,
  /yes,? i trust this folder/i,
];

/** The Yes choice under the question (see isTrustPrompt for why it is required, and its two wordings). */
const YES_CHOICE = /\b1\.\s*Yes\b|\bYes,\s*add it\b/i;

/** A terminal stream as plain words: every escape sequence and control character becomes a space,
 *  because a TUI moves the cursor between words instead of printing spaces. */
export function plainForTrust(raw: string): string {
  return String(raw || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, ' ')    // OSC (titles, links)
    .replace(/\x1b\[[0-9;?<>=]*[ -\/]*[@-~]/g, ' ')         // CSI (cursor moves, colours)
    .replace(/\x1b[@-_]/g, ' ')                               // other two-byte escapes
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ');
}

/** Is Claude Code asking whether to trust a folder? `text` is plain (see plainForTrust). */
export function isTrustPrompt(text: string): boolean {
  const flat = String(text || '').replace(/\s+/g, ' ');
  /* The question AND its Yes choice: the shell echoes the command line first, and a task typed
     inline that merely mentions the question must not trip it (review of #182). The choice is
     worded two ways: numbered ("1. Yes"), and the unnumbered "No, exit" / "Yes, add it" that the
     added-directory form shows in Claude Code 2.1.331. Requiring only the numbered one left the
     watch blind to the form a handoff folder actually raises. */
  return TRUST_PATTERNS.some((re) => re.test(flat)) && YES_CHOICE.test(flat);
}

/** A tab worth watching: started with `--add-dir`, which is what raises the question for a new folder. */
export function watchesForTrust(cmd: string | undefined): boolean {
  /* Quoted or not: the bus quotes every argument (`'--add-dir'`), which the first version missed, so it never watched a
     real spawn (caught by the 0.16.0 integration test). */
  return /(^|\s)(['"]?)--add-dir\2(\s|=)/.test(String(cmd || ''));
}

/**
 * The one-time trust line, in the dialect of the shell the App types into. It starts `claude` only when the `cd`
 * succeeded, so a missing or unreachable folder never turns the question into one about the current folder.
 * PowerShell 5.1 has no `&&`, and `if (cd …)` is always false there (Set-Location writes nothing), so it tests `$?`.
 */
export function trustRunLine(shell: TypedShell): string {
  return shell === 'powershell' ? 'cd ~/.aios/run; if ($?) { claude }' : 'cd ~/.aios/run && claude';
}

/** The reason written into the dead letter, which a session reads. The operator's notice is `trust.waiting`. */
export function trustBlockedReason(name: string, shell: TypedShell = typedShellFor(process.platform)): string {
  return `'${name}' is waiting on Claude Code's question about trusting its task folder, so it has not started. `
    + `Answer it in that tab. To stop the question for every later spawn, trust ~/.aios/run once: run \`${trustRunLine(shell)}\`, choose Yes, then /exit.`;
}

/**
 * Has THE session this tab started really started (so its trust dead letter can go)? A registry row with its name, started
 * after the tab opened (not another session of that name), whose transcript was written after the tab opened: a fresh
 * spawn writes its first one only once its first prompt runs, and a resumed session's old transcript does not count
 * until it grows (third review of #182). `transcriptMtime` is undefined when there is none.
 */
export function trustSessionStarted(
  rows: ReadonlyArray<{ name: string; startedAt: number; sessionId: string }>, name: string, spawnedAt: number,
  transcriptMtime: (sessionId: string) => number | undefined,
): boolean {
  return rows.some((r) => {
    if (r.name !== name || !(r.startedAt >= spawnedAt - 5_000)) return false;
    const m = transcriptMtime(r.sessionId);
    return m !== undefined && m >= spawnedAt;
  });
}
