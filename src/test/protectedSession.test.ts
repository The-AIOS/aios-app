/**
 * #199: Open a protected session, one button in the Running card. The framework prepares the folder and the rules
 * (`hooks/install/defenses.py --protected-session`); the App starts claude there, and there again on every reopen. A stand-in
 * script answers as the framework's does. What these tests hold is the direction of every failure: no answer, no session.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { firstCwd, parseProtectedPlan, protectedEnv, protectedOpenCmd, protectedResumeCmd, refusalReason, resumedId } from '../core/protectedSession';
import { nameStartedBy } from '@the-aios/surface-core/nameHolder';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp, what: string): string => {
  const m = re.exec(app);
  assert.ok(m, `could not find ${what} in renderer/app.js — did it get renamed?`);
  return m![0];
};
const ARGS = ['--settings', '/p q/s.json', '--tools', 'Bash,Read,Edit,Write', '--strict-mcp-config', '--no-chrome'];
const PLAN = { cwd: '/p q', args: ARGS, prompt: '/aios:protected' };
const ID = '9bc4a958-1d48-410c-8164-5740280ec3d8';

test('only a complete answer is a plan', () => {
  const ok = { contract: 1, ...PLAN };
  assert.deepEqual(parseProtectedPlan(JSON.stringify(ok) + '\n'), PLAN);
  assert.ok(parseProtectedPlan(JSON.stringify({ ...ok, cwd: 'C:\\Users\\x\\p' })), 'a Windows folder');
  const bad: [string, object][] = [['another contract', { contract: 2 }], ['a relative folder', { cwd: 'p' }], ['no folder', { cwd: '' }],
    ['no flags', { args: [] }], ['a flag that is not text', { args: ['--tools', 1] }], ['a word before the first flag', { args: ['x', '--tools'] }],
    ['a line break in a flag', { args: ['--settings', '/a\nrm'] }], ['a prompt that is not a command', { prompt: 'hello' }], ['no prompt', { prompt: undefined }]];
  for (const [what, over] of bad) assert.equal(parseProtectedPlan(JSON.stringify({ ...ok, ...over })), null, what);
  for (const s of ['', 'null', '[]', 'Traceback (most recent call last):', JSON.stringify(ok) + '\n{}']) assert.equal(parseProtectedPlan(s), null, s);
});

test('the commands: flags quoted, and closed off by --name or --resume', () => {
  const open = protectedOpenCmd('claude', PLAN, 'posix');
  assert.equal(open, "claude '--settings' '/p q/s.json' '--tools' 'Bash,Read,Edit,Write' '--strict-mcp-config' '--no-chrome' --name protected '/aios:protected'");
  assert.equal(nameStartedBy(open), 'protected', 'the name check still sees it');
  const re = protectedResumeCmd(`claude --add-dir '/r' --resume '${ID}' --name 'x' 'go on'`, PLAN, 'posix');
  assert.equal(re, `claude --add-dir '/r' '--settings' '/p q/s.json' '--tools' 'Bash,Read,Edit,Write' '--strict-mcp-config' '--no-chrome' --resume '${ID}' --name 'x' 'go on'`);
});

test('an inherited temporary folder does not reach a protected session; the rest of the environment does', () => {
  const env = { PATH: '/bin', CLAUDE_TMPDIR: '/tmp/a', CLAUDE_CODE_TMPDIR: '/tmp/b', TMPDIR: '/tmp/c', CLAUDE_CODE_FORCE_SESSION_PERSIST: '1' };
  assert.deepEqual(protectedEnv(env), { PATH: '/bin', TMPDIR: '/tmp/c', CLAUDE_CODE_FORCE_SESSION_PERSIST: '1' });
  assert.equal(env.CLAUDE_TMPDIR, '/tmp/a', 'the App\'s own environment is left alone');
  assert.match(fs.readFileSync('src/main/main.ts', 'utf8'), /env: opts\.mustCwd \? protectedEnv\(termEnv\(opts\.cmd, opts\.name\)\) : termEnv\(opts\.cmd, opts\.name\),/);
});

test('which session a command reopens', () => {
  for (const c of [`claude --resume '${ID}'`, `claude --resume ${ID}`, `claude --resume=${ID}`, `claude --add-dir '/r' --resume "${ID}" --name 'x'`]) assert.equal(resumedId(c), ID, c);
  for (const c of ['claude --resume', "claude --name x 'hi'", '', "claude --resume --name 'x'"]) assert.equal(resumedId(c), '', c);
});

test('a refusal says why in one plain line, or nothing', () => {
  assert.equal(refusalReason('warning\ndefenses: no protected session was prepared: a b.\r\nmore'), 'a b.');
  assert.equal(refusalReason('Traceback: boom'), '', 'a crash is not a reason to show');
  assert.equal(refusalReason('defenses: no protected session was prepared: ' + 'x'.repeat(900)).length, 240);
});

test('a transcript is judged by where it STARTED', () => {
  assert.equal(firstCwd(`{"type":"agent-name"}\n{"cwd":"/a"}\n{"cwd":"/b"}`), '/a');
  assert.equal(firstCwd('{"cwd":"/cut'), '');
  assert.equal(firstCwd(''), '');
});

test('Claude Code asks about a folder it has not seen; the App only says so', async () => {
  const { asksTrust } = await import('../main/protectedSession');
  const j = (v: unknown): string => JSON.stringify({ projects: { '/p': { hasTrustDialogAccepted: v } } });
  assert.equal(asksTrust('/p', j(true)), false);
  for (const s of [j(false), j(undefined), '{}', '']) assert.equal(asksTrust('/p', s), true, s);
  assert.doesNotMatch(fs.readFileSync('src/main/protectedSession.ts', 'utf8'), /trustDirForClaude|hasTrustDialogAccepted = /, 'never answered for the operator');
});

/* ── main/protectedSession against a stand-in framework ── */
const keep = { fw: process.env.GLASS_FRAMEWORK_PATH, cfg: process.env.CLAUDE_CONFIG_DIR };
let tmp = ''; let fw = ''; let folder = ''; let data = ''; let mod: typeof import('../main/protectedSession'); let runnable = false;
const answer = (body: string): void => fs.writeFileSync(path.join(fw, 'hooks', 'install', 'defenses.py'),
  `import sys\nopen(${JSON.stringify(path.join(tmp, 'calls'))}, 'a').write(' '.join(sys.argv[1:]) + '\\n')\n${body}\n`);
