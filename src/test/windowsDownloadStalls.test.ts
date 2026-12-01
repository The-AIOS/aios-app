/**
 * #257: a download in Windows setup never stalls in silence. McAfee held the Node download with no
 * message; setup looked stuck. Every download has a time limit, and one that does not finish names the
 * file and the likely cause. The README's Windows notes describe the symptom and the fix.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

const ps1 = ['scripts/setup/phase1-prerequisites.ps1', 'scripts/setup/install-tool.ps1'];
const code = (f: string): string[] => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l));

test('every download in the Windows setup scripts has a time limit', () => {
  /* A request outside a job carries -TimeoutSec. A file download runs in a job (`-OutFile $o`) with no -TimeoutSec:
     under PowerShell 7 that would cap the whole body, so an honest slow download would be killed. Its limit is
     Wait-Download, which every job in the script goes through (from the review). */
  for (const f of ps1) {
    const src = fs.readFileSync(f, 'utf8');
    for (const line of code(f)) {
      if (/\b(Invoke-WebRequest|Invoke-RestMethod)\b/.test(line) && !/ProgressPreference/.test(line)) {
        if (/-OutFile \$o\b/.test(line)) assert.doesNotMatch(line, /-TimeoutSec/, `${f}: a job download is limited by Wait-Download, not -TimeoutSec`);
        else assert.match(line, /-TimeoutSec \d+/, `${f}: ${line.trim()}`);
      }
    }
    assert.equal((src.match(/\$job = Start-Job -ScriptBlock \{/g) || []).length, (src.match(/\$why = Wait-Download \$job \$part /g) || []).length,
      `${f}: every download job is watched`);
  }
});

test('every download job turns TLS 1.2 on itself: a Start-Job is a new powershell.exe that does not inherit it', () => {
  /* From the review: line 47 turns TLS 1.2 on in the setup process only. On Windows PowerShell 5.1 builds that default to
     TLS 1.0, a job without it fails every download, and setup would blame antivirus. */
  for (const f of ps1) {
    const src = fs.readFileSync(f, 'utf8');
    const jobs = src.split('$job = Start-Job -ScriptBlock {').slice(1);
    assert.ok(jobs.length > 0, f);
    for (const j of jobs) {
      const body = j.slice(0, j.indexOf('} -ArgumentList'));
      const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      assert.equal(lines[0], 'param($u, $o)', `${f}: the block starts with its params`);
      assert.match(lines[1], /^try \{ \[Net\.ServicePointManager\]::SecurityProtocol = \[Net\.ServicePointManager\]::SecurityProtocol -bor \[Net\.SecurityProtocolType\]::Tls12 \} catch \{ \}/,
        `${f}: TLS 1.2 is the job's first statement`);
      assert.match(lines[2], /^Set-Content -LiteralPath \(\$o \+ '\.pid'\) -Value \$PID /, `${f}: then its own process id, so a stall can end it`);
    }
  }
});

