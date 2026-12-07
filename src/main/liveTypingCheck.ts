/**
 * The Live Preview typing budget (the live typing smoke in main.ts): a ~250 KB note with a 20,000-character line and a
 * 300-row table, the three places the operator types in it, and the verdict on what each keystroke cost. Pure: the note's
 * shape and the verdict's arithmetic are tested without Electron.
 */

/** Keystrokes typed at each place, and what each may cost: the median and the 95th percentile, in milliseconds. */
export const TYPING_INSERTS = 200;
export const TYPING_MEDIAN_MS = 8;
export const TYPING_P95_MS = 16;
/** The 20,000-character line is a stress case: on CI's macOS runner its median is ~7.9 ms (p95 ~12.8 ms), so it has its own median budget. */
export const LONG_LINE_MEDIAN_MS = 12;

export const TYPING_NOTE_BYTES = 250_000;
export const LONG_LINE_CHARS = 20_000;
export const TABLE_ROWS = 300;

export type TypingPlace = 'top' | 'long line' | 'table';
export const TYPING_PLACES: TypingPlace[] = ['top', 'long line', 'table'];

/** What one place's keystrokes may cost: the median and the 95th percentile, in milliseconds. */
export function typingBudget(place: TypingPlace): { medianMs: number; p95Ms: number } {
  return { medianMs: place === 'long line' ? LONG_LINE_MEDIAN_MS : TYPING_MEDIAN_MS, p95Ms: TYPING_P95_MS };
}

/** One section of ordinary note: a heading, inline markup, a wikilink, lists, tasks, a quote and a fenced code block. */
function section(k: number): string {
  return [
    `## Section ${k}`,
    '',
    `Paragraph ${k} has **bold text**, _italic text_, ~~struck text~~, \`inline code\`, a [web link](https://example.com/page/${k}) and a [[Note ${k}|wikilink]] in it, then plain words to the end of the line.`,
    '',
    `- a bullet in section ${k}`,
    `  - a nested bullet with **bold** in it`,
    `- [ ] an open task ${k}`,
    `- [x] a done task ${k}`,
    '',
    `1. a numbered item ${k}`,
    `2. another numbered item`,
    '',
    `> a quote in section ${k}`,
    '',
    '```js',
    `const section${k} = ${k};`,
    '```',
    '',
  ].join('\n');
}

/** The long line: words with markup in them, cut to exactly `LONG_LINE_CHARS` characters (cut on a space, then padded). */
function longLine(): string {
  const words: string[] = [];
  for (let i = 0, len = -1; len < LONG_LINE_CHARS; i++) {
    const w = i % 50 === 7 ? `**word${i}**` : i % 50 === 31 ? `[link ${i}](https://example.com/${i})` : i % 50 === 43 ? `\`code${i}\`` : `word${i}`;
    words.push(w);
    len += w.length + 1;
  }
  let line = words.join(' ').slice(0, LONG_LINE_CHARS);
  line = line.slice(0, line.lastIndexOf(' '));
  return line + '.'.repeat(LONG_LINE_CHARS - line.length);
}

/** The table: a header, its delimiter row and `TABLE_ROWS` rows, the first cell of row n reading `row n`. */
function table(): string {
  const rows = ['| Item | Owner | Status | Notes |', '|---|:---:|---:|---|'];
  for (let n = 1; n <= TABLE_ROWS; n++) rows.push(`| row ${n} | owner ${n % 7} | ${n % 3 ? 'open' : 'done'} | a note about row ${n} |`);
  return rows.join('\n');
}

/**
 * The note, and where each place's typing starts (a character offset): `top` at the start of the first line after the
 * frontmatter, `long line` in the middle of the 20,000-character line, `table` at the end of the first cell's text in the
 * table's middle row. Typing at a place's offset `at`, keystroke i (from 1) leaves the caret at `at + i`. Filler sections
 * sit before, between and after the long line and the table, so neither is on screen when the note opens; the note is
 * `TYPING_NOTE_BYTES` long, to within half a section.
 */
export function typingNote(): { text: string; at: Record<TypingPlace, number> } {
  const head = ['---', 'title: Typing budget', 'tags: [smoke, typing]', '---', ''].join('\n');
  const tbl = table();
  const parts: string[] = [];
  let len = 0, k = 1;
  const add = (...xs: string[]): number => { const at = len; for (const x of xs) { parts.push(x); len += x.length; } return at; };
  const fill = (upto: number): void => { while (len < upto) add(section(k++)); };
  add(head, 'The first line of the note, where the operator types at the top.\n\n# Typing budget\n\n');
  fill(80_000);
  add('## The long line\n\n');
  const longAt = add(longLine(), '\n\n');
  fill(150_000);
  add('## The table\n\n');
  const tableAt = add(tbl, '\n\n');
  const last = 'The last line of the note.\n';
  fill(TYPING_NOTE_BYTES - last.length - section(k).length / 2);
  add(last);
  const cell = `| row ${TABLE_ROWS / 2}`;
  return {
    text: parts.join(''),
    at: {
      top: head.length,
      'long line': longAt + LONG_LINE_CHARS / 2,
      table: tableAt + tbl.indexOf(`\n${cell} |`) + 1 + cell.length,
    },
  };
}

/** The median: the middle value, or the mean of the two middle ones. NaN for none. */
export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The p-th percentile by nearest rank: the smallest value at least p% of the values are at or under. NaN for none. */
export function percentile(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length, Math.max(1, Math.ceil((p / 100) * s.length))) - 1];
}

/** One keystroke's caret, where it was and where it should have been. */
export type CaretMiss = { i: number; head: number; want: number };

/**
 * What is wrong with one place's typing, or nothing: fewer keystrokes timed than typed, a median or 95th percentile over the
 * budget, or a caret that did not land right after the character just typed.
 */
export function typingProblems(place: TypingPlace, ms: number[], misses: CaretMiss[], inserts = TYPING_INSERTS): string[] {
  const out: string[] = [];
  if (ms.length !== inserts) out.push(`${place}: ${ms.length} keystrokes timed of ${inserts}`);
  const med = median(ms), p95 = percentile(ms, 95), budget = typingBudget(place);
  if (!(med <= budget.medianMs)) out.push(`${place}: median ${med.toFixed(2)} ms is over ${budget.medianMs} ms`);
  if (!(p95 <= budget.p95Ms)) out.push(`${place}: p95 ${p95.toFixed(2)} ms is over ${budget.p95Ms} ms`);
  if (misses.length) {
    const m = misses[0];
    out.push(`${place}: the caret was not after the character just typed ${misses.length} time(s), first at keystroke ${m.i} (at ${m.head}, not ${m.want})`);
  }
  return out;
}
