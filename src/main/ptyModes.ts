/**
 * The terminal modes a program turned on, followed from its output, so a terminal mounted again on the
 * same pty (a page that came back after its process died, main/viewRecovery.ts) starts in them.
 *
 * A full-screen program sets these ONCE, at start: the alternate screen, mouse reporting, bracketed
 * paste, focus events. The new terminal sees only the last few KB of output (ptyTails), which almost
 * never includes that start. Without them, a Claude session's tab comes back drawing into the normal
 * buffer, the wheel stops scrolling it, and — the one that loses work — a multi-line paste is no longer
 * bracketed, so each line is submitted on its own.
 *
 * Only DEC private modes (`ESC [ ? n h` / `ESC [ ? n l`) on a short list are followed: the ones a
 * terminal keeps as state and a program does not repeat. Pure, and cheap enough to run on every chunk.
 */

/** The modes followed, in the order they are replayed: the screen first, so what follows lands in it. */
export const FOLLOWED_MODES = [1049, 1047, 47, 1, 25, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 2004] as const;
const FOLLOWED = new Set<number>(FOLLOWED_MODES);

export class ModeTracker {
  private state = new Map<number, boolean>();
  /* A sequence can be split across two chunks; the end of the last one is kept and read with the next. */
  private carry = '';

  push(data: string): void {
    const text = this.carry + data;
    const re = /\x1b\[\?([\d;]+)([hl])/g;
    let m: RegExpExecArray | null;
    let consumed = 0;
    while ((m = re.exec(text)) !== null) {
      const on = m[2] === 'h';
      for (const n of m[1].split(';').map(Number)) if (FOLLOWED.has(n)) this.state.set(n, on);
      consumed = re.lastIndex;
    }
    /* Keep only what could still be the START of a sequence: from the last ESC, if it is near the end and unfinished. */
    const tail = text.slice(consumed);
    const esc = tail.lastIndexOf('\x1b');
    this.carry = esc >= 0 && tail.length - esc < 32 && !/[hl]/.test(tail.slice(esc + 3)) ? tail.slice(esc) : '';
  }

  /** The escape sequence that puts a fresh terminal in the modes this program turned on. '' when none. */
  replay(): string {
    return FOLLOWED_MODES.filter((n) => this.state.get(n) === true).map((n) => `\x1b[?${n}h`).join('');
  }
}
