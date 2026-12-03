/**
 * The release audit gate (Shipment 02): High or above in what the App ships stops a release.
 *
 * `npm audit --omit=dev` covers the runtime tree, but Electron is a devDependency here, so it never sees the runtime every
 * window runs on. Measured on the 0.18.0 lockfile: both halves fail there. The first for js-yaml 4.2.0, which the registry rates
 * high (cleared by the override); only the second names Electron 42.4.0's advisories, which the first cannot see.
 * So scripts/audit-shipped.mjs reads the full audit and fails on Electron itself; its decision is src/core/auditGate.ts.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { shippedDevFindings, SHIPPED_DEV_PACKAGES } from '../core/auditGate';

test('Electron at high or critical stops the release, each advisory named', () => {
  const audit = { vulnerabilities: { electron: { severity: 'high', via: [{ title: 'advisory one' }, { title: 'advisory two' }] } } };
  assert.deepEqual(shippedDevFindings(audit), ['electron (high): advisory one', 'electron (high): advisory two']);
  assert.equal(shippedDevFindings({ vulnerabilities: { electron: { severity: 'critical', via: [] } } }).length, 1, 'critical, even with no title');
});

test('Electron at moderate or low, or not listed, passes; the build tools are not this gate\'s business', () => {
  assert.deepEqual(shippedDevFindings({ vulnerabilities: { electron: { severity: 'moderate', via: [{ title: 'x' }] } } }), []);
  assert.deepEqual(shippedDevFindings({ vulnerabilities: { tar: { severity: 'critical', via: [{ title: 'x' }] } } }), []);
  assert.deepEqual(shippedDevFindings({}), []);
  assert.deepEqual([...SHIPPED_DEV_PACKAGES], ['electron']);
});

test('Electron is a devDependency, pinned exactly on major 42: the reason the second half of the gate exists', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.ok(pkg.devDependencies.electron && !pkg.dependencies?.electron, 'if Electron moves to dependencies, --omit=dev covers it and this half can go');
  assert.match(pkg.devDependencies.electron, /^42\.\d+\.\d+$/, 'an exact 42.x: a new major is not a patch');
  const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
  assert.equal(lock.packages['node_modules/electron'].version, pkg.devDependencies.electron, 'the lockfile holds the same exact version');
});

test('every release lane runs both halves of the gate after its tests and before it builds anything', () => {
  for (const [file, build] of [
    ['.github/workflows/release.yml', 'npx electron-builder --mac'],
    ['.github/workflows/release-windows.yml', 'npm run dist:win'],
    ['.github/workflows/release-linux.yml', 'npm run dist:linux'],
  ] as const) {
    const y = fs.readFileSync(file, 'utf8');
    const a = y.indexOf('- run: npm audit --omit=dev --package-lock-only --audit-level=high');
    const b = y.indexOf('- run: node scripts/audit-shipped.mjs');
    assert.ok(a > 0 && b > a, `${file}: both halves, runtime tree first`);
    assert.ok(b < y.indexOf(build), `${file}: before ${build}`);
  }
});

test('the script fails closed: no readable audit means no release', () => {
  const s = fs.readFileSync('scripts/audit-shipped.mjs', 'utf8');
  assert.match(s, /catch \{ fail\('npm audit gave no JSON/);
  assert.match(s, /if \(audit\.error\) fail\(/);
  assert.match(s, /if \(found\.length\) fail\(/);
});
