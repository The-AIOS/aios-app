/**
 * Saving a note that may have changed on disk since the editor read it (#159).
 *
 * The viewer used to write its copy back unconditionally. Agents write to notes constantly (the
 * daily-note ledger, /close-session, /close-day), so a section an agent added while the note was
 * open was silently erased by the next autosave. The rule now: the editor remembers the text it
 * started from (the BASE), and a save is decided against what is on disk NOW:
 *   - disk still equals the base   → write mine;
 *   - disk changed, mine did not   → nothing of mine to write, keep the disk;
 *   - both changed different lines → write the merge of both;
 *   - both changed the same lines  → conflict: write nothing, ask the operator.
 * Never a silent overwrite. Pure (no fs, no Electron) so a test can drive every case.
 */

import { holdable } from './holdable';

export type SaveDecision = { write: string } | { conflict: true; stale?: true };

/** One change from base to another version: base lines [start, end) become `lines`. */
interface Hunk { start: number; end: number; lines: string[] }

/** Above this many cells, the line diff is not attempted and the save is treated as a conflict (ask, never guess). */
const DIFF_CELLS_MAX = 4_000_000;

/**
 * The changes that turn `base` into `other`, as hunks in base coordinates, in order. Null when the
 * files are too different to diff cheaply: the caller must then ask rather than merge.
 */
