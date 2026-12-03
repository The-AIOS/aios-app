#!/usr/bin/env node
/**
 * Sign the App's two PowerShell setup scripts in place, with the certificate that signs AIOS.exe (#265).
 *
 * Run by the certificate's owner, on their own machine, whenever either script's content changes; then commit the
 * signed files. The release lane never signs them: it only asks Windows that both carry our signature
 * (.github/workflows/release-windows.yml, "The setup scripts carry our signature"), and so does every PR's Windows CI.
 *
 *   CODE_SIGN_TOOL_DIR=/path/to/unzipped/CodeSignTool \
 *   ES_USERNAME=… ES_PASSWORD=… ES_CREDENTIAL_ID=… ES_TOTP_SECRET=… \
 *   node scripts/sign-setup-scripts.mjs
 *
 * CodeSignTool is SSL.com's (eSigner); it runs on macOS, Linux and Windows with Java 11 or later on PATH (or the JDK
 * bundled in its Windows zip). The credentials are read from the environment and handed to it as separate arguments,
 * never printed. Each signature spends one signing from the eSigner plan: two per run.
 *
 * What it checks itself: each file ends in an Authenticode block after signing, and its content above the block is the
 * content that was asked to be signed. Windows' own verdict comes from the Windows CI lane on the PR.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['scripts/setup/phase1-prerequisites.ps1', 'scripts/setup/install-tool.ps1'];
const REQUIRED = ['ES_USERNAME', 'ES_PASSWORD', 'ES_CREDENTIAL_ID', 'ES_TOTP_SECRET', 'CODE_SIGN_TOOL_DIR'];
const BLOCK = /\r?\n# SIG # Begin signature block\r?\n[\s\S]+\r?\n# SIG # End signature block\s*$/;

const die = (m) => { console.error(`sign-setup-scripts: ${m}`); process.exit(1); };
const missing = REQUIRED.filter((k) => !String(process.env[k] || '').trim());
if (missing.length) die(`set ${missing.join(', ')} (names only are printed, never values)`);

const dir = process.env.CODE_SIGN_TOOL_DIR;
const jar = path.join(dir, 'jar', 'code_sign_tool-1.3.2.jar');
if (!existsSync(jar)) die(`no CodeSignTool jar at ${jar}`);
const bundled = path.join(dir, 'jdk-11.0.2', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
const java = existsSync(bundled) ? bundled : 'java';

/** The content a signature covers: the file without any signature block it already carries. */
const body = (text) => text.replace(BLOCK, '');
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

for (const rel of FILES) {
  const file = path.join(ROOT, rel);
  const before = body(readFileSync(file, 'utf8'));
  try {
    execFileSync(java, ['-jar', jar, 'sign',
      `-username=${process.env.ES_USERNAME}`, `-password=${process.env.ES_PASSWORD}`,
      `-credential_id=${process.env.ES_CREDENTIAL_ID}`, `-totp_secret=${process.env.ES_TOTP_SECRET}`,
      `-input_file_path=${file}`, '-override=true'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    die(`CodeSignTool failed on ${rel} (exit ${e && e.status}); nothing about the credentials is printed`);
  }
  const after = readFileSync(file, 'utf8');
  if (!BLOCK.test(after)) die(`${rel} has no signature block after signing: do not commit it`);
  const same = (t) => t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trimEnd();   // a BOM or CRLF the signer adds is not a content change
  if (same(body(after)) !== same(before)) die(`${rel}: the content above the signature changed while signing: do not commit it`);
  console.log(`signed ${rel} (content ${sha(before)})`);
}
console.log('Commit both files as they are now (.gitattributes keeps their bytes); the Windows CI asks Windows on the PR.');
