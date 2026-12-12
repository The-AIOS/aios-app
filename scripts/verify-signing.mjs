#!/usr/bin/env node
// verify-signing.mjs — the verify-BEFORE-publish gate.
//
// Adopted from Block's Buzz release pipeline (github.com/block/buzz, port #3):
// electron-builder
// signs + notarizes, but it will happily publish a build whose signature is
// subtly broken. This asserts the three things that actually matter to a
// non-technical user's first launch, and exits non-zero if any fails — so a
// broken build never reaches a GitHub Release.
//
//   1. codesign --verify --deep --strict  → the signature is valid & complete
//   2. hardened runtime is ON             → notarization prerequisite
//   3. spctl --assess --type execute      → Gatekeeper WILL admit it
//
// Usage:  node scripts/verify-signing.mjs [path/to/AIOS.app]
// With no arg it auto-locates the .app under dist/ (electron-builder output).
// macOS-only (uses codesign/spctl); it is a release tool, not part of the app.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { platform } from 'node:os';
import { bundlesToJudge, findMacBundles } from './macArch.mjs';

if (platform() !== 'darwin') {
  console.error('verify-signing: macOS only (needs codesign/spctl).');
  process.exit(1);
}

function locateApps() {
  const arg = process.argv[2];
  if (arg) return [arg];
  if (!existsSync('dist')) fail(`no dist/ — run electron-builder first`);
  /* A release gate must never CHOOSE which artifact to judge. `candidates[0]` once picked dist/mac/ —
     a stale UNSIGNED x86_64 bundle from an earlier run — while the freshly signed arm64 build sat in
     dist/mac-arm64/, and reported FAILED on a perfectly good release; the mirror case would have
     cleared a broken artifact. So it judges EVERY bundle electron-builder left — a build for Intel
     and Apple silicon legitimately leaves two (dist/mac/ for x64, dist/mac-arm64/) — and refuses only
     when two bundles cover the same architecture, which can only mean one is a leftover. Which
     architecture a bundle is comes from its Mach-O header, never its folder name (#303). */
  const { apps, error } = bundlesToJudge(findMacBundles('dist'));
  if (error) {
    fail(`${error}\n\n   Either pass the one you mean:  node scripts/verify-signing.mjs <path-to-.app>`
      + `\n   or clear the stale ones:        rm -rf dist/mac dist/mac-* && npm run dist`);
  }
  return apps;
}

function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * Combined stdout + stderr, whatever the exit code.
 *
 * `codesign -dv` prints its report to STDERR, and execFileSync returns stdout only — so the
 * hardened-runtime check read an empty string on every SUCCESSFUL codesign and dutifully reported
 * "hardened runtime NOT set". It could only pass when codesign FAILED, because the catch branch
 * was the sole place stderr got read. Latent since the day it was written, and invisible until
 * tonight, because it had never once run against a genuinely signed build: the first real
 * signature in this project's life is what exposed it.
 */
function runBoth(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return (r.stdout || '') + (r.stderr || '');
}

function fail(msg) {
  console.error(`\n❌ verify-signing FAILED: ${msg}\n`);
  process.exit(1);
}

