/**
 * The editing lease (RFC live-preview § 4.5): while a note has unsaved changes the App publishes
 * `<id>.json` in the editing folder so agents can wait. The App only writes leases; it never reads
 * one to decide anything. Contract 1: { contract, path (real), pid, until }, until = now + 3 s,
 * rewritten at most once a second. The id is the first 16 hex of SHA-256 of the real path,
 * lowercased first on macOS and Windows (their file systems ignore case).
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
  const key = platform === 'darwin' || platform === 'win32' ? realPath.toLowerCase() : realPath;
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export function isLeaseLive(lease: { pid: number; until: number }, now: number, alive: (pid: number) => boolean): boolean {
  return lease.until > now && alive(lease.pid);
}

const wrote = new Map<string, { dir: string; at: number }>();   // id -> where and when this process last wrote it
let readmeDir = '';

function realOf(absPath: string): string {
  try { return fs.realpathSync.native(absPath); } catch { return absPath; }
}

function ensureReadme(dir: string): void {
  if (readmeDir === dir) return;
  fs.writeFileSync(path.join(dir, 'README.md'),
    `${STAMP}\n\nThe AIOS App writes one lease file here while a note has unsaved changes.\n\n` +
    `Each file is \`<id>.json\` = \`{ "contract": 1, "path": "<real path>", "pid": <App pid>, "until": <epoch ms> }\`.\n` +
    `\`<id>\` is the first 16 hex characters of the SHA-256 of the real path (lowercased first on macOS and Windows).\n` +
    `A lease whose pid is not running, or whose until has passed, is void. Wait, read the note again, then write.\n`);
  readmeDir = dir;
}

export function holdLease(absPath: string, now = Date.now()): void {
  try {
    const dir = leaseDir();
    const real = realOf(absPath);
    const id = leaseId(real);
    const last = wrote.get(id);
    if (last && last.dir === dir && now - last.at < REFRESH_MS) return;
    fs.mkdirSync(dir, { recursive: true });
    ensureReadme(dir);
    const file = path.join(dir, `${id}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ contract: LEASE_CONTRACT, path: real, pid: process.pid, until: now + LEASE_MS }));
    fs.renameSync(tmp, file);
    wrote.set(id, { dir, at: now });
  } catch { /* a lease that cannot be written must never break saving */ }
}

function remove(dir: string, id: string): void {
  try { fs.unlinkSync(path.join(dir, `${id}.json`)); } catch { /* already gone */ }
  wrote.delete(id);
}

export function releaseLease(absPath: string): void {
  try {
    const id = leaseId(realOf(absPath));
    remove(wrote.get(id)?.dir ?? leaseDir(), id);
  } catch { /* never throws */ }
}

export function releaseAll(): void {
  for (const [id, { dir }] of [...wrote]) remove(dir, id);
}
