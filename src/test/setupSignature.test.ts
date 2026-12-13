/**
 * #265: the App's two PowerShell setup scripts ship signed, and the App runs them only when Windows says the signature
 * is Valid AND carries our thumbprint. Pure rules here, the wiring by source, the shipped files by content, and on
 * Windows the real answer from Get-AuthenticodeSignature.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cp from 'node:child_process';
import {
  SETUP_SIGNER_THUMBPRINT, SIGNED_SETUP_SCRIPTS, SETUP_EXECUTION_POLICY, authenticodeSnippet, parseAuthenticode,
  setupSignatureVerdict, hasSignatureBlock, setupPolicyBlocks,
} from '../core/setupSignature';

const ROOT = path.join(__dirname, '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const OURS = SETUP_SIGNER_THUMBPRINT;

test('the rule: Valid AND our thumbprint, nothing else runs', () => {
  assert.equal(setupSignatureVerdict({ status: 'Valid', thumbprint: OURS }), 'ok');
  assert.equal(setupSignatureVerdict({ status: 'NotSigned', thumbprint: '' }), 'unsigned');
  assert.equal(setupSignatureVerdict({ status: 'HashMismatch', thumbprint: OURS }), 'invalid', 'an edit after signing');
  assert.equal(setupSignatureVerdict({ status: 'NotTrusted', thumbprint: OURS }), 'invalid');
  assert.equal(setupSignatureVerdict({ status: 'UnknownError', thumbprint: OURS }), 'invalid');
  assert.equal(setupSignatureVerdict({ status: 'Valid', thumbprint: '0123456789ABCDEF0123456789ABCDEF01234567' }), 'other-signer',
    'a valid signature by anyone else is refused too');
  assert.equal(setupSignatureVerdict({ status: '', thumbprint: '' }), 'unknown', 'no answer from Windows is never ok');
});

test('what Get-AuthenticodeSignature prints is read strictly', () => {
  assert.deepEqual(parseAuthenticode(`Valid|${OURS.toLowerCase()}\r\n`), { status: 'Valid', thumbprint: OURS });
  assert.deepEqual(parseAuthenticode('noise\nNotSigned|\n'), { status: 'NotSigned', thumbprint: '' });
  for (const junk of [null, undefined, '', 'Valid', 'garbage without a bar']) {
    assert.equal(setupSignatureVerdict(parseAuthenticode(junk)), 'unknown', String(junk));
  }
});

test('the snippet asks about the exact file, quoted for PowerShell', () => {
  const s = authenticodeSnippet("C:\\Users\\o'brien\\AppData\\Local\\Programs\\AIOS\\install-tool.ps1");
  assert.match(s, /^\$s = Get-AuthenticodeSignature -LiteralPath 'C:\\Users\\o''brien\\.*install-tool\.ps1'; "\$\(\$s\.Status\)\|\$\(\$s\.SignerCertificate\.Thumbprint\)"$/);
});

test('the pin is one well-formed SHA-1 thumbprint, the one that signs AIOS.exe', () => {
  assert.match(OURS, /^[0-9A-F]{40}$/);
  assert.deepEqual([...SIGNED_SETUP_SCRIPTS], ['phase1-prerequisites.ps1', 'install-tool.ps1']);
  assert.equal(SETUP_EXECUTION_POLICY, 'RemoteSigned', 'never Bypass for our own signed scripts');
});

test('a pinned policy that allows no script gets words; AllSigned runs ours; an unmanaged policy is ours to set', () => {
  assert.equal(setupPolicyBlocks('Restricted', true), true);
  assert.equal(setupPolicyBlocks('Undefined', true), true);
  assert.equal(setupPolicyBlocks('AllSigned', true), false, 'our scripts are signed');
  assert.equal(setupPolicyBlocks('RemoteSigned', true), false);
  assert.equal(setupPolicyBlocks('Restricted', false), false, 'the process flag wins over a per-user or machine default');
});

test('a signature block is recognised only at the end of the file', () => {
  const block = '\r\n# SIG # Begin signature block\r\n# MIIabc\r\n# SIG # End signature block\r\n';
  assert.equal(hasSignatureBlock('Write-Host hi' + block), true);
  assert.equal(hasSignatureBlock('Write-Host hi\n'), false);
  assert.equal(hasSignatureBlock('Write-Host hi' + block + 'Write-Host after'), false, 'code after the block is not covered');
});

for (const f of SIGNED_SETUP_SCRIPTS) {
  test(`${f} ships with its signature block (an edit is re-signed before it is committed)`, () => {
    const text = read(path.join('scripts', 'setup', f));
    assert.ok(hasSignatureBlock(text),
      `${f} has no Authenticode signature block. Its content changed without being re-signed: the owner signs it with `
      + '`node scripts/sign-setup-scripts.mjs` (RELEASING.md, "Signing the setup scripts") and commits the signed file.');
  });

  test(`${f} on Windows: Get-AuthenticodeSignature says Valid with our thumbprint`, { skip: process.platform !== 'win32' }, () => {
    const out = cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      authenticodeSnippet(path.join(ROOT, 'scripts', 'setup', f))], { encoding: 'utf8', timeout: 60000 });
    const a = parseAuthenticode(out);
    assert.equal(setupSignatureVerdict(a), 'ok', `${f}: ${a.status} ${a.thumbprint}`);
  });
}

test('git keeps the signed bytes: no line-ending conversion for either script', () => {
  const attrs = read('.gitattributes');
  for (const f of SIGNED_SETUP_SCRIPTS) assert.match(attrs, new RegExp(`^scripts/setup/${f.replace('.', '\\.')} -text$`, 'm'), f);
});

test('the wiring: every way the App runs its own scripts asks Windows first, and never with Bypass', () => {
  const src = read('src/main/aios.ts');
  assert.match(src, /export async function phase1Script\(\)[\s\S]*?setupPolicyBlocks\(pol\.policy, pol\.managed\)[\s\S]*?trustedSetupScriptAsync\('phase1-prerequisites\.ps1'\)[\s\S]*?trustedSetupScriptAsync\('install-tool\.ps1'\)/,
    'phase 1 checks the policy, itself, and the install-tool script it runs');
  assert.match(src, /export function installToolCmd[\s\S]*?const script = trustedSetupScript\('install-tool\.ps1'\);/);
  assert.match(src, /export async function toolPlan[\s\S]*?await trustedSetupScriptAsync\('install-tool\.ps1'\)[\s\S]*?'-ExecutionPolicy', SETUP_EXECUTION_POLICY, '-File', script, '-Tool', tool, '-Plan'/);
  assert.match(src, /const phase1Invocation = \(p: string\): string => \(process\.platform === 'win32' \? psSetupRun\(p\) : p\);/);
  assert.match(src, /const psSetupRun = \(script: string\): string => `powershell -NoProfile -ExecutionPolicy \$\{SETUP_EXECUTION_POLICY\} -File \$\{psq\(script\)\}`;/);
  assert.match(src, /function noteVerdict[\s\S]*?if \(v === 'ok'\) return p;[\s\S]*?return '';/, 'anything but ok hands out nothing to run');
  assert.match(src, /function sigKey\(p: string\): string \{\n\s*try \{ return crypto\.createHash\('sha256'\)\.update\(fs\.readFileSync\(p\)\)\.digest\('hex'\); \}/,
    'the kept verdict follows the bytes (sha256), not size and mtime, which a writer can keep');
  for (const f of SIGNED_SETUP_SCRIPTS) {
    const body = read(path.join('scripts', 'setup', f));
    assert.doesNotMatch(body, /-ExecutionPolicy\s+'?Bypass'?\s*(,\s*)?'?-File'?,?\s*'?(\$it|\$PSCommandPath)/, `${f} runs our own script without Bypass`);
  }
  assert.match(read('renderer/app.js'), /if \(script && typeof script === 'object'\) \{ toast\(String\(script\.refused/, 'a refusal is shown, never run');
});

test('the release lane and the Windows CI lane ask Windows about both scripts (verify, never sign)', () => {
  for (const wf of ['.github/workflows/release-windows.yml', '.github/workflows/ci.yml']) {
    const y = read(wf);
    assert.match(y, /- name: The setup scripts carry our signature\n[\s\S]*?\$want = 'FB5094ACEA1A03FB3D2CB1C6D560409B4CE17185'[\s\S]*?Get-AuthenticodeSignature[\s\S]*?SignerCertificate\.Thumbprint -ne \$want/, wf);
  }
  const rel = read('.github/workflows/release-windows.yml');
  const pins = rel.match(/\$want = '([0-9A-F]{40})'/g) || [];
  assert.equal(pins.length, 2, 'both lane steps (before packing, and the packed copies) pin a thumbprint');
  for (const pin of pins) assert.equal(pin, `$want = '${SETUP_SIGNER_THUMBPRINT}'`, 'every lane step pins the App\'s thumbprint');
  const ci = read('.github/workflows/ci.yml').match(/\$want = '([0-9A-F]{40})'/g) || [];
  assert.deepEqual(ci, [`$want = '${SETUP_SIGNER_THUMBPRINT}'`], 'and the PR lane too');
  assert.ok(rel.indexOf('- name: The setup scripts carry our signature') < rel.indexOf('- name: Build nsis installer'),
    'checked before the installer is packed');
  assert.match(rel, /app\.asar\.unpacked\\scripts\\setup/, 'and the copies inside the packed tree');
});
