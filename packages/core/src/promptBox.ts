/**
 * Claude Code's prompt box, read from a terminal's screen: does it hold text that was not sent, and which text (#433)?
 *
 * The screen is an xterm buffer. The App has one on its page (renderer/app.js, `promptBoxAt` and the functions around it; a
 * plain script, which cannot import this module: promptBoxPage.test.ts runs both over the same screens). An editor's terminal
 * shows no screen to its extensions, only what a command writes, so Glass feeds that to a headless xterm and reads this buffer.
 * The types below are the few members used, so this package needs no xterm.
 *
 * Only the LIVE box counts: the rows between its two rules, the first starting with ❯ (or !, its shell mode). The last ❯
 * anywhere could be a stale row above a dialog, read as an empty box.
 *
 * A text too tall for the terminal is drawn in part: the rule above says "↑ 5 more", the one below "↓ 2 more", and a row that
 * is not the first has no ❯ (measured on 2.1.358 at 44x12, 60x20 and 100x15). Such a box is never read as empty: when the part
 * that shows is blank, the text is in the rows that do not.
 */
import type { PromptBox } from './sendGuards';

export interface ScreenCell { getChars(): string; isDim(): number | boolean }
export interface ScreenLine { readonly length: number; translateToString(trimRight?: boolean): string; getCell(x: number, cell?: never): ScreenCell | undefined }
export interface ScreenBuffer { readonly length: number; getLine(y: number): ScreenLine | undefined }

/** `text`: what was typed, on one line, without the ❯ and without Claude Code's grey suggestion. '' unless state is 'text'.
 *  `cut`: the terminal is too small for all of it, and `text` is the part that shows. */
export interface PromptBoxRead { state: PromptBox; text: string; cut?: true }

const NO_BOX: PromptBoxRead = { state: 'unknown', text: '' };
const BOTTOM = /^─{10,}\s*$|^─{3,} ↓ \d+ more\b/, CUT_ABOVE = /^─{3,} .*↑ \d+ more\b/, CUT_BELOW = /↓ \d+ more\b/;

/**
 * `rows`: the terminal's height; the box is looked for in that many rows from the end, 40 at least.
 * Only grey text counts as a suggestion. The App also knows the keys pressed, and so can tell a suggestion that lost its grey
 * (#382) from a draft whose caret was moved back to its start; here that text counts as typed, and a message waits.
 */
export function readPromptBox(b: ScreenBuffer, rows: number): PromptBoxRead {
  const row = (y: number): string => b.getLine(y)?.translateToString(true) ?? '';
  const least = Math.max(0, b.length - Math.max(40, rows || 0));
  let bottom = -1;
  for (let y = b.length - 1; y >= least; y--) if (BOTTOM.test(row(y))) { bottom = y; break; }
  if (bottom < 1) return NO_BOX;
  let top = bottom - 1;
  while (top > least && !/^─{3,}/.test(row(top - 1))) top--;   // a long text makes a tall box
  const first = row(top), above = top > least && CUT_ABOVE.test(row(top - 1)), cut = above || CUT_BELOW.test(row(bottom));
  const shell = !above && /^!/.test(first);
  if (!above && !shell && !/^❯/.test(first)) return NO_BOX;
  const typed: string[] = [];
  let grey = false;
  for (let y = top; y < bottom; y++) {
    const line = b.getLine(y);
    let s = '';
    for (let x = y === top && !above ? 2 : 0; line && x < line.length; x++) {
      const c = line.getCell(x);
      const ch = c?.getChars() || ' ', dim = !!c?.isDim();
      if (dim && ch.trim()) grey = true;
      s += dim ? ' ' : ch;
    }
    typed.push(s.replace(/\s+$/, '').replace(/^ {2}/, ''));
  }
  const text = typed.join(' ').replace(/\s+/g, ' ').trim();
  if (shell || text || (cut && !grey)) return { state: 'text', text, ...(cut ? { cut } : {}) };
  return cut ? NO_BOX : { state: 'empty', text: '' };   // grey alone, in a part: not known
}

/**
 * Is what the box shows the message a surface typed there, whole and unsent (its Enter was lost)? Then it needs its Enter, not a
 * second copy. Compared without spaces, because the box wraps a long line.
 *
 * Over 800 characters Claude Code draws "[Pasted text #1]" (or "#1 +5 lines") in place of the text, with whatever arrived after
 * that read behind it: "[Pasted text #2]ND" (measured, 2.1.358). A label says nothing about whose text it is, so it counts only
 * when the rest fits and `untouched`: the surface knows that nobody else changed the box since it typed. The same goes for a box
 * that shows only a part (`cut`): after typing it shows the end, so that has to be the message's end.
 */
export function boxHoldsMessage(box: string, message: string, untouched: boolean, cut = false): boolean {
  const seen = box.replace(/\s+/g, ''), sent = message.replace(/\s+/g, '');
  if (!sent) return false;
  if (cut) return untouched && !!seen && sent.endsWith(seen);
  if (seen === sent) return true;
  const shown = seen.split(/\[Pastedtext#\d+(?:\+\d+lines?)?\]/);
  if (shown.length < 2 || sent.length < 400 || !untouched) return false;
  /* The pieces shown, in order, each label standing for one character or more. Leftmost first is enough, and stays quick. */
  const last = shown.pop() as string, head = shown.shift() as string;
  if (!sent.startsWith(head)) return false;
  let at = head.length;
  for (const piece of shown) { const i = sent.indexOf(piece, at + 1); if (i < 0) return false; at = i + piece.length; }
  return sent.length - last.length > at && sent.endsWith(last);
}
