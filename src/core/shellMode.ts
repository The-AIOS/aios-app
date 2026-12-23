/**
 * A message sent over the session bus always arrives as a message, never as a shell command.
 *
 * Claude Code reads a prompt that opens with `!` as a shell command. That is for the person at the keyboard: what they
 * type is not checked here. A bus request (`send`, a `resume`'s prompt, a `spawn`'s task) is refused instead, and the
 * dead letter says why.
 *
 * The same file, byte for byte, in the AIOS App and in Glass (each repo's test pins its digest), until the shared
 * package carries it.
 */

/** Skipped before the `!`: spaces of any kind, and invisible formatting characters (a BOM, a zero-width space). */
const BLANK = /[\s\p{Cf}]/u;

/** Where a new line of input can begin: any control character (C0, DEL, C1), and Unicode's line and paragraph breaks. */
const BREAK = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Only blanks and breaks stand between the start of the text (or, with `anyLine`, the last break) and the `!` at `at`. */
function opensAt(text: string, at: number, anyLine: boolean): boolean {
  let i = at;
  while (i > 0) {
    const pair = i > 1 ? (text.codePointAt(i - 2) as number) : 0;
    const ch = pair > 0xffff ? String.fromCodePoint(pair) : text[i - 1];
    if (BREAK.test(ch)) { if (anyLine) return true; }
    else if (!BLANK.test(ch)) return false;
    i -= ch.length;
  }
  return true;
}

/** Does this text open with `!`, whatever blanks, line breaks or control characters come first? */
export function opensShellMode(text: string | undefined): boolean {
  const at = (text ?? '').indexOf('!');
  return at >= 0 && opensAt(text as string, at, false);
}

/** Does any line of this text open with `!`? A line begins at the start, and after any BREAK character. */
export function hasShellLine(text: string | undefined): boolean {
  const s = text ?? '';
  for (let at = s.indexOf('!'); at >= 0; at = s.indexOf('!', at + 1)) if (opensAt(s, at, true)) return true;
  return false;
}

/**
 * Why a bus request is refused, or undefined when it may go. `written` is the text as the sender wrote it, `final` the
 * text the session is about to receive. They differ for a send: a long or multi-line one is typed as a line naming the
 * file that holds it, and that line is what has to be safe.
 */
export function shellModeRefusal(written: string | undefined, final: string | undefined = written): string | undefined {
  if (!opensShellMode(written) && !hasShellLine(final)) return undefined;
  return 'its text has a line that starts with "!", and a bus message is never typed as a shell command. Start that line with a word and send it again';
}