for (const appPath of locateApps()) {
  console.log(`verify-signing: ${appPath}\n`);

  // 1 — signature valid, deep (every nested binary), strict.
  try {
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
    console.log('✓ codesign --verify --deep --strict');
  } catch (e) {
    fail(`codesign --verify: ${e.stderr || e.message}`);
  }

  // 2 — hardened runtime present (the notarization prerequisite). `codesign -dv`
  // prints `flags=0x10000(runtime)` when the hardened runtime is on.
  try {
    const info = runBoth('codesign', ['-dv', '--verbose=4', appPath]);
    if (!/runtime/.test(info)) fail('hardened runtime NOT set (no `runtime` flag) — notarization will be rejected');
    console.log('✓ hardened runtime enabled');
  } catch (e) {
    fail(`hardened-runtime check: ${e.message}`);
  }

  // 3 — Gatekeeper assessment: the real "will a downloaded copy open?" test.
  try {
    run('spctl', ['--assess', '--type', 'execute', '--verbose=2', appPath]);
    console.log('✓ spctl --assess (Gatekeeper accepts)');
  } catch (e) {
    fail(`spctl --assess: ${e.stderr || e.message}\n   (an un-notarized or unsigned app fails here — the Gatekeeper wall a downloaded copy hits.)`);
  }

  /* 4 — the notarization ticket is STAPLED into the app.
     spctl passes without a staple, because Gatekeeper will ask Apple directly when it can reach
     the network — so an unstapled build looks perfect on the machine that built it and fails for
     the operator opening it on a plane, behind a corporate proxy, or during an Apple outage. The
     staple is what makes the verdict offline-durable, and it is a separate step from notarizing.
     Confirmed against Block's Buzz — the closest precedent in our category, and installed on this
     machine: Developer ID Application, hardened runtime, notarized AND stapled. That is the
     complete shape we are aiming at, so it is the shape we verify. */
  try {
    run('xcrun', ['stapler', 'validate', appPath]);
    console.log('✓ notarization ticket stapled (opens offline, first try)');
  } catch (e) {
    fail(`stapler validate: ${e.stderr || e.message}\n   (notarized but NOT stapled — Gatekeeper would have to reach Apple on first launch, so this fails offline.)`);
  }

  /* 5 — the SIGNED artifact can ask for the microphone. Claude Code's voice mode records inside our
     PTYs, and macOS charges that to this app, so under the hardened runtime it needs both halves:
     the audio-input entitlement (without it the request is refused silently, no prompt ever shown)
     and NSMicrophoneUsageDescription in Info.plist (without it the process is killed on first use).
     Read from the artifact, not from build/: this is the gate that sees what electron-builder
     actually signed. */
  try {
    const ents = runBoth('codesign', ['-d', '--entitlements', ':-', appPath]);
    if (!/<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\s*\/>/.test(ents)) {
      fail('signed app lacks com.apple.security.device.audio-input — voice mode in a pane is refused without a prompt');
    }
    // ABSOLUTE path: `defaults read` treats anything else as a preferences DOMAIN name, so the
    // relative dist/… path made it answer "does not exist" for a key that was there (v0.10.1's first
    // release run failed exactly this way; the same app read fine with an absolute path).
    const usage = run('defaults', ['read', resolve(appPath, 'Contents', 'Info.plist'), 'NSMicrophoneUsageDescription']).trim();
    if (!usage) fail('Info.plist has an empty NSMicrophoneUsageDescription');
    console.log('✓ microphone: audio-input entitlement + usage description');
  } catch (e) {
    fail(`microphone check: ${e.stderr || e.message}\n   (no NSMicrophoneUsageDescription in Info.plist — the first recording would kill the process.)`);
  }

  /* 6 — the SIGNED artifact can ask for the Photos library (#215). A tool in a pane that reads Photos
     through PhotoKit is charged to this app, so it needs the photos-library entitlement (without it the
     request is refused silently) and NSPhotoLibraryUsageDescription in Info.plist (without it macOS
     refuses before any prompt). Read from the artifact, as the microphone check is. */
  try {
    const ents = runBoth('codesign', ['-d', '--entitlements', ':-', appPath]);
    if (!/<key>com\.apple\.security\.personal-information\.photos-library<\/key>\s*<true\s*\/>/.test(ents)) {
      fail('signed app lacks com.apple.security.personal-information.photos-library — a Photos read from a pane is refused without a prompt');
    }
    const usage = run('defaults', ['read', resolve(appPath, 'Contents', 'Info.plist'), 'NSPhotoLibraryUsageDescription']).trim();
    if (!usage) fail('Info.plist has an empty NSPhotoLibraryUsageDescription');
    console.log('✓ photos: photos-library entitlement + usage description');
  } catch (e) {
    fail(`photos check: ${e.stderr || e.message}\n   (no NSPhotoLibraryUsageDescription in Info.plist — macOS refuses a Photos read before any prompt.)`);
  }

  console.log(`\n✓ ${appPath} — every check passed\n`);
}

console.log('\n✅ verify-signing PASSED — safe to publish.\n');
