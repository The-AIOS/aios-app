/**
 * What older builds left in the Windows temp folder (#195). Until then the App wrote report snapshots
 * (`aios-report-*.txt`) and Setup's scripts (`aios-setup\`) straight into %TEMP%; they now live under ~/.aios/run,
 * where sweepReportSnapshots and the setup step keep them. This removes the old ones once they are a day old, by
 * their exact names, and touches nothing else in the temp folder. Not a symlink, not a file where a folder is expected.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export function sweepLegacyWindowsTemp(opts: { tmp?: string; platform?: NodeJS.Platform; now?: number; maxAgeMs?: number } = {}): number {
  if ((opts.platform ?? process.platform) !== 'win32') return 0;
  const base = opts.tmp ?? os.tmpdir();
  const now = opts.now ?? Date.now();
  const maxAge = opts.maxAgeMs ?? 24 * 60 * 60 * 1000;
  let names: string[] = [];
  try { names = fs.readdirSync(base); } catch { return 0; }
  let removed = 0;
  for (const n of names) {
    const report = /^aios-report-.*\.txt$/.test(n);
    const setup = n === 'aios-setup';
    if (!report && !setup) continue;
    const p = path.join(base, n);
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink() || (report && !st.isFile()) || (setup && !st.isDirectory())) continue;
      if (now - st.mtimeMs <= maxAge) continue;
      if (report) fs.unlinkSync(p); else fs.rmSync(p, { recursive: true, force: true });
      removed++;
    } catch { /* gone, or not ours to remove */ }
  }
  return removed;
}
