/**
 * A task or prompt holding a control character is never typed into a shell (core/busPayload
 * CONTROL_CHAR): a line editor acts on such a character as a key, so the line would not arrive as
 * written. Spawn and resume send the task by file; a send delivers a pointer.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { needsTaskFile, buildSpawnCmd, taskFileInstruction } from '../core/commandBus';
import { needsPointer, hasControlChar, CONTROL_CHAR } from '@the-aios/surface-core/busPayload';

test('every C0 and C1 control character, and DEL, sends a task by file and a prompt by pointer', () => {
  for (let c = 0; c <= 0x9f; c++) {
    if (c > 0x1f && c < 0x7f) continue;
    const t = `hello${String.fromCharCode(c)}world`;
    assert.ok(needsTaskFile(t), `task with U+${c.toString(16).padStart(4, '0')}`);
    assert.ok(needsPointer(t), `prompt with U+${c.toString(16).padStart(4, '0')}`);
  }
  for (const ok of ['hello world', 'don’t', "O'Brien", 'café ☕ — fine', '¡hola!']) {
    assert.equal(hasControlChar(ok), false, ok);
    assert.equal(needsTaskFile(ok), false, ok);
    assert.equal(needsPointer(ok), false, ok);
  }
  assert.equal(CONTROL_CHAR.source, '[\\u0000-\\u001f\\u007f-\\u009f]');
});

test('the resume and send paths take the same rule', () => {
  const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.match(bus, /if \(needsTaskFile\(req\.task\) \|\| \(process\.platform === 'win32' && req\.task\)\)/, 'spawn');
  assert.match(bus, /if \(needsTaskFile\(req\.prompt\) \|\| \(process\.platform === 'win32' && req\.prompt\)\)/, 'resume');
  assert.match(bus, /if \(needsPointer\(req\.prompt\)\) \{/, 'send');
});

test('LIVE: the line the App types for such a task arrives as written in a real zsh', { skip: process.platform === 'win32' || !fs.existsSync('/bin/zsh') }, async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pty = require('node-pty') as typeof import('node-pty');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-ctl-'));
  const marker = path.join(dir, 'MARKER');
  const task = `hello\u0015touch ${marker}\r`;
  /* What runSpawn builds, with a harmless binary in place of claude. */
  const typed = buildSpawnCmd('true', 'w', needsTaskFile(task)
    ? { taskFile: path.join(dir, 'task.md'), shell: 'posix' }
    : { task, shell: 'posix' });
  assert.equal(hasControlChar(typed), false, 'the typed line holds no control character');
  assert.ok(typed.includes(taskFileInstruction(path.join(dir, 'task.md'))), 'the task went by file');
  const p = pty.spawn('/bin/zsh', ['-f', '-i'], { name: 'xterm', cols: 200, rows: 24, cwd: dir, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir } });
  try {
    await new Promise((r) => setTimeout(r, 400));
    p.write(typed + '\r');
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(fs.existsSync(marker), false, 'the line ran as written: nothing else ran');
    /* Control: typed inline, as before the fix, the same task runs its payload. */
    p.write(buildSpawnCmd('true', 'w', { task, shell: 'posix' }) + '\r');
    for (let i = 0; i < 20 && !fs.existsSync(marker); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.existsSync(marker), 'control: typed inline, the same text does not arrive as written');
  } finally { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a name the App did not make itself is quoted on the line it types', () => {
  /* runWhere's name can be an agent's or skill's, a nudge's command or a live session's (a session can
     rename itself to anything); the primary's comes from USER.md. Only `handle`, cut to [a-z0-9-]
     where it is made, and the literal ritual names go bare. */
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const bare = [...app.matchAll(/' --name ' \+ (?!shq\()(\(?[A-Za-z_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(bare)].sort(), ['handle', 'name'], 'only the sanitized handle and the literal ritual() names');
  assert.match(app, /const ritual = \(name, slash\) => \(\{ name, cmd: CLAUDE \+ ' --name ' \+ name \+ ' ' \+ shq\(slash\) \}\);/);
  assert.equal([...app.matchAll(/ritual\('([^']*)'/g)].every((m) => /^[a-z0-9-]+$/.test(m[1])), true, 'every ritual() name is a literal');
  for (const m of app.matchAll(/const handle = ([^;]+);/g)) assert.match(m[1], /replace\(\/\[\^a-z0-9-\]\+\/g, '-'\)/, 'handle is cut to [a-z0-9-]');
});

test('nothing the App types into a pane carries a control character (pty:run, runWhere, runInPrimary)', () => {
  /* Quoting does not help against a control character: the line editor acts on it as a key. Measured
     in zsh and bash with a daily-note link [[w\u0015…\rz]] quoted with shq: it still ran. */
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const m = /const CONTROL_CHAR = (\/.*\/);/.exec(app);
  assert.ok(m);
  assert.equal(m![1], String(CONTROL_CHAR), 'the renderer uses the same rule as core/busPayload');
  assert.match(app, /async function runWhere\(slash, name\) \{\n  if \(untypable\(slash, name\)\) return false;/);
  assert.match(app, /async function runInPrimary\(slash\) \{[\s\S]{0,160}const primary = cfg\.primary \|\| 'aios';\n  if \(untypable\(slash, primary\)\) return false;/);
  assert.match(app, /cmd: CLAUDE \+ ' plugin update ' \+ shq\(p\.id\) \}/, 'a plugin id from a third-party marketplace is quoted');
  for (const l of ['en', 'es', 'pt-br', 'el', 'fr']) {
    assert.ok(JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8'))['run.refusedControl'], l);
  }
});

test('a refused command says so, and a path holding a control character is never typed', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.match(app, /ptyRun\(id, cmd\)\.then\(\(ok\) => \{ if \(ok === false && CONTROL_CHAR\.test\(String\(cmd\)\)\) toast\(t\('run\.refusedControl'\)\); \}\)/);
  assert.match(app, /function dropPathsInto\(id, p, paths\) \{[\s\S]{0,200}if \(untypable\(\.\.\.paths\)\) return;/);
  assert.match(app, /function sendPathToTerminal\(p\) \{[\s\S]{0,200}if \(untypable\(p\)\) return; noteKeys\(id, 'path'\); window\.glassShell\.ptyWrite/);
});

/* aios-security's re-review: the two App guards must be pinned by tests that RUN them. */
test('pty:run types a clean or spilled line, and refuses one holding a control character', async () => {
  const { typedLine } = await import('../main/typedLine');
  const keep = (c: string) => c;
  assert.equal(typedLine("claude --name 'w' '/aios:today'", keep), "claude --name 'w' '/aios:today'");
  assert.equal(typedLine("claude --name 'w\u0015touch x\rz'", keep), null, 'a control character on the typed line');
  assert.equal(typedLine('x\u001b[2J', keep), null);
  assert.equal(typedLine("echo 'a\u0015b'".repeat(80), () => "bash '/tmp/step-1.sh'"), "bash '/tmp/step-1.sh'",
    'spilled to a script, what is typed is the clean call; the script is read by bash, not the line editor');
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  assert.match(main, /const line = typedLine\(String\(cmd\), spillLongCommand\);\s*if \(line === null\) \{[^\n]*return false; \}\s*p\.write\(line \+ '\\r'\);/, 'and pty:run types only what typedLine returns');
});

test('the renderer\'s untypable() refuses a control character in any argument, and says so', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const cc = /const CONTROL_CHAR = .*;\n/.exec(app)![0];
  const fn = /function untypable\(\.\.\.texts\) \{[\s\S]*?\n\}\n/.exec(app)![0];
  const toasts: string[] = [];
  const untypable = new Function('toast', 't', cc + fn + 'return untypable;')((m: string) => toasts.push(m), (k: string) => k) as (...xs: unknown[]) => boolean;
  assert.equal(untypable('/aios:today', 'today'), false);
  assert.equal(untypable('don’t', "O'Brien", undefined, null), false);
  assert.deepEqual(toasts, []);
  assert.equal(untypable('/aios:today', 'w\u0015touch x\rz'), true, 'any argument');
  assert.equal(untypable('a\u009bb'), true, 'C1 too');
  assert.deepEqual(toasts, ['run.refusedControl', 'run.refusedControl'], 'each refusal is said');
});