test('a download that stops arriving is stopped, its partial file removed, and named with the likely cause', () => {
  /* -TimeoutSec bounds only the response headers on 5.1: a body held mid-stream, #257's own case, still stalled. Each
     download runs in a job watched by Wait-Download: stopped when nothing has arrived for 3 minutes, never while it is
     still arriving (from the review: a fixed 10 minutes killed honest slow downloads). It is written to <file>.part,
     moved into place only when complete, and a leftover .part is removed first, so a partial file is never used. */
  const it = fs.readFileSync(ps1[1], 'utf8');
  const fetch = it.slice(it.indexOf('function Fetch {'), it.indexOf('\n}\n', it.indexOf('function Fetch {')));
  for (const [what, src] of [['Fetch', fetch], ...ps1.map((f) => { const s = fs.readFileSync(f, 'utf8'); const i = s.indexOf('function Invoke-Installer {'); return [f, s.slice(i, s.indexOf('try {\n    powershell', i))]; })]) {
    assert.match(src, /\$job = Start-Job -ScriptBlock \{/, `${what}: the download runs in a job`);
    assert.match(src, /\$part = "\$(Out|file)\.part"\s*\n\s*Remove-Partial \$part\s*\n\s*\$job = Start-Job/, `${what}: a leftover partial file is removed first`);
    assert.match(src, /\} -ArgumentList \$Url, \$part\s*\n\s*\$why = Wait-Download \$job \$part /, `${what}: it downloads to .part, watched`);
    assert.match(src, /Remove-Job \$job -Force/, `${what}: the job is removed`);
    assert.match(src, /if \(\$why\) \{\s*\n\s*Remove-Partial \$part/, `${what}: the partial file goes`);
    assert.match(src, /Move-Item -LiteralPath \$part -Destination \$(Out|file) -Force/, `${what}: moved into place only when complete`);
    assert.match(src, /Security software such as McAfee or AVG\/Avast may be holding it/, `${what}: the likely cause, named`);
  }
  assert.match(fetch, /Warn \("the download of " \+ \(Split-Path -Leaf \$Out\) \+ " from " \+ \(\[uri\]\$Url\)\.Host/);
  assert.match(fs.readFileSync(ps1[0], 'utf8'), /Warn \("the official installer failed: " \+ \$_\.Exception\.Message \+ " - falling back to npm"\)/, 'the npm fallback says why');
  assert.match(fs.readFileSync(ps1[0], 'utf8'), /^[\x00-\x7f]*$/, 'phase1 stays ASCII');
  for (const f of ps1) {
    const w = fs.readFileSync(f, 'utf8');
    const fn = w.slice(w.indexOf('function Wait-Download {'), w.indexOf('\n}\n', w.indexOf('function Wait-Download {')));
    assert.match(fn, /if \(\$size -ne \$last\) \{ \$last = \$size; \$quietSince = Get-Date \}/, `${f}: any new bytes restart the quiet clock`);
    assert.match(fn, /\[int\]\$QuietSec = 180\)/, `${f}: 3 quiet minutes by default`);
    assert.match(fn, /\.TotalSeconds -ge \$QuietSec\) \{ Stop-Download \$Job \$Part; return \('nothing arrived for '/, `${f}: stopped only after the quiet limit`);
    const stop = w.slice(w.indexOf('function Stop-Download {'), w.indexOf('\n}\n', w.indexOf('function Stop-Download {')));
    assert.match(stop, /if \(\$proc -and \$proc\.ParentProcessId -eq \$PID -and \$proc\.Name -match '\^\(powershell\|pwsh\)[^']*'\) \{\s*\n\s*Stop-Process -Id \$jobPid -Force/,
      `${f}: the job's own process is ended (Stop-Job hung on the Windows leg), and only if it is a PowerShell this setup started (from the review)`);
    assert.match(fn, /\.TotalSeconds -ge 60\) \{ \$said = Get-Date; Write-Host \("  still downloading "/, `${f}: progress every minute, never silence`);
  }
});

test('the README\'s Windows notes describe the symptom and the signature-then-allow fix', () => {
  const r = fs.readFileSync('README.md', 'utf8');
  assert.doesNotMatch(r, /not code-signed yet/, 'the installer is signed');
  assert.match(r, /publisher \*\*Pulsar Labs\*\*/);
  assert.match(r, /"Download error"[\s\S]{0,400}Digital Signatures[\s\S]{0,200}Pulsar Labs[\s\S]{0,300}allow that file/);
});

/* LIVE, on the Windows leg: the real job block and the real Wait-Download, lifted from install-tool.ps1, run under
   Windows PowerShell against a local server. The text checks above are what let a missing TLS line pass review. */
const live = process.platform === 'win32';
function psParts() {
  const it = fs.readFileSync(ps1[1], 'utf8');
  const fn = (name: string) => it.slice(it.indexOf(`function ${name} {`), it.indexOf('\n}\n', it.indexOf(`function ${name} {`)) + 2);
  const f = it.slice(it.indexOf('function Fetch {'));
  const block = f.slice(f.indexOf('Start-Job -ScriptBlock {') + 'Start-Job -ScriptBlock '.length, f.indexOf(' -ArgumentList $Url, $part'));
  return { helpers: fn('Wait-Download') + '\n' + fn('Stop-Download') + '\n' + fn('Remove-Partial') + '\n', block };
}
async function runPs(script: string): Promise<string> {
  const { execFile } = await import('node:child_process');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aios-dl-')), 'run.ps1');
  fs.writeFileSync(file, script);
  return new Promise((res, rej) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { timeout: 90_000 }, (e, out, err) => (e ? rej(new Error(String(err) + String(out))) : res(String(out)))));
}

test('LIVE: a download job turns TLS 1.2 on, and a slow but steady download finishes and lands in place', { skip: !live }, async () => {
  const http = await import('node:http');
  const os = await import('node:os');
  const path = await import('node:path');
  /* 12 chunks, one every 600 ms: about 7 s, longer than the 4-second quiet limit the test sets, yet never quiet. */
  const srv = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'application/octet-stream' }); let n = 0;
    const t = setInterval(() => { r.write(Buffer.alloc(1024, 65)); if (++n === 12) { clearInterval(t); r.end(); } }, 600); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-dl-'));
  const out = path.join(dir, 'tool.bin');
  const { helpers, block } = psParts();
  const tlsProbe = block.replace("$ProgressPreference = 'SilentlyContinue'", "$ProgressPreference = 'SilentlyContinue'; Write-Output ('TLS=' + [Net.ServicePointManager]::SecurityProtocol)");
  try {
    const so = await runPs(`${helpers}
$part = '${out}.part'
$job = Start-Job -ScriptBlock ${tlsProbe} -ArgumentList 'http://127.0.0.1:${port}/x', $part
$why = Wait-Download $job $part 'tool.bin' 4
$got = Receive-Job $job
Remove-Job $job -Force
if (-not $why) { Move-Item -LiteralPath $part -Destination '${out}' -Force }
Write-Output ('WHY=' + $why)
Write-Output $got
`);
    assert.match(so, /TLS=.*Tls12/, 'TLS 1.2 is on inside the job');
    assert.match(so, /WHY=\s*$/m, 'never stopped while bytes were arriving');
    assert.equal(fs.statSync(out).size, 12 * 1024, 'the whole file, in place');
    assert.equal(fs.existsSync(out + '.part'), false);
  } finally { srv.close(); }
});

