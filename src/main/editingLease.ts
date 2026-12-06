/**
 * The editing lease (RFC live-preview § 4.5): while a note has unsaved changes the App publishes
 * `<id>.json` in the editing folder so agents can wait. The App only writes leases; it never reads
 * one to decide anything. Contract 1: { contract, path (real), pid, until }, until = now + 3 s,
 * rewritten at most once a second. The id is the first 16 hex of SHA-256 of the real path,
 * normalised to NFC and lowercased first on macOS and Windows (their file systems ignore case
 * and their names may arrive in either Unicode form).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';

export const LEASE_CONTRACT = 1;
export const LEASE_MS = 3000;
export const REFRESH_MS = 1000;
const STAMP = `<!-- aios-editing: contract ${LEASE_CONTRACT} -->`;

export function leaseDir(): string {
  return process.env.AIOS_EDITING_DIR || path.join(os.homedir(), '.aios', 'editing');
}

export function leaseId(realPath: string, platform: NodeJS.Platform = process.platform): string {
  const key = platform === 'darwin' || platform === 'win32' ? realPath.normalize('NFC').toLowerCase() : realPath;
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

const wrote = new Map<string, { dir: string; at: number }>();   // id -> where and when this process last wrote it
/* path as given -> its lease id and that lease's last write: a keystroke inside the second costs a lookup, not a realpath and a hash */
const heldAs = new Map<string, { dir: string; at: number; id: string }>();
let readmeDir = '';

function realOf(absPath: string): string {
  try { return fs.realpathSync.native(absPath); } catch { return absPath; }
}

/** The id of the lease a path is held under: its real path's. */
export function leaseKey(absPath: string): string {
  return leaseId(realOf(absPath));
}

function ensureReadme(dir: string): void {
  if (readmeDir === dir) return;
  fs.writeFileSync(path.join(dir, 'README.md'),
    `${STAMP}\n\nThe AIOS App writes one lease file here while a note has unsaved changes.\n\n` +
    `Each file is \`<id>.json\` = \`{ "contract": 1, "path": "<real path>", "pid": <App pid>, "until": <epoch ms> }\`.\n` +
    `\`<id>\` is the first 16 hex characters of the SHA-256 of the real path (normalised to NFC and lowercased first on macOS and Windows).\n` +
    `A lease whose pid is not running, or whose until has passed, is void. Wait, read the note again, then write.\n`);
  readmeDir = dir;
}

/**
 * Hold or renew the lease on a note (every edit while it is dirty asks). Returns the lease's id, or null when it could not be
 * written. Throttled first, by the path as given, so most keystrokes cost a map lookup; then by id, so two spellings of one
 * note still write it at most once a second.
 */
export function holdLease(absPath: string, now = Date.now()): string | null {
  try {
    const dir = leaseDir();
    const seen = heldAs.get(absPath);
    if (seen && seen.dir === dir && now - seen.at < REFRESH_MS && wrote.has(seen.id)) return seen.id;
    const real = realOf(absPath);
    const id = leaseId(real);
    const last = wrote.get(id);
    if (last && last.dir === dir && now - last.at < REFRESH_MS) { heldAs.set(absPath, { dir, at: last.at, id }); return id; }
    fs.mkdirSync(dir, { recursive: true });
    ensureReadme(dir);
    const file = path.join(dir, `${id}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ contract: LEASE_CONTRACT, path: real, pid: process.pid, until: now + LEASE_MS }));
    fs.renameSync(tmp, file);
    wrote.set(id, { dir, at: now });
    heldAs.set(absPath, { dir, at: now, id });
    return id;
  } catch { return null; /* a lease that cannot be written must never break saving */ }
}

function remove(dir: string, id: string): void {
  try { fs.unlinkSync(path.join(dir, `${id}.json`)); } catch { /* already gone */ }
  wrote.delete(id);
  for (const [p, h] of [...heldAs]) if (h.id === id) heldAs.delete(p);
}

/** Remove the lease with this id, if this process wrote it: someone else's lease is never ours to remove. */
export function releaseLeaseId(id: string): void {
  const mine = wrote.get(id);
  if (mine) remove(mine.dir, id);
}

export function releaseLease(absPath: string): void {
  try { releaseLeaseId(leaseKey(absPath)); } catch { /* never throws */ }
}

/**
 * Which windows hold which leases, and under which spellings of the note's path, so a closed window releases only its own
 * leases, and one note open in two panes under two spellings (a symlink and its target) stays leased while either is dirty.
 * Keyed by lease id (the real path's), so every spelling of one note is one lease.
 */
export function createSenderLeases() {
  const holders = new Map<string, Map<number, Set<string>>>();   // lease id -> sender id -> paths as given
  return {
    hold(senderId: number, id: string, p: string): void {
      let bySender = holders.get(id);
      if (!bySender) holders.set(id, (bySender = new Map()));
      let paths = bySender.get(senderId);
      if (!paths) bySender.set(senderId, (paths = new Set()));
      paths.add(p);
    },
    /** True when nothing holds the lease any more, so its file may go. */
    release(senderId: number, id: string, p: string): boolean {
      const bySender = holders.get(id);
      if (!bySender) return true;
      const paths = bySender.get(senderId);
      if (paths) { paths.delete(p); if (!paths.size) bySender.delete(senderId); }
      if (bySender.size) return false;
      holders.delete(id);
      return true;
    },
    /** A window is gone: the lease ids that only it held. */
    drop(senderId: number): string[] {
      const out: string[] = [];
      for (const [id, bySender] of [...holders]) {
        if (!bySender.delete(senderId)) continue;
        if (!bySender.size) { holders.delete(id); out.push(id); }
      }
      return out;
    },
  };
}

export function releaseAll(): void {
  for (const [id, { dir }] of [...wrote]) remove(dir, id);
}