const good = (): void => answer(`print(${JSON.stringify(JSON.stringify({ contract: 1, cwd: folder, args: ARGS, prompt: '/aios:protected' }))})`);
const calls = (): string[] => { try { return fs.readFileSync(path.join(tmp, 'calls'), 'utf8').trim().split(/\r?\n/); } catch { return []; } };
const transcript = (id: string, cwd: string): string => {
  const d = path.join(tmp, 'claude', 'projects', 'p'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${id}.jsonl`), JSON.stringify({ cwd }) + '\n');
  return `claude --resume '${id}'`;
};
before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aios-199-')));
  fw = path.join(tmp, 'fw'); folder = path.join(tmp, 'protected'); data = path.join(tmp, 'data');
  for (const d of [path.join(fw, 'hooks', 'install'), path.join(fw, 'plugins', 'aios', 'commands'), folder]) fs.mkdirSync(d, { recursive: true });
  process.env.GLASS_FRAMEWORK_PATH = fw; process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
  mod = await import('../main/protectedSession');
  const aios = await import('../main/aios');
  /* this computer may have a folder set in Settings, which wins over the env, or no Python at all */
  runnable = aios.frameworkRoot() === fw && !!aios.pythonRunner() && aios.claudeConfigDir() === path.join(tmp, 'claude');
});
after(() => {
  for (const [k, v] of [['GLASS_FRAMEWORK_PATH', keep.fw], ['CLAUDE_CONFIG_DIR', keep.cfg]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the button needs a framework that has the session', (t) => {
  if (!runnable) return t.skip('no stand-in framework here');
  assert.equal(mod.hasProtectedSession('darwin'), false);
  fs.writeFileSync(path.join(fw, 'plugins', 'aios', 'commands', 'protected.md'), '# x');
  assert.equal(mod.hasProtectedSession('darwin'), true);
  assert.equal(mod.hasProtectedSession('linux'), true);
  assert.equal(mod.hasProtectedSession('win32'), false, 'no sandbox for commands there: never a button that always fails');
});

test('opening: the framework is asked for one session, and any failure opens nothing', async (t) => {
  if (!runnable) return t.skip('no stand-in framework here');
  for (const [what, body] of [['it fails after printing a plan', `print(${JSON.stringify(JSON.stringify({ contract: 1, ...PLAN, cwd: folder }))})\nsys.exit(3)`],
    ['it prints nothing', ''], ['the folder is not there', `print(${JSON.stringify(JSON.stringify({ contract: 1, ...PLAN, cwd: path.join(tmp, 'nope') }))})`]]) {
    answer(body); assert.deepEqual(await mod.openProtected(data), { refused: true, why: '' }, what);
  }
  {
    answer("sys.exit('defenses: no protected session was prepared: it needs Claude Code 9. Run: claude update')");
    assert.deepEqual(await mod.openProtected(data), { refused: true, why: 'it needs Claude Code 9. Run: claude update' }, 'the reason reaches the operator');
  }
  good();
  const l = await mod.openProtected(data);
  assert.ok('cmd' in l); assert.equal(l.cwd, folder); assert.match(l.cmd, /strict-mcp-config.* --name protected /);
  assert.deepEqual([...new Set(calls())], ['--protected-session --lang en'], 'never --set: the level of the computer is not the App\'s');
});

test('reopening: back in its folder with its flags, or not at all', async (t) => {
  if (!runnable) return t.skip('no stand-in framework here');
  good(); await mod.openProtected(data);
  const mine = transcript(ID, folder);
  const l = await mod.protectReopen(mine, data);
  assert.ok(l && 'cmd' in l); assert.equal(l.cwd, folder); assert.match(l.cmd, /strict-mcp-config.*--resume/);
  answer('sys.exit(1)');
  assert.deepEqual(await mod.protectReopen(mine, data), { refused: true, why: '' }, 'no answer: it stays closed');
  fs.rmSync(path.join(fw, 'plugins', 'aios', 'commands', 'protected.md'));
  assert.deepEqual(await mod.protectReopen(mine, data), { refused: true, why: '' }, 'an older framework: it stays closed');
});

test('every other session opens as it always did, and one from the AIOS folder asks nothing', async (t) => {
  if (!runnable) return t.skip('no stand-in framework here');
  fs.writeFileSync(path.join(fw, 'plugins', 'aios', 'commands', 'protected.md'), '# x'); good();
  const n = calls().length;
  assert.equal(await mod.protectReopen(transcript('aaaaaaaa-1111', path.join(fw, 'vault')), data), null);
  assert.equal(await mod.protectReopen("claude --name x 'hi'", data), null);
  assert.equal(await mod.protectReopen("claude --resume 'bbbbbbbb-2222'", data), null, 'no transcript');
  assert.equal(calls().length, n, 'no script ran');
  const other = path.join(tmp, 'repo'); fs.mkdirSync(other);
  assert.equal(await mod.protectReopen(transcript('cccccccc-3333', other), data), null);
  answer('sys.exit(1)');
  assert.equal(await mod.protectReopen(transcript('cccccccc-3333', other), data), null, 'a broken script never closes a normal session');
});

/* ── the renderer ── */
test('the button: a live one is revealed, a restored one is replaced, a refusal opens nothing and says so', async () => {
  const src = grab(/^const PROTECTED_TOAST_MS = .*\nlet openingProtected = false;\nasync function openProtected\(\) \{[\s\S]*?\n\}/m, 'openProtected');
  const run = async (panes: Map<string, unknown>, reply: unknown, clicks = 1): Promise<string[]> => {
    const log: string[] = [];
    await new Function('panes', 'setActive', 'closePane', 'createPane', 'toast', 't', 'window', 'n', `${src}\nreturn Promise.all(Array.from({ length: n }, () => openProtected()));`)(
      panes, (id: string) => log.push('reveal ' + id), (id: string) => { panes.delete(id); log.push('close ' + id); },
      async (o: object) => { log.push('create ' + JSON.stringify(o)); return 7; }, (m: string) => log.push('toast ' + m), (k: string) => k,
      { glassShell: { protectedOpen: async () => { if (reply instanceof Error) throw reply; return reply; } } }, clicks);
    return log;
  };
  const L = { cmd: 'C', cwd: '/p' }; const NEW = 'create {"name":"protected","cmd":"C","cwd":"/p","mustCwd":true}';
  assert.deepEqual(await run(new Map(), L), [NEW]);
  assert.deepEqual(await run(new Map(), { ...L, asksTrust: true }), [NEW, 'toast protected.trust'], 'the first time, it says what the question is');
  assert.deepEqual(await run(new Map(), L, 2), [NEW], 'two quick clicks, one session');
  assert.deepEqual(await run(new Map([['4', { kind: 'term', name: 'protected' }]]), L), ['reveal 4']);
  assert.deepEqual(await run(new Map([['5', { kind: 'term', name: 'protected', exited: true }]]), L), [NEW]);
  assert.deepEqual(await run(new Map([['r', { kind: 'restore', name: 'protected' }]]), L), ['close r', NEW]);
  for (const bad of [{ refused: true }, null, new Error('x')]) assert.deepEqual(await run(new Map([['r', { kind: 'restore', name: 'protected' }]]), bad), ['toast protected.failed'], 'and the old tab stays');
  assert.deepEqual(await run(new Map(), { refused: true, why: 'x' }), ['toast protected.failedWhy'], 'with its reason, when there is one');
});

test('every start goes through the one check, and a protected one never falls back to another folder', () => {
  assert.equal(app.match(/glassShell\.ptySpawn\(/g)?.length, 1, 'a second way to start a session would skip the protection');
  const cp = grab(/^async function createPane\([\s\S]*?\n {2}oscPane = id;/m, 'createPane');
  assert.ok(cp.indexOf('protectedReopen(cmd)') > 0 && cp.indexOf('protectedReopen(cmd)') < cp.indexOf('ptySpawn('));
  assert.match(cp, /if \(l && l\.refused\) \{ toast\(t\('protected\.failedReopen'\) \+ \(l\.why \? ' ' \+ l\.why : ''\), PROTECTED_TOAST_MS\); return null; \}/);
  assert.match(cp, /ptySpawn\(\{[^}]*\bmustCwd\b/);
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  const guard = main.indexOf("if (opts.mustCwd && !usable(requested)) throw");
  assert.ok(guard > 0 && guard < main.indexOf('const cwd = [requested, aios.frameworkRoot(), os.homedir()]'));
});

test('it sits in the Running card, and the App holds no level, no rule and no card of its own', () => {
  assert.match(grab(/^function renderPulseRunning\(m\) \{[\s\S]*?\n\}/m, 'renderPulseRunning'), /if \(data\.protectedSession\) \{\n\s*const b = pbtn\(R, \{ emoji: 'shield', label: t\('protected\.open'\)/);
  assert.match(fs.readFileSync('src/main/panelHost.ts', 'utf8'), /type: 'running',\n[^\n]*\n\s*protectedSession: hasProtectedSession\(\),/);
  assert.doesNotMatch(fs.readFileSync('src/main/protectedSession.ts', 'utf8'), /--set\b/, 'it never changes the level of the computer');
  const srcs = ['renderer/app.js', 'renderer/index.html', 'src/preload/preload.ts',
    ...['src/main', 'src/core'].flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.ts')).map((f) => path.join(d, f)))];
  for (const f of srcs) {
    const s = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /pDefenses|pulse\.defenses|defenses\.edit|aios:defenses/, f);
    assert.doesNotMatch(s, /autoAllowBashIfSandboxed|allowUnsandboxedCommands|denyRead|denyWrite|allowWrite|allowedDomains/, `${f} names a sandbox rule`);
  }
  for (const l of ['en', 'es', 'pt-br', 'fr', 'el']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8')) as Record<string, string>;
    assert.deepEqual(Object.keys(j).filter((k) => /^(?:defenses|protected)\./.test(k)), ['protected.open', 'protected.openTip', 'protected.trust', 'protected.failed', 'protected.failedWhy', 'protected.failedReopen'], l);
  }
});
