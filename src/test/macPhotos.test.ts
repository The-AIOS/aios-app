/**
 * #215: a tool run in an App pane can ask for the Photos library once. macOS charges a pane's PhotoKit
 * access to this app; without the photos-library entitlement and NSPhotoLibraryUsageDescription, the
 * read failed at once with no prompt (osxphotos --use-photokit on 0.17.1). Same shape as the microphone.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const mac = pkg.build?.mac ?? {};
function grantedKeys(file: string): Set<string> {
  const xml = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const keys = new Set<string>();
  for (const m of xml.matchAll(/<key>([^<]+)<\/key>\s*<true\s*\/>/g)) keys.add(m[1].trim());
  return keys;
}

test('the main app is entitled to ask for the Photos library', () => {
  const granted = grantedKeys(mac.entitlements);
  assert.ok(granted.has('com.apple.security.cs.allow-jit'), 'parser control: allow-jit must be seen');
  assert.ok(granted.has('com.apple.security.personal-information.photos-library'));
});

test('Info.plist carries a non-empty Photos usage string, or macOS refuses before any prompt', () => {
  const s = mac.extendInfo?.NSPhotoLibraryUsageDescription;
  assert.equal(typeof s, 'string');
  assert.ok(s.trim().length > 20, 'says what it is for');
});

test('the signed artifact is checked for both, as the microphone is', () => {
  const v = fs.readFileSync('scripts/verify-signing.mjs', 'utf8');
  assert.match(v, /personal-information\\\.photos-library/);
  assert.match(v, /'defaults', \['read', resolve\(appPath, 'Contents', 'Info\.plist'\), 'NSPhotoLibraryUsageDescription'\]/);
});

test('no comment in the entitlements file contains "--": codesign rejects the whole file, plutil does not', () => {
  /* Measured while adding this entitlement: a comment quoting a CLI flag made `codesign --entitlements`
     fail with "AMFIUnserializeXML: syntax error" (XML forbids -- inside a comment), while plutil -lint
     said OK. A release would have failed to sign. */
  const xml = fs.readFileSync(mac.entitlements, 'utf8');
  for (const c of xml.matchAll(/<!--([\s\S]*?)-->/g)) assert.ok(!c[1].includes('--'), 'a "--" inside a comment');
});
