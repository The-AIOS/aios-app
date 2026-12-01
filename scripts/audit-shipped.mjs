#!/usr/bin/env node
/**
 * Release gate, second half: fail when a package the App ships but lists as a devDependency (Electron) has an advisory
 * at High or above. The first half, `npm audit --omit=dev --package-lock-only --audit-level=high`, cannot see it.
 * The decision is src/core/auditGate.ts (run `npm run compile` first). Fails closed: no readable audit, no release.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const { shippedDevFindings } = createRequire(import.meta.url)('../out/core/auditGate.js');

const fail = (m) => { console.error('audit-shipped ✗ ' + m); process.exit(1); };
let raw = '';
try {
  raw = execFileSync('npm', ['audit', '--package-lock-only', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
} catch (e) {
  raw = String(e.stdout || '');   // npm audit exits non-zero whenever it lists anything; the JSON is still on stdout
}
let audit;
try { audit = JSON.parse(raw); } catch { fail('npm audit gave no JSON, so nothing was checked; refusing to release unchecked'); }
if (audit.error) fail(`npm audit failed: ${JSON.stringify(audit.error).slice(0, 300)}`);
const found = shippedDevFindings(audit);
if (found.length) fail('High or above in a package the App ships:\n  ' + found.join('\n  '));
console.log('audit-shipped ✓ no High or above in Electron');
