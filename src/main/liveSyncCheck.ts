/**
 * The disk checks of the Live Preview safety gate's soak (the live sync smoke in main.ts, RFC live-preview § 4): the
 * operator types at the end and in the middle of a note while a writer appends numbered blocks and ticks tasks, and
 * afterwards every typed character and every block must be on disk exactly once, with no line fused with its neighbour.
 * Pure: text in, verdict out, so the verdict itself is tested without Electron.
 */

export const SOAK_TASKS = 12;

/** The soak's note: tasks for the writer to tick, then a middle line (`M:`) and an end line (`E:`) the operator types on. */
export function soakNote(tasks = SOAK_TASKS): string {
  const lines = ['# Soak', ''];
  for (let i = 1; i <= tasks; i++) lines.push(`- [ ] task ${i}`);
  lines.push('', '## Middle', '', 'M:', '', '## End', '', 'E:', '');
  return lines.join('\n');
}

/**
 * The writer's k-th write (k from 1), as an agent makes it on the note as it is on disk: block k appended on lines of its
 * own, and on every third write the first open task ticked as well. `ticked` is that task's number, or null.
 */
export function soakWrite(text: string, k: number): { text: string; ticked: number | null } {
  let out = text;
  let ticked: number | null = null;
  if (k % 3 === 0) {
    const m = /^- \[ \] task (\d+)$/m.exec(out);
    if (m) {
      ticked = Number(m[1]);
      out = out.slice(0, m.index) + `- [x] task ${ticked}` + out.slice(m.index + m[0].length);
    }
  }
  if (out.length && !out.endsWith('\n')) out += '\n';
  return { text: `${out}### Block ${k}\nbody ${k}\n`, ticked };
}

/**
 * What is wrong with `disk` after the soak, or nothing. `typed` is what the operator typed on each line, `blocks` how many
 * blocks the writer appended, `ticked` the tasks it ticked, `start` the note the soak began from.
 * - Every line of the note's own (headings, tasks, the typed lines, each block's two lines) is there exactly once: a typed
 *   character lost, doubled or typed elsewhere leaves its line different from what was typed; a block lost or merged
 *   twice is missing or counted twice; a tick lost leaves its task open.
 * - No other line: two lines run together (`E:abc### Block 3`) are neither of the lines they were.
 * - As many blank lines as the note began with: neither side writes one, so a merge that drops or doubles a line break
 *   between two lines shows here.
 */
export function soakProblems(disk: string, typed: { middle: string; end: string }, blocks: number, ticked: number[], start: string, tasks = SOAK_TASKS): string[] {
  const own = new Set<string>(['# Soak', '## Middle', '## End', `M:${typed.middle}`, `E:${typed.end}`]);
  for (let i = 1; i <= tasks; i++) own.add(`- [${ticked.includes(i) ? 'x' : ' '}] task ${i}`);
  for (let k = 1; k <= blocks; k++) { own.add(`### Block ${k}`); own.add(`body ${k}`); }
  const seen = new Map<string, number>();
  let blank = 0;
  for (const l of disk.split('\n')) {
    if (l === '') { blank++; continue; }
    seen.set(l, (seen.get(l) ?? 0) + 1);
  }
  const problems: string[] = [];
  for (const l of own) {
    const n = seen.get(l) ?? 0;
    if (n !== 1) problems.push(n === 0 ? `missing ${JSON.stringify(l)}` : `${n} times ${JSON.stringify(l)}`);
  }
  for (const l of seen.keys()) if (!own.has(l)) problems.push(`a line that is not the note's own (fused, or typed in the wrong place): ${JSON.stringify(l)}`);
  const startBlank = start.split('\n').filter((l) => l === '').length;
  if (blank !== startBlank) problems.push(`${blank} blank lines where the note had ${startBlank}`);
  return problems;
}