function hunks(base: string[], other: string[]): Hunk[] | null {
  let pre = 0;
  while (pre < base.length && pre < other.length && base[pre] === other[pre]) pre++;
  let suf = 0;
  while (suf < base.length - pre && suf < other.length - pre && base[base.length - 1 - suf] === other[other.length - 1 - suf]) suf++;
  const a = base.slice(pre, base.length - suf);
  const b = other.slice(pre, other.length - suf);
  if (!a.length && !b.length) return [];
  if (!a.length || !b.length) return [{ start: pre, end: pre + a.length, lines: b }];
  if (a.length * b.length > DIFF_CELLS_MAX) return null;
  // LCS table over the middle, then walk it into hunks.
  const n = a.length, m = b.length;
  const L: Uint32Array[] = [];
  for (let i = 0; i <= n; i++) L.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: Hunk[] = [];
  let i = 0, j = 0, cur: Hunk | null = null;
  const flush = () => { if (cur) { out.push(cur); cur = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { flush(); i++; j++; continue; }
    if (!cur) cur = { start: pre + i, end: pre + i, lines: [] };
    if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { cur.lines.push(b[j]); j++; }
    else { i++; cur.end = pre + i; }
  }
  flush();
  return out;
}

/** `b` appears in `a` as one unbroken run of lines. */
const holds = (a: string[], b: string[]): boolean => {
  for (let i = 0; i + b.length <= a.length; i++) if (b.every((l, k) => l === a[i + k])) return true;
  return false;
};
const same = (x: Hunk, y: Hunk): boolean => x.start === y.start && x.end === y.end && x.lines.length === y.lines.length && x.lines.every((l, k) => l === y.lines[k]);

/** Two hunks touch the same base lines (or insert at the same point): they cannot both be applied without a choice. */
function clash(x: Hunk, y: Hunk): boolean {
  if (x.start === x.end && y.start === y.end) return false;   // two insertions at one point: both kept, the disk's first
  if (x.start === x.end) return x.start > y.start && x.start < y.end;       // an insertion strictly inside the other's range
  if (y.start === y.end) return y.start > x.start && y.start < x.end;
  return x.start < y.end && y.start < x.end;                                 // overlapping ranges
}

/**
 * Three-way merge by lines. `ok: false` when both sides changed the same lines, unless `prefer` is 'mine': then, on those
 * lines only, mine wins and every other change from both sides is kept ("Keep my changes" in the conflict question).
 */
export function merge3(base: string, mine: string, theirs: string, prefer?: 'mine'): { ok: true; text: string } | { ok: false } {
  if (mine === theirs || theirs === base) return { ok: true, text: mine };
  if (mine === base) return { ok: true, text: theirs };
  const B = base.split('\n');
  const hm = hunks(B, mine.split('\n'));
  const ht = hunks(B, theirs.split('\n'));
  if (!hm || !ht) return prefer === 'mine' ? { ok: true, text: mine } : { ok: false };   // too big to diff: on "keep mine", mine (the disk's version is in the conflict copy)
  const all: Hunk[] = [];
  const mineHunks = hm.map((h) => ({ ...h, lines: [...h.lines] }));
  for (const h of ht) {
    if (mineHunks.some((x) => same(x, h))) continue;   // both sides made the identical change: apply it once (mine, below)
    /* Both inserted at one point and one insertion holds the other (the agent wrote "foo"; the operator, on the reloaded
       text, typed a line above or below it): the larger one already has both, so the shared lines are not written twice. */
    const twin = mineHunks.find((x) => x.start === x.end && h.start === h.end && x.start === h.start);
    if (twin && holds(twin.lines, h.lines)) continue;
    if (twin && holds(h.lines, twin.lines)) { twin.lines = [...h.lines]; continue; }
    if (mineHunks.some((x) => clash(x, h))) { if (prefer === 'mine') continue; return { ok: false }; }
    all.push(h);
  }
  all.push(...mineHunks);
  /* Apply in base order. At one point, an insertion goes before a range that starts there, and when both sides inserted
     there, the disk's lines come first (an agent appended, then the operator's own new line follows): the sort is stable
     and the disk's hunks were pushed first. */
  all.sort((x, y) => x.start - y.start || (x.end - x.start) - (y.end - y.start));
  const out: string[] = [];
  let at = 0;
  for (const h of all) {
    out.push(...B.slice(at, h.start), ...h.lines);
    at = Math.max(at, h.end);
  }
  out.push(...B.slice(at));
  return { ok: true, text: out.join('\n') };
}

/** LF throughout. The editor's textarea speaks LF whatever the file holds, so every comparison is made in LF. */
const lf = (t: string): string => t.replace(/\r\n/g, '\n');
/** The file uses CRLF on every line (a note written on Windows): what is written back keeps it. Mixed or LF: LF. */
const allCrlf = (t: string): boolean => /\r\n/.test(t) && !/(^|[^\r])\n/.test(t);

/**
 * What to write, given the text the editor started from, the editor's text now, and the disk now. Compared and merged in
 * LF; written back in CRLF only when the disk's note is CRLF throughout (a mixed note is saved in LF, as the editor
 * always did). `disk` null means the file is gone or unreadable: the editor's text is written, as before. `prefer:
 * 'mine'` is the operator's answer to a conflict: their lines win where both changed (the viewer first saves the disk's
 * version beside the note, so nothing is lost). `recent` is the viewer's previous save (the text it merged onto and what it
 * wrote): a disk that is a stale rewrite of it is a conflict flagged `stale`, not a merge.
 */
export function decideSave(base: string, mine: string, disk: string | null, prefer?: 'mine', recent?: { before: string; after: string }): SaveDecision {
  if (disk === null) return { write: mine };
  const out = (t: string): string => (allCrlf(disk) ? t.replace(/\n/g, '\r\n') : t);
  const b = lf(base), m = lf(mine), d = lf(disk);
  if (d === b) return { write: out(m) };
  /* The net, for a save made right after the last one (live-preview § 4.5): the disk is a stale rewrite of that last save, so
     merging would drop what it added. Never with `prefer`: that is the operator's answer to a question. */
  if (recent && !prefer && isStaleRewrite(recent.before, recent.after, d)) return { conflict: true, stale: true };
  const r = merge3(b, m, d, prefer);
  return r.ok ? { write: out(r.text) } : { conflict: true };
}

/**
 * decideSave on the disk's bytes as read (fs:saveMerged), with the text it decided on (the bytes decoded once). A disk the
 * editor cannot hold byte for byte (an outside writer added bytes that are not UTF-8, or mixed the line endings, while the
 * note had unsaved changes) is a conflict until the operator answers: merging would decode it, and write U+FFFD over those
 * bytes, or LF over lines nobody here touched (RFC live-preview § 4.2). "Use the version on disk" then shows it read-only;
 * "Keep my changes" (`prefer`) stays the operator's explicit choice, with the disk's bytes copied beside the note first.
 */
export function decideSaveOnDisk(base: string, mine: string, bytes: Uint8Array | null, prefer?: 'mine', recent?: { before: string; after: string }): { decision: SaveDecision; disk: string | null } {
  if (bytes === null) return { decision: decideSave(base, mine, null, prefer, recent), disk: null };
  const disk = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');   // a BOM stays in the text, as fs:read keeps it
  /* Still a stale rewrite when it is: the renderer then asks from the text before the save, so "Keep my changes" keeps the
     saved line the rewrite took back (from the post-save base, the merge would apply that removal). */
  if (!prefer && !holdable(bytes).ok) return { decision: recent && isStaleRewrite(recent.before, recent.after, disk) ? { conflict: true, stale: true } : { conflict: true }, disk };
  return { decision: decideSave(base, mine, disk, prefer, recent), disk };
}

/**
 * The net for a writer that does not check the disk (live-preview § 4.5): it read the note before the operator's save and
 * wrote its stale copy back right after. True when the save added a line (a line inside a `before → saved` hunk) that the
 * disk holds fewer times than the saved text does, whether or not the disk's own change touches the same lines: once the save
 * has landed, the base is the saved text, so a rewrite of the very line the save changed reads as a plain edit of the base
 * and the ordinary conflict question never asks ("Keep mine" merges from `before`, mine winning the clash). Counting
 * occurrences, not membership, so a blank or repeated line the save added is not hidden by copies the disk already has.
 * The save's own echo (the disk equals the saved text) never matches. (A plain "the merge differs from the disk" test is not used: a
 * rewrite that kept the save's line merges with that line doubled only if it also changed a line next to the save's
 * insertion (the one right before or right after it); that is a different change on the same spot, not a stale copy, so it
 * is not flagged.)
 * `before` should be the text the save merged onto. Compared in LF.
 */
export function isStaleRewrite(before: string, saved: string, disk: string): boolean {
  const b = lf(before), s = lf(saved), d = lf(disk);
  const hs = hunks(b.split('\n'), s.split('\n'));
  if (!hs) return false;
  const count = (t: string): Map<string, number> => { const m = new Map<string, number>(); for (const l of t.split('\n')) m.set(l, (m.get(l) ?? 0) + 1); return m; };
  const inSaved = count(s), inDisk = count(d);
  return hs.some((h) => h.lines.some((l) => (inDisk.get(l) ?? 0) < (inSaved.get(l) ?? 0)));
}
