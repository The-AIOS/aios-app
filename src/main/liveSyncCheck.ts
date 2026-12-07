/**
 * The disk checks of the Live Preview safety gate's soak (the live sync smoke in main.ts, RFC live-preview § 4): the
 * operator types at the end and in the middle of a note while a writer appends numbered blocks and ticks tasks, and
 * afterwards every typed character and every block must be on disk exactly once, with no line fused with its neighbour.
 * Pure: text in, verdict out, so the verdict itself is tested without Electron.
 */

export const SOAK_TASKS = 12;

/** The soak's note: tasks for the writer to tick, a middle line (`M:`) the operator types on, and a last line (`E:`) with no
    line break after it, where the operator's first turn at the end types. */
export function soakNote(tasks = SOAK_TASKS): string {
  const lines = ['# Soak', ''];
  for (let i = 1; i <= tasks; i++) lines.push(`- [ ] task ${i}`);
  lines.push('', '## Middle', '', 'M:', '', '## End', '', 'E:');
  return lines.join('\n');
}

/**
 * The writer's k-th write (k from 1), as an agent makes it on the note as it is on disk: block k appended on lines of its
 * own (after a line break, if the note does not end with one), and on every third write task k/3 ticked, by its number, so
 * a tick the App's save took back is never quietly ticked again by a later write. `ticked` is that task's number, or null.
 */
export function soakWrite(text: string, k: number): { text: string; ticked: number | null } {
  let out = text;
  let ticked: number | null = null;
  if (k % 3 === 0) {
    const task = k / 3;
    const m = new RegExp(`^- \\[ \\] task ${task}$`, 'm').exec(out);
    if (m) {
      ticked = task;
      out = out.slice(0, m.index) + `- [x] task ${task}` + out.slice(m.index + m[0].length);
    }
  }
  if (out.length && !out.endsWith('\n')) out += '\n';
  return { text: `${out}### Block ${k}\nbody ${k}\n`, ticked };
}

/** One of the operator's turns at the end of the note: the text of the note's last line when the turn began (empty: the
    note ended with a line break), and what was typed from there. */
export type EndTurn = { startsOn: string; text: string };

/** The lines the turns at the end leave: the first types on `E:`; a later one starts a new line when the note ended with a
    line break, and goes on with the line it began on otherwise. A turn that began on any other line is a problem. */
export function soakEndLines(turns: EndTurn[]): { lines: string[]; problems: string[] } {
  const lines = ['E:'];
  const problems: string[] = [];
  for (const t of turns) {
    if (t.startsOn === '') { lines.push(t.text); continue; }
    if (t.startsOn !== lines[lines.length - 1]) problems.push(`a turn at the end began on ${JSON.stringify(t.startsOn)}, not on a new last line or the operator's own`);
    lines[lines.length - 1] += t.text;
  }
  return { lines, problems };
}

/** The lines of `t` between line breaks, without the empty one a final line break leaves. */
const linesOf = (t: string): string[] => { const l = t.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };

/**
 * What is wrong with `disk` after the soak, or nothing. `typed` is what the operator typed on the middle line and in each
 * turn at the end, `blocks` how many blocks the writer appended, `ticked` the tasks it ticked, `start` the note the soak began
 * from.
 * - Every line of the note's own (headings, tasks, the typed lines, each block's two lines) is there exactly once: a typed
 *   character lost, doubled or typed elsewhere leaves its line different from what was typed; a block lost or merged
 *   twice is missing or counted twice; a tick lost leaves its task open.
 * - No other line: two lines run together (`abc### Block 3`) are neither of the lines they were.
 * - The lines typed at the end in the order they were typed.
 * - As many blank lines as the note began with: neither side writes one, so a merge that drops or doubles a line break
 *   between two lines shows here (a final line break, there or not, is not counted).
 */
export function soakProblems(disk: string, typed: { middle: string; ends: EndTurn[] }, blocks: number, ticked: number[], start: string, tasks = SOAK_TASKS): string[] {
  const end = soakEndLines(typed.ends);
  const problems = [...end.problems];
  const own = new Set<string>(['# Soak', '## Middle', '## End', `M:${typed.middle}`, ...end.lines]);
  for (let i = 1; i <= tasks; i++) own.add(`- [${ticked.includes(i) ? 'x' : ' '}] task ${i}`);
  for (let k = 1; k <= blocks; k++) { own.add(`### Block ${k}`); own.add(`body ${k}`); }
  const lines = linesOf(disk);
  const seen = new Map<string, number>();
  let blank = 0;
  for (const l of lines) {
    if (l === '') { blank++; continue; }
    seen.set(l, (seen.get(l) ?? 0) + 1);
  }
  for (const l of own) {
    const n = seen.get(l) ?? 0;
    if (n !== 1) problems.push(n === 0 ? `missing ${JSON.stringify(l)}` : `${n} times ${JSON.stringify(l)}`);
  }
  for (const l of seen.keys()) if (!own.has(l)) problems.push(`a line that is not the note's own (fused, or typed in the wrong place): ${JSON.stringify(l)}`);
  const at = end.lines.map((l) => lines.indexOf(l));
  if (at.every((i) => i >= 0) && at.some((i, k) => k > 0 && i < at[k - 1])) problems.push('the lines typed at the end are not in the order they were typed');
  const startBlank = linesOf(start).filter((l) => l === '').length;
  if (blank !== startBlank) problems.push(`${blank} blank lines where the note had ${startBlank}`);
  return problems;
}
