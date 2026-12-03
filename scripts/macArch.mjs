/**
 * macArch — which CPU a packaged macOS bundle is built for, asked of the binary itself.
 *
 * Both packaging gates used to infer the architecture from the FOLDER electron-builder wrote:
 * verify-package skipped a bundle's live smoke unless the folder name contained this machine's
 * `uname -m`, and treated any folder not named mac-arm64 / mac-x64 as "this machine's". But
 * electron-builder writes an x64 build to plain `dist/mac/` (measured, electron-builder 26), so on
 * an Apple-silicon runner the x64 bundle passed for native and its smoke ran under Rosetta, where it
 * is slow enough to trip the smoke's own time ceiling — a red release for a healthy build. The
 * folder name is a convention of one tool version; the Mach-O header is the fact. (#303)
 *
 * Pure helpers plus one IO function, so the decisions are testable without a bundle on disk.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** `lipo -archs` prints the slices space-separated: "x86_64 arm64". */
export function parseLipoArchs(out) {
  return String(out || '').trim().split(/\s+/).filter(Boolean);
}

/** `uname -m` on macOS is "arm64" or "x86_64" — the same spelling lipo uses. */
export function canRunNatively(bundleArchs, hostArch) {
  return bundleArchs.includes(hostArch);
}

/** The slices of a bundle's main executable, read from its Mach-O header. [] when unreadable. */
export function bundleArchs(app) {
  try {
    const plist = path.resolve(app, 'Contents/Info.plist');
    const exe = execFileSync('defaults', ['read', plist, 'CFBundleExecutable'], { encoding: 'utf8' }).trim() || 'AIOS';
    return parseLipoArchs(execFileSync('lipo', ['-archs', path.join(app, 'Contents/MacOS', exe)], { encoding: 'utf8' }));
  } catch { return []; }
}

/**
 * Which bundles a release gate must judge, given what dist/ holds.
 *
 * `found` is [{ app, archs }] for every dist/mac*\/<name>.app. A gate must never CHOOSE among
 * them (a stale bundle once got judged in place of the fresh one), so the answer is "all of them" —
 * except when two bundles cover the same architecture: that can only be a leftover from an earlier
 * build sitting beside the new one, and judging both would let the stale one's verdict stand in for
 * the new one's. That case is refused, naming both, exactly as the old single-bundle rule refused.
 */
export function bundlesToJudge(found) {
  if (!found.length) return { apps: [], error: 'no .app found under dist/mac*/' };
  const unreadable = found.filter((f) => !f.archs.length);
  if (unreadable.length) {
    return { apps: [], error: `cannot read the architecture of: ${unreadable.map((f) => f.app).join(', ')}` };
  }
  const seen = new Map();
  for (const f of found) {
    for (const a of f.archs) {
      if (seen.has(a)) {
        return { apps: [], error: `two bundles under dist/ both contain ${a} — one is a leftover from an earlier build:\n`
          + `     ${seen.get(a)}\n     ${f.app}` };
      }
      seen.set(a, f.app);
    }
  }
  return { apps: found.map((f) => f.app), error: '' };
}

/**
 * The folders node-pty looks in for its native module, in node-pty's own order (lib/utils.js,
 * loadNativeModule: build/Release, build/Debug, then prebuilds/<platform>-<process.arch>). The
 * first one holding pty.node is what a process of that slice loads — so that is the file that has
 * to contain the slice, not whichever prebuild happens to sit beside it.
 */
export function ptyDirsFor(slice) {
  return ['build/Release', 'build/Debug', `prebuilds/darwin-${slice === 'x86_64' ? 'x64' : slice}`];
}

/** Slices of `wanted` that `have` lacks. */
export function missingSlices(wanted, have) {
  return wanted.filter((a) => !have.includes(a));
}

/**
 * Which bundles get a live smoke on this machine, and whether that is enough. A bundle without this
 * machine's slice is skipped (under Rosetta its smoke measures the emulator, not the build) — but a
 * run where EVERY bundle was skipped launched nothing, and must not read as "the shipped artifact
 * launches". That would happen the day build.mac lists only x64 while the release still builds on an
 * Apple-silicon runner. So zero live smokes is an error, not a pass.
 */
export function liveSmokePlan(found, hostArch) {
  const run = found.filter((f) => canRunNatively(f.archs, hostArch)).map((f) => f.app);
  const skip = found.filter((f) => !canRunNatively(f.archs, hostArch)).map((f) => f.app);
  const error = found.length && !run.length
    ? `no bundle under dist/ runs natively on this ${hostArch} machine (${found.map((f) => `${f.app}: ${f.archs.join('+') || 'unreadable'}`).join(', ')}) — `
      + 'nothing was launched, so nothing proves the shipped app starts; build on a runner of that architecture'
    : '';
  return { run, skip, error };
}

/** Every dist/mac*\/<name>.app with its slices. */
export function findMacBundles(dist = 'dist', name = 'AIOS.app') {
  if (!fs.existsSync(dist)) return [];
  return fs.readdirSync(dist)
    .filter((d) => d === 'mac' || d.startsWith('mac-'))
    .map((d) => path.join(dist, d, name))
    .filter((p) => fs.existsSync(p))
    .map((app) => ({ app, archs: bundleArchs(app) }));
}
