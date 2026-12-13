#!/usr/bin/env node
/**
 * release-gate — check the draft Release, and publish it only when told to (#342) and all three platform feeds are attached.
 * Run as the LAST step of every release lane, without --publish: the lane that completes the set says the draft is ready
 * and leaves it a draft for the hand check. `.github/workflows/release-publish.yml` runs it with --publish after the hand
 * check, in the `release` environment. The decisions are src/core/releaseGate.ts (tested); this only reads the Release and acts.
 *
 * Usage: node scripts/release-gate.mjs --tag v0.11.0                          (a lane: check, print the pin, hold)
 *        node scripts/release-gate.mjs --tag v0.11.0 --publish --pin <hex>    (Publish release: after the hand check)
 * Needs `npm run compile` and GH_TOKEN. A publish run goes on only when the `release` environment requires a reviewer
 * and the draft's files still give the pin the hand check recorded.
 * Exit 0 = ready and held, published, already public, or waiting for another lane · 1 = could not read/publish, or refused.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const i = process.argv.indexOf('--tag');
const tag = (i !== -1 && process.argv[i + 1]) || process.env.RELEASE_TAG || '';
if (!tag) { console.error('release-gate: ✗ no tag (--tag or $RELEASE_TAG)'); process.exit(1); }
const { gateDecision, publishedByAnotherLane, publishArgs, gateMode, assetPin, pinFrom, hasRequiredReviewer, PUBLISH_ENVIRONMENT } =
  createRequire(import.meta.url)(path.resolve('out/core/releaseGate.js'));
const mode = gateMode(process.argv.slice(2));
const pin = pinFrom(process.argv.slice(2));
/* A release tag goes public as latest; a pre-release tag (#259's beta) as a pre-release, never latest.
   Refused before anything is read when the tag is neither. */
const publish = publishArgs(tag);
if (!publish) { console.error(`release-gate: ✗ ${tag} is neither a release tag (vX.Y.Z) nor a pre-release tag (vX.Y.Z-beta.N)`); process.exit(1); }

const read = () => JSON.parse(execFileSync('gh', ['release', 'view', tag, '--json', 'isDraft,assets'], { encoding: 'utf8' }));

/* #342, fail closed: a publish run needs the pin from the hand check, and an environment that requires a reviewer. */
if (mode === 'publish') {
  if (!pin) { console.error('release-gate: ✗ a publish run needs --pin <the 64-hex pin the hand check recorded>'); process.exit(1); }
  let env = null;
  try { env = JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/environments/${PUBLISH_ENVIRONMENT}`], { encoding: 'utf8' })); } catch { /* refused below */ }
  if (!hasRequiredReviewer(env)) {
    console.error(`release-gate: ✗ refusing to publish: the "${PUBLISH_ENVIRONMENT}" environment could not be read or requires no reviewer`);
    process.exit(1);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* #194: a failure may be the other lane publishing in the same second. Read again a few times; if the release is now public
   with every manifest, the other lane published it, and this lane succeeded. */
async function failUnlessPublishedElsewhere(message) {
  for (let i = 0; i < 4; i++) {
    await sleep(5000);
    let rel = null;
    try { rel = read(); } catch { /* still not readable */ }
    if (publishedByAnotherLane(rel ? { isDraft: !!rel.isDraft, assets: (rel.assets || []).map((a) => a.name) } : null)) {
      console.log(`release-gate: ${tag} was published by another lane while this one checked — nothing to do`);
      process.exit(0);
    }
  }
  console.error(message); process.exit(1);
}

let rel;
try {
  rel = read();
} catch (e) {
  await failUnlessPublishedElsewhere(`release-gate: ✗ cannot read release ${tag}: ${e.message}`);
}
const d = gateDecision({ isDraft: !!rel.isDraft, assets: (rel.assets || []).map((a) => a.name) });
if (d.do === 'already-public') { console.log(`release-gate: ${tag} is already public — nothing to do`); process.exit(0); }
if (d.do === 'wait') {
  if (mode === 'publish') { console.error(`release-gate: ✗ ${tag} cannot be published: still missing ${d.missing.join(', ')}`); process.exit(1); }
  console.log(`release-gate: ${tag} stays a DRAFT — still missing ${d.missing.join(', ')} (another lane may still be running; nobody's updater sees a draft)`);
  process.exit(0);
}
/* PRESENT IS NOT USABLE (0.11.0 review blocker). A lane can upload its files and THEN fail its own
   "feed is usable" check — and the next lane would see three manifests and publish a release whose
   Windows or Linux feed breaks every updater on that platform. So before anything goes public,
   every platform's feed is checked against the draft with the same rules each lane uses. */
for (const platform of ['darwin', 'win32', 'linux']) {
  try {
    execFileSync('node', ['scripts/assert-release-assets.mjs', '--tag', tag, '--platform', platform], { stdio: 'inherit' });
  } catch {
    await failUnlessPublishedElsewhere(`release-gate: ✗ ${tag} stays a DRAFT — the ${platform} feed on it is not usable; fix and re-run that lane`);
  }
}
/* #342: without --publish the draft is held here, complete and checked, for the hand check, with the pin of its files. */
const seen = (rel.assets || []).map((a) => ({ name: a.name, digest: a.digest }));
if (mode === 'hold') {
  for (const a of seen) console.log(`release-gate:   ${a.digest || '(no digest)'}  ${a.name}`);
  const p = assetPin(seen);
  console.log(`release-gate: ✓ ${tag} is READY and stays a DRAFT for the hand check: all three feeds are attached and usable.`);
  console.log(p ? `release-gate: pin ${p} (give it to "Publish release" after the hand check)`
    : `release-gate: ✗ no pin: a file has no sha256 digest, so this draft cannot be published as it is`);
  process.exit(0);
}
/* #342, publish what was checked: the draft's files, read again now, must give the pin the hand check recorded. */
let now = null;
try { now = read(); } catch { /* refused below */ }
const nowPin = now && now.isDraft ? assetPin((now.assets || []).map((a) => ({ name: a.name, digest: a.digest }))) : null;
if (nowPin !== pin) {
  console.error(`release-gate: ✗ refusing to publish ${tag}: its files changed since the hand check (pin now ${nowPin || 'none'}, recorded ${pin})`);
  process.exit(1);
}
try {
  execFileSync('gh', publish, { stdio: 'inherit' });
} catch {
  await failUnlessPublishedElsewhere(`release-gate: ✗ could not publish ${tag}`);
}
console.log(`release-gate: ✓ ${tag} published — all three platform feeds are attached and usable`);
