/**
 * A line with quotes in it reaches the session whole on Windows.
 *
 * The LIVE test types the App's own lines into both PowerShells a Windows machine can have (Windows
 * PowerShell 5.1 and PowerShell 7) with a stand-in program that records the arguments it was given:
 * `node.exe`, the shape of a native `claude.exe`, and an npm-style `claude.cmd`. It never starts a
 * real `claude`. It runs in CI's Windows job; elsewhere it skips.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { quoteFor, splitsAsNativeArg } from '../core/spawnShell';
import { needsTaskFile, promptByFile, taskFileInstruction } from '../core/commandBus';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp, what: string): string => { const m = re.exec(app); assert.ok(m, `${what} must be findable`); return m![0]; };

type Typed = { did: string[]; page: { spawnNamed(name: string, task?: string): void; spawnWorkerFlow(): Promise<void>; runInPrimary(slash: string): Promise<boolean>; runWhere(slash: string, name?: string): Promise<boolean>; launchAsk(ask: { intent: string; name: string }): Promise<void> } };
/** The page's own functions that start a session with a text, on that platform. `did` holds each command line typed, or what was said.
 *  `write` stands for main's private file (null: it could not be written); the rule for using one is main's own (promptByFile). */
function page(isWin: boolean, write: ((name: string, text: string) => string) | null, o: { task?: string; pick?: string; claude?: string } = {}): Typed {
  const did: string[] = [], platform: NodeJS.Platform = isWin ? 'win32' : 'darwin';
  const glassShell = {
    shellConfig: async () => ({ primary: 'desk', terminalMode: 'ask' }), askName: async () => 'ask-x', askUnique: async (n: string) => n,
    taskHandoff: async (prompt: string, name: string) => (!promptByFile(prompt, platform) ? prompt : write ? taskFileInstruction(write(`aios-task-${name}.md`, prompt)) : { error: 'no room' }),
  };
  const answers = ['w', o.task ?? ''];
  const src = [/const PS_SINGLE_QUOTES = .*;/, /function shq\(s\) \{[\s\S]*?\n\}/, /const TASK_FILE_RE = .*;/, /const taskFileOf = .*;/, /const xSepIdx = [\s\S]*?;\n|function xSepIdx\([\s\S]*?\n\}/, /function addDirArgs\([\s\S]*?\n\}/,
    /const splitsTyped = .*;/, /async function typedWhole\([\s\S]*?\n\}/, /function spawnNamed\([\s\S]*?\n\}/, /async function spawnWorkerFlow\([\s\S]*?\n\}/, /async function runInPrimary\([\s\S]*?\n\}/, /async function runWhere\([\s\S]*?\n\}/, /function safeSessionName\([\s\S]*?\n\}/, /async function launchAsk\([\s\S]*?\n\}/]
    .map((re) => grab(re, String(re))).join('\n');
  const fns = new Function('IS_WIN', 'window', 'did', 'CLAUDE', 'answers', 'pick', `
    const RITUAL_BOOTSTRAP = 'Start session', t = (k, v) => k + (v && v.why ? ' ' + v.why : ''), toast = (m) => did.push(m), createPane = async (p) => { did.push(p.cmd); return 1; };
    const byName = () => null, setActive = () => {}, panes = new Map(), tellTmux = () => false, heldByDraft = () => false, untypable = () => false, submitToPty = () => {}, tgLabel = () => '', tabGroups = new Map(), tgAdd = () => {}, adjAnimal = () => 'x';
    const statusInfo = () => ({ label: '' }), pulse = { lastRunning: { running: [{ name: 'other' }] } }, listModal = async () => pick, inputModal = async () => answers.shift(), openPaneNames = () => [];
    ${src}
    return { spawnNamed, spawnWorkerFlow, runInPrimary, runWhere, launchAsk };`)(isWin, { glassShell }, did, o.claude ?? 'claude', answers, o.pick ?? '__new') as Typed['page'];
  return { did, page: fns };
}
const settle = (): Promise<void> => new Promise((r) => { setTimeout(r, 5); });
/** Every way the page starts a session with a text of someone else's: the name it gives it, and how. */
const WAYS: Array<[string, string, (text: string, write: ((n: string, t: string) => string) | null, isWin: boolean, claude?: string) => Promise<string[]>]> = [
  ['spawnNamed', 'w', async (x, w, win, claude) => { const p = page(win, w, { claude }); p.page.spawnNamed('w', x); await settle(); return p.did; }],
  ['New session, with a first task', 'w', async (x, w, win, claude) => { const p = page(win, w, { task: x, claude }); await p.page.spawnWorkerFlow(); return p.did; }],
  ['runInPrimary, not running', 'desk', async (x, w, win, claude) => { const p = page(win, w, { claude }); await p.page.runInPrimary(x); return p.did; }],
  ['runWhere, a new terminal', 'w', async (x, w, win, claude) => { const p = page(win, w, { claude }); await p.page.runWhere(x, 'w'); return p.did; }],
  ['runWhere, a session with no open tab', 'w', async (x, w, win, claude) => { const p = page(win, w, { pick: 'gone', claude }); await p.page.runWhere(x, 'w'); return p.did; }],
];

