/**
 * What the session bus may put into a session: messages, and the AIOS's own commands.
 *
 * A message sent over the session bus is typed as a message, never as a shell command: Claude Code reads a prompt that
 * opens with `!` as one. A prompt that opens with a slash command goes only if the command is on the list below. Any
 * other is refused, and the dead letter says why. This is about bus requests (`send`, a `resume`'s prompt, a `spawn`'s
 * task). What the person at the keyboard types, and the surface's own buttons, are not checked here.
 *
 * The same file, byte for byte, in the AIOS App and in Glass (each repo's test pins its digest), until the shared
 * package carries it.
 */

/** Built-in commands the bus passes on, as Claude Code spells them. */
export const BUS_COMMANDS: readonly string[] = ['/remote-control', '/model', '/rename', '/compact'];

/** A plugin's command: `/aios:close-session`. One slash, the plugin, a colon, the command. */
const PLUGIN_COMMAND = /^\/[A-Za-z0-9_-]+:[A-Za-z0-9_:-]+$/;

/** Skipped before the first character that counts: spaces of any kind, and invisible formatting characters. */
const BLANK = /[\s\p{Cf}]/u;

/** Where a new line of input can begin: any control character (C0, DEL, C1), and Unicode's line and paragraph breaks. */
const BREAK = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Only blanks and breaks stand between the start of the text (or, with `anyLine`, the last break) and position `at`. */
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

/**
 * The slash command this word is, or undefined when it is a file path. A command is one word with no second slash. A
 * second slash makes it a path (`/Users/x/notes.md`, `/Users/x/app.ts:12`), unless a name follows its colon: that is how
 * Claude Code spells a skill that belongs to a folder (`/apps/web:deploy`), which is a command, and not on the list.
 */
function commandIn(word: string): string | undefined {
  if (word === '/') return undefined;
  if (word.indexOf('/', 1) < 0) return word;
  return /:[\p{L}_][^/]*$/u.test(word) ? word : undefined;
}

export type Refused = { kind: 'shell' } | { kind: 'command'; command: string };

/** The first thing in this text the bus does not pass on: at its opening, or at the opening of any of its lines. */
export function refusedIn(text: string | undefined, anyLine: boolean): Refused | undefined {
  const s = text ?? '';
  for (const m of s.matchAll(/[!/]/g)) {
    if (!opensAt(s, m.index, anyLine)) { if (anyLine) continue; return undefined; }   // not any line: only the first one can open the text
    if (m[0] === '!') return { kind: 'shell' };
    const word = /[^\s\u0000-\u001f\u007f-\u009f]*/y;
    word.lastIndex = m.index;
    const command = commandIn((word.exec(s) as RegExpExecArray)[0]);
    if (command !== undefined && !BUS_COMMANDS.includes(command) && !PLUGIN_COMMAND.test(command)) return { kind: 'command', command };
    if (!anyLine) return undefined;
  }
  return undefined;
}

/**
 * Why a bus request is refused, or undefined when it may go. `written` is the text as the sender wrote it, `final` the
 * text the session is about to receive. They differ for a send: a long or multi-line one is typed as a line naming the
 * file that holds it, and that line is what has to be safe.
 */
export function busTextRefusal(written: string | undefined, final: string | undefined = written): string | undefined {
  const r = refusedIn(written, false) ?? refusedIn(final, true);
  if (!r) return undefined;
  if (r.kind === 'shell') return 'its text has a line that starts with "!", and a bus message is never typed as a shell command. Start that line with a word and send it again';
  const named = r.command.replace(/[^\x21-\x7e]/g, '?').slice(0, 60);
  return `its text has a line that starts with the command "${named}", and the session bus passes on only ${BUS_COMMANDS.join(', ')} and plugin commands such as /aios:today. Start that line with a word if it is a message, or type the command in the session yourself`;
}