test('LIVE: a download that stops arriving is stopped after the quiet limit, and no partial file is left', { skip: !live }, async () => {
  const http = await import('node:http');
  const os = await import('node:os');
  const path = await import('node:path');
  const held: import('node:http').ServerResponse[] = [];
  const srv = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': '100000' }); r.write(Buffer.alloc(1024, 65)); held.push(r); });   // then nothing
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-dl-'));
  const out = path.join(dir, 'tool.bin');
  const { helpers, block } = psParts();
  try {
    const so = await runPs(`${helpers}
$part = '${out}.part'
$job = Start-Job -ScriptBlock ${block} -ArgumentList 'http://127.0.0.1:${port}/x', $part
$why = Wait-Download $job $part 'tool.bin' 4
Remove-Job $job -Force
if ($why) { Remove-Partial $part }
Write-Output ('WHY=' + $why)
`);
    assert.match(so, /WHY=nothing arrived for /, 'stopped, and the reason is the quiet');
    assert.equal(fs.existsSync(out + '.part'), false, 'the partial file is gone');
    assert.equal(fs.existsSync(out + '.part.pid'), false, 'and its process-id file');
    assert.equal(fs.existsSync(out), false, 'and nothing was put in place');
  } finally { for (const r of held) r.destroy(); srv.close(); }
});
