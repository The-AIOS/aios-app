/**
 * What the session bus may put into a session: messages, and a short list of commands.
 *
 * A message sent over the session bus is typed as a message, never as a shell command: Claude Code reads a prompt that
 * opens with `!` as one. A prompt that opens with a slash command goes only if it is on the list below, or belongs to a
 * plugin in the operator's AIOS. Any other is refused, and the dead letter says why. This is about bus requests (`send`, a `resume`'s prompt, a `spawn`'s
 * task). What the person at the keyboard types, and the surface's own buttons, are not checked here.
 *
 * The same file, byte for byte, in the AIOS App and in Glass (each repo's test pins its digest), until the shared
 * package carries it.
 */
import * as fs from 'fs';
import * as path from 'path';

/** Built-in commands the bus passes on, as Claude Code spells them. */
export const BUS_COMMANDS: readonly string[] = ['/remote-control', '/model', '/rename', '/compact'];

/** A plugin's command: `/aios:close-session`. One slash, the plugin, a colon, the command. */
const PLUGIN_COMMAND = /^\/([A-Za-z0-9_-]+):[A-Za-z0-9_:-]+$/;

/**
 * The plugins in the framework's `plugins/` folder, by the name in each plugin.json: `plugins/<plugin>`,
 * `plugins/custom/<plugin>` and a mounted company's `plugins/<company>/<plugin>`. A link that leads out of the folder does
 * not count. `aios` is always there, and alone when the folder cannot be read.
 */
export function aiosPlugins(frameworkRoot: string | undefined): string[] {
  const names = new Set(['aios']);
  try {
    const top = fs.realpathSync(path.join(frameworkRoot as string, 'plugins'));
    const add = (dir: string): void => {
      try {
        const manifest = fs.realpathSync(path.join(dir, '.claude-plugin', 'plugin.json'));
        if (!manifest.startsWith(top + path.sep)) return;
        const name = (JSON.parse(fs.readFileSync(manifest, 'utf8')) as { name?: unknown }).name;
        if (typeof name === 'string') names.add(name);
      } catch { /* no plugin here */ }
    };
    const inside = (dir: string): string[] => { try { return fs.readdirSync(dir).map((n) => path.join(dir, n)); } catch { return []; } };
    for (const dir of inside(top)) { add(dir); for (const sub of inside(dir)) add(sub); }
  } catch { /* no framework folder */ }
  return [...names];
}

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

/** Where a `!` or a slash command counts: only where the text opens, or where any of its lines does. */
export interface Where { shell: 'start' | 'line'; command: 'start' | 'line' }

/** The first thing in this text the bus does not pass on. `plugins` is asked only when a plugin's command is met. */
export function refusedIn(text: string | undefined, where: Where, plugins: () => readonly string[]): Refused | undefined {
  const s = text ?? '';
  let known: readonly string[] | undefined;
  for (const m of s.matchAll(/[!/]/g)) {
    const shell = m[0] === '!';
    if (!opensAt(s, m.index, (shell ? where.shell : where.command) === 'line')) continue;
    if (shell) return { kind: 'shell' };
    const word = /[^\s\u0000-\u001f\u007f-\u009f]*/y;
    word.lastIndex = m.index;
    const command = commandIn((word.exec(s) as RegExpExecArray)[0]);
    if (command === undefined || BUS_COMMANDS.includes(command)) continue;
    const plugin = PLUGIN_COMMAND.exec(command)?.[1];
    if (plugin === undefined || !(known ??= plugins()).includes(plugin)) return { kind: 'command', command };
  }
  return undefined;
}

function reasonFor(r: Refused | undefined): string | undefined {
  if (!r) return undefined;
  if (r.kind === 'shell') return 'its text has a line that starts with "!", and a bus message is never typed as a shell command. Start that line with a word and send it again';
  const named = r.command.replace(/[^\x21-\x7e]/g, '?').slice(0, 60);
  return `its text has a line that starts with the command "${named}", and the session bus passes on only ${BUS_COMMANDS.join(', ')} and commands from the plugins in your AIOS, such as /aios:today. Start that line with a word if it is a message, or type the command in the session yourself`;
}

/**
 * Why a message to a running session is refused, or undefined when it may be typed. `written` is the text as its sender
 * wrote it, judged by how it opens. `typed` is what is about to be typed, judged on every line: a long or multi-line
 * message is typed as a line naming the file that holds it.
 */
export function typedTextRefusal(written: string, typed: string, plugins: () => readonly string[]): string | undefined {
  return reasonFor(refusedIn(written, { shell: 'start', command: 'start' }, plugins) ?? refusedIn(typed, { shell: 'line', command: 'line' }, plugins));
}

/**
 * Why a spawn's task or a resume's prompt is refused, or undefined when it may go. It reaches the session whole, as its
 * first prompt, and a brief names commands on lines of its own: a slash command counts only where the text opens.
 */
export function firstPromptRefusal(text: string | undefined, plugins: () => readonly string[]): string | undefined {
  return reasonFor(refusedIn(text, { shell: 'line', command: 'start' }, plugins));
}
