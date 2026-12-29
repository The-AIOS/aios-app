/**
 * Reading a session's transcript without ever loading it whole. Electron-free, so it can be
 * tested directly; the command bus uses it to verify sends and the kill guard to read idleSince.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as aios from './aios';
import { turnState, turnEndedSince, type TurnState } from '../core/turnGate';

/** Where a session's transcript lives, or undefined when it does not exist (yet). */
export function transcriptPath(sessionId: string): string | undefined {
  if (!sessionId) return undefined;
  const base = path.join(aios.claudeConfigDir(), 'projects');
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(base); } catch { return undefined; }
  for (const d of dirs) {
    const f = path.join(base, d, `${sessionId}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return undefined;
}

/** A whole-transcript read is refused above this: V8 cannot hold a string past ~512 MB, and reading
 *  hundreds of MB on the main thread stalls the App anyway. Callers treat '' as "nothing to read". */
export const WHOLE_TRANSCRIPT_MAX_BYTES = 400 * 1024 * 1024;

/** Read the target's whole transcript (the kill guard's idleSince); the counting RULE is pure and lives
 *  in core/sendQueue. Sends do NOT use this — they read only what was appended (TranscriptSince). */
export function readTranscript(sessionId: string): string {
  const f = transcriptPath(sessionId);
  if (!f) return '';
  try { if (fs.statSync(f).size > WHOLE_TRANSCRIPT_MAX_BYTES) return ''; return fs.readFileSync(f, 'utf8'); } catch { return ''; }
}

/**
 * VERIFY A SEND BY READING ONLY WHAT WAS APPENDED SINCE IT STARTED.
 *
 * The measured failure: every repeat delivery went to one session whose transcript had grown to
 * 554 MB. The verifier read the WHOLE file into a string; past V8's ~512 MB string limit that read
 * throws, the old catch turned the throw into '' — zero deliveries — and an idle target was then
 * typed the same message every 20 s, three times. So:
 *  · the first read records the file's size, and every later read returns only the bytes after it
 *    (deliveries counted are the ones since this send began, which is what the old `sinceMs` filter
 *    reduced the whole file to anyway);
 *  · a session with no transcript yet is read from its first byte once it has one: Claude Code creates the file with the first
 *    prompt, so the message is in it the first time it is seen (aios-glass#107);
 *  · a read that FAILS (anything but "no file yet") is null — "cannot verify" — and the caller must
 *    never re-type on it: the message was typed once, and a second copy is the bug.
 */
export class TranscriptSince {
  private offsets = new Map<string, number>();
  /** Text appended since this send first looked; '' when there is no file yet; null when unreadable. */
  read(sessionId: string): string | null {
    const f = transcriptPath(sessionId);
    if (!f) { if (!this.offsets.has(sessionId)) this.offsets.set(sessionId, 0); return ''; }
    try {
      const size = fs.statSync(f).size;
      if (!this.offsets.has(sessionId)) this.offsets.set(sessionId, size);
      const from = this.offsets.get(sessionId) as number;
      if (size <= from) return '';
      if (size - from > WHOLE_TRANSCRIPT_MAX_BYTES) return null;   // absurd growth mid-send: cannot verify
      const buf = Buffer.alloc(size - from);
      const fd = fs.openSync(f, 'r');
      try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); }
      return buf.toString('utf8');
    } catch { return null; }
  }
}

/** The folder Claude Code keeps a session's subagent transcripts in (`<session>/subagents`), or undefined. */
export function subagentDir(sessionId: string): string | undefined {
  const f = transcriptPath(sessionId);
  return f ? path.join(f.slice(0, -'.jsonl'.length), 'subagents') : undefined;
}

/** #179: each subagent's `finished` flag and last write, for core/subagentGate. [] when there are none. */
export function subagentStates(sessionId: string): { finished?: unknown; mtimeMs: number }[] {
  const dir = subagentDir(sessionId);
  if (!dir) return [];
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out: { finished?: unknown; mtimeMs: number }[] = [];
  for (const n of names) {
    if (!n.endsWith('.jsonl')) continue;
    const f = path.join(dir, n);
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(f).mtimeMs; } catch { continue; }
    let finished: unknown;
    try { finished = (JSON.parse(fs.readFileSync(f.slice(0, -'.jsonl'.length) + '.meta.json', 'utf8')) as { finished?: unknown }).finished; } catch { /* no meta: judged by its last write */ }
    out.push({ finished, mtimeMs });
  }
  return out;
}

/** #179: what was appended to any of a session's subagent transcripts since this send began.
 *  A subagent file first seen after the start is read from its beginning. */
export class SubagentsSince {
  private offsets: Map<string, number> | null = null;
  read(sessionId: string): string {
    const dir = subagentDir(sessionId);
    let names: string[] = [];
    if (dir) { try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { names = []; } }
    const first = this.offsets === null;
    if (first) this.offsets = new Map();
    const offs = this.offsets as Map<string, number>;
    let out = '';
    for (const n of names) {
      const f = path.join(dir as string, n);
      try {
        const size = fs.statSync(f).size;
        if (!offs.has(f)) offs.set(f, first ? size : 0);
        const from = offs.get(f) as number;
        if (size <= from || size - from > WHOLE_TRANSCRIPT_MAX_BYTES) continue;
        const buf = Buffer.alloc(size - from);
        const fd = fs.openSync(f, 'r');
        try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); }
        out += buf.toString('utf8') + '\n';
      } catch { /* unreadable: nothing from it */ }
    }
    return out;
  }
}

/** How much of a transcript's end `turnStateOf` reads, step by step, until a record decides: a tail of tool output or
 *  request blobs can hold no decisive record, and reading further back costs nothing when the first step decides. */
export const TURN_TAIL_STEPS = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024];
const turnCache = new Map<string, { size: number; mtimeMs: number; state: TurnState }>();

/**
 * Whether the session's main turn is running (core/turnGate turnState), from the END of its transcript only: never
 * the whole file, and not read again until the file changes. 'unknown' when there is no transcript, it cannot be
 * read, or its last TURN_TAIL_STEPS bytes hold nothing decisive; callers treat that as a running turn.
 */
export function turnStateOf(sessionId: string): TurnState {
  const f = transcriptPath(sessionId);
  if (!f) return 'unknown';
  try {
    const st = fs.statSync(f);
    const hit = turnCache.get(f);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.state;
    let state: TurnState = 'unknown';
    for (const want of TURN_TAIL_STEPS) {
      const len = Math.min(want, st.size);
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(f, 'r');
      try { fs.readSync(fd, buf, 0, len, st.size - len); } finally { fs.closeSync(fd); }
      const lines = buf.toString('utf8').split('\n');
      state = turnState(len < st.size ? lines.slice(1) : lines);   // a window that starts mid-file starts mid-line
      if (state !== 'unknown' || len === st.size) break;
    }
    turnCache.set(f, { size: st.size, mtimeMs: st.mtimeMs, state });
    if (turnCache.size > 64) turnCache.delete(turnCache.keys().next().value as string);
    return state;
  } catch { return 'unknown'; }
}

/** #382: whether the session's last turn ended by itself after `since` (core/turnGate turnEndedSince), from the end of its
 *  transcript. false when it cannot be read, or when what is read does not reach back that far. */
export function turnEndedAfter(sessionId: string, since: number): boolean {
  const f = transcriptPath(sessionId);
  if (!f || !(since > 0)) return false;
  try {
    const size = fs.statSync(f).size, len = Math.min(TURN_TAIL_STEPS[TURN_TAIL_STEPS.length - 1], size);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(f, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    const lines = buf.toString('utf8').split('\n');
    return turnEndedSince(len < size ? lines.slice(1) : lines, since, len === size);
  } catch { return false; }
}
