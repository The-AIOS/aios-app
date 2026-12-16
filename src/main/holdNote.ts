/**
 * Why a held send is waiting, written into its `.holding` file as `_hold`, so a sender who looks at
 * `~/.aios/spawn-inbox/` can see it instead of guessing (a message held for a day said nothing before).
 * Electron-free, so it is tested directly.
 *
 * Moving a `.holding` file out of the inbox is how a sender cancels it, and the send loop honours that by checking the
 * file still exists before it types. So this must never bring a moved file back: it rewrites only a file it can still
 * read, through a temporary file renamed over it, and drops the rewrite when the file has gone in the meantime. The
 * temporary name ends in `.tmp`, which no watcher or sweep picks up. Every other field is kept as it was.
 */
import * as fs from 'fs';
import type { HoldWhy } from '../core/turnGate';

export interface HoldNote { why: HoldWhy; text: string; since: number; surface: string }

/** Set (or, with null, remove) the `_hold` field. True when the file was rewritten. */
export function writeHoldNote(heldPath: string, note: HoldNote | null): boolean {
  let body: Record<string, unknown>;
  try { body = JSON.parse(fs.readFileSync(heldPath, 'utf8')) as Record<string, unknown>; } catch { return false; }
  if (note) body._hold = note;
  else if ('_hold' in body) delete body._hold;
  else return false;
  const tmp = `${heldPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n');
    if (!fs.existsSync(heldPath)) { fs.unlinkSync(tmp); return false; }   // cancelled meanwhile: never bring it back
    fs.renameSync(tmp, heldPath);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* never written */ }
    return false;
  }
}