const PLAIN = "/aios:agent helper — don't stop, it’s 100% ready & $(late)";
const QUOTED = ['/aios:agent helper — a" --other "b', '/aios:ingest "my file.pdf"', '/aios:ingest C:\\my notes\\'];

test('the rule: on Windows a text with a double quote, or ending in a backslash, goes by file; elsewhere nothing changes', () => {
  for (const s of QUOTED) {
    assert.equal(promptByFile(s, 'win32'), true, s);
    assert.equal(promptByFile(s, 'darwin'), false, s);
    assert.equal(promptByFile(s, 'linux'), false, s);
  }
  for (const s of [PLAIN, 'x'.repeat(240), 'two\nlines', '-p', 'x'.repeat(241)]) for (const p of ['win32', 'darwin', 'linux'] as const) assert.equal(promptByFile(s, p), needsTaskFile(s), `${p}: ${s.slice(0, 30)}`);
  assert.match(fs.readFileSync('src/main/main.ts', 'utf8'), /ipcMain\.handle\('task:handoff', [\s\S]{0,200}if \(!promptByFile\(prompt, process\.platform\)\) return prompt;/);
  /* The page mirrors core's rule, as it mirrors its quoting. */
  const splits = (isWin: boolean) => new Function('IS_WIN', grab(/const splitsTyped = .*;/, 'splitsTyped') + ' return splitsTyped;')(isWin) as (s?: string) => boolean;
  for (const s of [...QUOTED, PLAIN, '', '“quoted”', 'C:\\a\\b.md', '"', '\\']) {
    assert.equal(splits(true)(s), splitsAsNativeArg(s, 'powershell', 'win32'), s);
    assert.equal(splits(false)(s), false, s);
  }
  assert.equal(splits(true)(undefined), false);
});

test('every way the App starts a session with a text: by file on Windows when it has quotes, typed as before otherwise', async () => {
  for (const [what, name, start] of WAYS) {
    for (const text of QUOTED) {
      const files: string[][] = [];
      const line = await start(text, (n, x) => { files.push([n, x]); return `C:\\run\\h1\\${n}`; }, true);
      assert.deepEqual(files, [[`aios-task-${name}.md`, text]], `${what}: the file holds the text as written`);
      assert.equal(line.length, 1, what);
      assert.match(line[0], /^claude --add-dir 'C:\\run\\h1' --name /, what);
      assert.ok(line[0].endsWith(` 'Read C:\\run\\h1\\aios-task-${name}.md and follow the instructions inside.'`), line[0]);
      /* It could not be written: that is said, and nothing starts. */
      assert.deepEqual(await start(text, null, true), ['handoff.failed no room'], what);
      /* macOS and Linux: typed as before, no file. */
      const mac = await start(text, () => assert.fail('no file outside Windows'), false);
      assert.match(mac[0], /^claude --name /, what);
      assert.ok(mac[0].endsWith(' ' + quoteFor(text, 'posix')), mac[0]);
    }
    const plain = await start(PLAIN, () => assert.fail('no file for a line without quotes'), true);
    assert.match(plain[0], /^claude --name /, what);
    assert.ok(plain[0].endsWith(' ' + quoteFor(PLAIN, 'powershell')), plain[0]);
  }
});

/** The setup brief as the App composes it on a first install in English. */
function setupBrief(): string {
  let brief = '';
  const call = grab(/spawnNamed\('aios-setup',[\s\S]*?, cwd, 'auto', model\);/, 'the setup brief');
  new Function('spawnNamed', 'setupContinueCloneLine', 'setupLanguageLine', 'sc', 'cwd', 'model', call)((_n: string, b: string) => { brief = b; }, () => '', () => '', {}, '', '');
  assert.ok(brief.length > 500);
  return brief;
}

test('the text the App writes itself has no plain double quote, so it is typed, not put in a file', async () => {
  assert.equal(setupBrief().includes('"'), false, 'the setup brief');
  assert.match(setupBrief(), /“Reading this as Claude\?” block/);
  for (const [what, re] of [
    ['GitHub help', /spawnNamed\('github-help',[\s\S]*?'default'\);/], ['feedback', /spawnNamed\('aios-feedback',[\s\S]*?\[file\]\);/],
    ['adding a connector', /spawnNamed\('add-connector',[\s\S]*?\.join\(' '\)\);/], ['connecting one', /\n    brief = \[[\s\S]*?spawnNamed\('connect-'/],
  ] as Array<[string, RegExp]>) assert.equal(grab(re, what).replace(/\/\*[\s\S]*?\*\//g, '').includes('"'), false, what);
  const ask = page(true, () => assert.fail('a short question is typed'));
  await ask.page.launchAsk({ intent: 'plan my day', name: 'ask-x' });
  assert.match(ask.did[0], /^claude --name 'ask-x' 'Find the right AIOS action for this intent and run it: “plan my day”\. /);
});

const SHELLS: Array<[string, string]> = [
  ['Windows PowerShell', path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')],
  ['PowerShell 7', path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')],
];

for (const [label, shell] of SHELLS) {
  const skip = process.platform !== 'win32' ? 'Windows only' : fs.existsSync(shell) ? false : `no ${shell}`;
  test(`LIVE ${label}: the App's lines reach a program whole`, { skip }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-quoted-'));
    try {
      const js = path.join(dir, 'echo.js');
      fs.writeFileSync(js, "require('fs').writeFileSync(process.env.AIOS_ARGS_OUT, JSON.stringify(process.argv.slice(2)));\n");
      const shim = path.join(dir, 'claude.cmd');   // the shape npm installs: a batch file that calls node
      fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "%~dp0echo.js" %*\r\n`);
      const out = path.join(dir, 'args.json');
      const given = (line: string): string[] | null => {
        const ps1 = path.join(dir, 'line.ps1');
        fs.writeFileSync(ps1, '\ufeff' + line + '\r\n', 'utf8');   // a BOM: 5.1 reads a file without one as ANSI
        fs.rmSync(out, { force: true });
        try { execFileSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], { env: { ...process.env, AIOS_ARGS_OUT: out }, stdio: 'ignore', timeout: 60_000 }); } catch { /* judged by what arrived */ }
        try { return JSON.parse(fs.readFileSync(out, 'utf8')) as string[]; } catch { return null; }
      };
      const version = execFileSync(shell, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' }).trim();
      const run = path.join(dir, 'run dir'); fs.mkdirSync(run);
      const write = (n: string, x: string): string => { const f = path.join(run, n); fs.writeFileSync(f, x); return f; };
      const brief = setupBrief();
      const [what, name, start] = WAYS[1];   // one way live: the test above holds the five to the same line
      for (const [bin, cmd] of [
        ['node.exe', `& ${quoteFor(process.execPath, 'powershell')} ${quoteFor(js, 'powershell')}`],
        ['claude.cmd', `& ${quoteFor(shim, 'powershell')}`],
      ]) {
        const at = `${label} ${version}, ${bin}`;
        for (const text of [PLAIN, brief]) assert.deepEqual(given((await start(text, () => assert.fail('typed, not by file'), true, cmd))[0]), ['--name', name, text], `${at}: a line without plain quotes`);
        let changed = 0;
        for (const text of QUOTED) {
          const [line] = await start(text, write, true, cmd);
          const file = path.join(run, `aios-task-${name}.md`);
          assert.deepEqual(given(line), ['--add-dir', run, '--name', name, taskFileInstruction(file)], `${at}, ${what}: ${text}`);
          assert.equal(fs.readFileSync(file, 'utf8'), text, `${at}: the file holds the text as written`);
          /* The control: the same text on the line itself. */
          const typed = given(`${cmd} --name ${name} ${quoteFor(text, 'powershell')}`);
          if (JSON.stringify(typed) !== JSON.stringify(['--name', name, text])) changed++;
        }
        /* 5.1 changes them for both programs, PowerShell 7 at least for the .cmd. */
        if (label === 'Windows PowerShell' || bin === 'claude.cmd') assert.ok(changed > 0, `control: ${at} passes these texts whole on the line, so this test measures nothing`);
        for (const text of ['/aios:ingest %OS% x', 'https://example.com/a?b=1&c=2']) {
          t.diagnostic(`${at}: ${JSON.stringify(text)} arrived as ${JSON.stringify(given(`${cmd} --name ${name} ${quoteFor(text, 'powershell')}`)?.slice(2) ?? null)}`);
        }
        t.diagnostic(`${at}: ${changed} of ${QUOTED.length} arrive changed when typed on the line`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
