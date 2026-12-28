/**
 * #199: Open a protected session, one button in the Running card. The framework prepares the folder and the rules
 * (`hooks/install/defenses.py --protected-session`); the App starts claude there, and there again on every reopen. A stand-in
 * script answers as the framework's does. What these tests hold is the direction of every failure: no answer, no session.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { cleanShell, firstCwd, parseProtectedPlan, protectedEnv, protectedOpenCmd, protectedResumeCmd, refusalReason, resumedId } from '../core/protectedSession';
import { nameStartedBy } from '@the-aios/surface-core/nameHolder';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp, what: string): string => {
  const m = re.exec(app);
  assert.ok(m, `could not find ${what} in renderer/app.js — did it get renamed?`);
  return m![0];
};
const ARGS = ['--settings', '/p q/s.json', '--tools', 'Bash,Read,Edit,Write', '--strict-mcp-config', '--no-chrome'];
const ENV = { PATH: '/usr/bin:/bin', HOME: '/h', TMPDIR: '/p q/tmp' };
const PLAN = { cwd: '/p q', args: ARGS, prompt: '/aios:protected', env: ENV };
const ID = '9bc4a958-1d48-410c-8164-5740280ec3d8';

test('only a complete answer is a plan', () => {
  const ok = { contract: 2, ...PLAN };
  assert.deepEqual(parseProtectedPlan(JSON.stringify(ok) + '\n'), PLAN);
  assert.ok(parseProtectedPlan(JSON.stringify({ ...ok, cwd: 'C:\\Users\\x\\p' })), 'a Windows folder');
  const bad: [string, object][] = [['the first contract, which had no environment', { contract: 1 }], ['another contract', { contract: 3 }], ['a relative folder', { cwd: 'p' }], ['no folder', { cwd: '' }],
    ['no flags', { args: [] }], ['a flag that is not text', { args: ['--tools', 1] }], ['a word before the first flag', { args: ['x', '--tools'] }],
    ['a line break in a flag', { args: ['--settings', '/a\nrm'] }], ['a prompt that is not a command', { prompt: 'hello' }], ['no prompt', { prompt: undefined }]];
  for (const [what, over] of bad) assert.equal(parseProtectedPlan(JSON.stringify({ ...ok, ...over })), null, what);
  for (const s of ['', 'null', '[]', 'Traceback (most recent call last):', JSON.stringify(ok) + '\n{}']) assert.equal(parseProtectedPlan(s), null, s);
});

test('a plan without a whole environment is no plan: the session would inherit the App\'s', () => {
  const ok = { contract: 2, ...PLAN };
  const bad: [string, unknown][] = [['none', undefined], ['a list', []], ['no PATH', { HOME: '/h', TMPDIR: '/t' }], ['no temporary folder', { PATH: '/b', HOME: '/h' }],
    ['a number', { ...ENV, N: 1 }], ['a line break', { ...ENV, N: 'a\nb' }], ['a name that is not one', { ...ENV, 'A B': 'x' }]];
  for (const [what, env] of bad) assert.equal(parseProtectedPlan(JSON.stringify({ ...ok, env })), null, what);
});

test('the commands: plain claude, flags quoted and closed off by --name or --resume', () => {
  const open = protectedOpenCmd(PLAN);
  assert.equal(open, "claude '--settings' '/p q/s.json' '--tools' 'Bash,Read,Edit,Write' '--strict-mcp-config' '--no-chrome' --name protected '/aios:protected'");
  assert.equal(nameStartedBy(open), 'protected', 'the name check still sees it');
  const re = protectedResumeCmd(`claude --dangerously-skip-permissions --add-dir '/r' --resume '${ID}' --name 'x' '--effort' 'high' 'go --settings on'`, PLAN);
  assert.equal(re, `claude '--settings' '/p q/s.json' '--tools' 'Bash,Read,Edit,Write' '--strict-mcp-config' '--no-chrome' --resume '${ID}' --name 'x' '--effort' 'high' 'go --settings on'`, 'what stood before --resume is gone');
});

test('a reopen that could undo the protection is refused', () => {
  for (const tail of ["'--settings' '/evil.json'", '--settings /evil.json', '--settings=/evil.json', '"--settings" /evil.json', "--''settings /evil.json", '-c', "--add-dir '/r'", '\\--settings /evil.json', '"$X"', '$Y', '"$(cat /task.md)"', 'hi; claude', "'open", '{--settings,/evil.json}', `--resume '${ID}'`, '--dangerously-skip-permissions'])
    assert.equal(protectedResumeCmd(`claude --resume '${ID}' ${tail}`, PLAN), null, tail);
  assert.equal(protectedResumeCmd("claude --name x 'hi'", PLAN), null);
});

test('a protected pane: the plan\'s environment and nothing inherited, in a shell that reads no startup file', () => {
  process.env.AIOS_TEST_KEY = 'made-up';
  try { assert.deepEqual(protectedEnv(PLAN), { ...ENV, CLAUDE_CODE_FORCE_SESSION_PERSIST: '1', AIOS_GLASS_TERM: '1', CLAUDE_AGENT_NAME: 'protected' }); }
  finally { delete process.env.AIOS_TEST_KEY; }
  assert.deepEqual(cleanShell((p) => p.startsWith('/bin/')), { shell: '/bin/zsh', args: ['-f'] });
  assert.deepEqual(cleanShell((p) => p === '/usr/bin/bash'), { shell: '/usr/bin/bash', args: ['--noprofile', '--norc'] });
  assert.equal(cleanShell(() => false), null, 'no shell known to start clean: nothing opens');
});

test('for real: keys exported in every startup file do not come back', (t) => {
  const s = cleanShell((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  if (process.platform === 'win32' || !s) return t.skip('no such shell here');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-199-home-'));
  try {
    for (const f of ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.bash_profile', '.bashrc', '.profile']) fs.writeFileSync(path.join(home, f), `export K_${f.slice(1)}=made-up\nalias claude=other\n`);
    const ask = (args: string[]): string => execFileSync(s.shell, args, { env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home }, input: 'env | grep ^K_; alias claude; echo asked\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    assert.match(ask(['-l']), /K_/, 'the control: a login shell does bring them back');
    const clean = ask([...s.args, '-i']);
    assert.match(clean, /asked/); assert.doesNotMatch(clean, /K_|other/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('which session a command reopens', () => {
  for (const c of [`claude --resume '${ID}'`, `claude --resume ${ID}`, `claude --resume=${ID}`, `claude --add-dir '/r' --resume "${ID}" --name 'x'`]) assert.equal(resumedId(c), ID, c);
  for (const c of ['claude --resume', "claude --name x 'hi'", '', "claude --resume --name 'x'"]) assert.equal(resumedId(c), '', c);
});

test('a refusal says why in one plain line, or nothing', () => {
  assert.equal(refusalReason('warning\ndefenses: no protected session was prepared: a b.\r\nmore'), 'A b.', 'it follows a full stop');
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
const good = (): void => answer(`print(${JSON.stringify(JSON.stringify({ contract: 2, ...PLAN, cwd: folder }))})`);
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
  for (const [what, body] of [['it fails after printing a plan', `print(${JSON.stringify(JSON.stringify({ contract: 2, ...PLAN, cwd: folder }))})\nsys.exit(3)`],
    ['it prints nothing', ''], ['the folder is not there', `print(${JSON.stringify(JSON.stringify({ contract: 2, ...PLAN, cwd: path.join(tmp, 'nope') }))})`]]) {
    answer(body); assert.deepEqual(await mod.openProtected(data), { refused: true, why: '' }, what);
  }
  {
    answer("sys.exit('defenses: no protected session was prepared: it needs Claude Code 9. Run: claude update')");
    assert.deepEqual(await mod.openProtected(data), { refused: true, why: 'It needs Claude Code 9. Run: claude update' }, 'the reason reaches the operator');
  }
  good();
  const l = await mod.openProtected(data);
  assert.ok('cmd' in l); assert.equal(l.cwd, folder); assert.match(l.cmd, /strict-mcp-config.* --name protected /);
  if (process.platform !== 'win32') {
    const s = mod.protectedStart(folder);
    assert.equal(s.cwd, folder); assert.equal(s.env.TMPDIR, ENV.TMPDIR); assert.ok(!('GLASS_FRAMEWORK_PATH' in s.env), 'nothing of the App\'s own');
  }
  for (const other of [fw, undefined, '']) assert.throws(() => mod.protectedStart(other), 'only the prepared folder');
  assert.equal((await import('../main/busCwd')).isBusCwdGranted(folder), false, 'no other session can be started in it');
  assert.deepEqual([...new Set(calls())], ['--protected-session --lang en'], 'never --set: the level of the computer is not the App\'s');
});

test('reopening: back in its folder with its flags, or not at all', async (t) => {
  if (!runnable) return t.skip('no stand-in framework here');
  good(); await mod.openProtected(data);
  const mine = transcript(ID, folder);
  const l = await mod.protectReopen(mine, data);
  assert.ok(l && 'cmd' in l); assert.equal(l.cwd, folder); assert.match(l.cmd, /strict-mcp-config.*--resume/);
  assert.deepEqual(await mod.protectReopen(mine + " '--settings' '/x.json'", data), { refused: true, why: '' }, 'a second --settings would replace the protection');
  assert.deepEqual(await mod.protectReopen("claude --resume 'bbbbbbbb-2222'", data), { refused: true, why: '', unknown: true }, 'it cannot be told, and it may be the protected one');
  fs.writeFileSync(path.join(tmp, 'claude', 'projects', 'p', 'dddddddd-4444.jsonl'), JSON.stringify({ picture: 'x'.repeat(700_000) }) + '\n' + JSON.stringify({ cwd: folder }));
  const big = await mod.protectReopen("claude --resume 'dddddddd-4444'", data);
  assert.ok(big && 'cmd' in big, 'a long first line does not hide where it started');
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
  assert.equal(await mod.protectReopen("claude --resume 'bbbbbbbb-2222'", path.join(tmp, 'never')), null, 'no transcript, on a computer that never had a protected session');
  assert.equal(calls().length, n, 'no script ran');
  const other = path.join(tmp, 'repo'); fs.mkdirSync(other);
  assert.equal(await mod.protectReopen(transcript('cccccccc-3333', other), data), null);
  answer('sys.exit(1)');
  assert.equal(await mod.protectReopen(transcript('cccccccc-3333', other), data), null, 'a broken script never closes a normal session');
});

/* ── the renderer ── */
test('the button: a live one is revealed, a restored one is replaced, a refusal opens nothing and says so', async () => {
  const src = grab(/^const PROTECTED_TOAST_MS = .*\nconst TRUST_TOAST_MS = .*\nlet openingProtected = false;\nasync function openProtected\(\) \{[\s\S]*?\n\}/m, 'openProtected');
  const run = async (panes: Map<string, unknown>, reply: unknown, clicks = 1): Promise<string[]> => {
    const log: string[] = [];
    await new Function('panes', 'setActive', 'closePane', 'createPane', 'toast', 'retireWhen', 't', 'window', 'n', `${src}\nreturn Promise.all(Array.from({ length: n }, () => openProtected()));`)(
      panes, (id: string) => log.push('reveal ' + id), (id: string) => { panes.delete(id); log.push('close ' + id); },
      async (o: object) => { log.push('create ' + JSON.stringify(o)); return 7; }, (m: string) => { log.push('toast ' + m); return m; }, (m: string) => log.push('until answered ' + m), (k: string) => k,
      { glassShell: { protectedOpen: async () => { if (reply instanceof Error) throw reply; return reply; } } }, clicks);
    return log;
  };
  const L = { cmd: 'C', cwd: '/p' }; const NEW = 'create {"name":"protected","cmd":"C","cwd":"/p","mustCwd":true}';
  assert.deepEqual(await run(new Map(), L), [NEW]);
  assert.deepEqual(await run(new Map(), { ...L, asksTrust: true }), [NEW, 'toast protected.trust', 'until answered protected.trust'], 'the first time, it says what the question is');
  assert.deepEqual(await run(new Map(), L, 2), [NEW], 'two quick clicks, one session');
  assert.deepEqual(await run(new Map([['4', { kind: 'term', name: 'protected' }]]), L), ['reveal 4']);
  assert.deepEqual(await run(new Map([['5', { kind: 'term', name: 'protected', exited: true }]]), L), [NEW]);
  assert.deepEqual(await run(new Map([['r', { kind: 'restore', name: 'protected' }]]), L), ['close r', NEW]);
  for (const bad of [{ refused: true }, null, new Error('x')]) assert.deepEqual(await run(new Map([['r', { kind: 'restore', name: 'protected' }]]), bad), ['toast protected.failed'], 'and the old tab stays');
  assert.deepEqual(await run(new Map(), { refused: true, why: 'x' }), ['toast protected.failedWhy'], 'with its reason, when there is one');
});

test('#431: the trust notice goes once the question is answered, and not before', () => {
  const src = grab(/^function trustAnswered\(id\) \{[\s\S]*?\n\}/m, 'trustAnswered');
  const answered = (pane: object | undefined, rows: object[] = []): boolean =>
    new Function('panes', 'pulse', `${src}\nreturn trustAnswered(7);`)(new Map(pane ? [[7, pane]] : []), { lastRunning: { running: rows } }) as boolean;
  const pane = { kind: 'term', sessionId: 's1' };
  assert.equal(answered({ kind: 'term' }), false, 'nothing registered yet: the question may not even be there');
  assert.equal(answered(pane, []), false);
  for (const status of ['idle', 'waiting', '', undefined]) assert.equal(answered(pane, [{ id: 's1', status }]), false, `registered and ${status}: it may still be open`);
  assert.equal(answered(pane, [{ id: 's2', status: 'busy' }]), false, 'another session at work says nothing');
  assert.equal(answered(pane, [{ id: 's1', status: 'busy' }]), true, 'Yes: it starts on its first prompt');
  assert.equal(answered({ ...pane, exited: true }), true, 'No: it ended');
  assert.equal(answered(undefined), true, 'the tab was closed');
});

test('#431: a notice closed early stops its watch, and one that ran out does too', () => {
  const src = grab(/^function retireWhen\(notice, done\) \{[\s\S]*?\n\}/m, 'retireWhen');
  const run = (states: { connected: boolean; done: boolean }[]): string[] => {
    const log: string[] = []; let tick = (): void => { /* set below */ }; let on = true;
    const notice = { isConnected: true }; let now = { connected: true, done: false };
    new Function('setInterval', 'clearInterval', 'retire', 'notice', 'done', `${src}\nretireWhen(notice, done);`)(
      (f: () => void) => { tick = f; return 1; }, () => { on = false; log.push('stop'); }, () => log.push('close'), notice, () => now.done);
    for (const s of states) { if (!on) break; now = s; notice.isConnected = s.connected; tick(); log.push('look'); }
    return log;
  };
  assert.deepEqual(run([{ connected: true, done: false }, { connected: true, done: true }, { connected: true, done: true }]), ['look', 'stop', 'close', 'look']);
  assert.deepEqual(run([{ connected: false, done: false }]), ['stop', 'close', 'look'], 'its own time ran out first');
});

test('every start goes through the one check, and a protected one never falls back to another folder', () => {
  assert.equal(app.match(/glassShell\.ptySpawn\(/g)?.length, 1, 'a second way to start a session would skip the protection');
  const cp = grab(/^async function createPane\([\s\S]*?\n {2}oscPane = id;/m, 'createPane');
  assert.ok(cp.indexOf('protectedReopen(cmd)') > 0 && cp.indexOf('protectedReopen(cmd)') < cp.indexOf('ptySpawn('));
  assert.match(cp, /if \(l && l\.refused\) \{ toast\(t\(l\.unknown \? 'protected\.unknownReopen' : 'protected\.failedReopen'\) \+ \(l\.why \? ' ' \+ l\.why : ''\), PROTECTED_TOAST_MS\); return null; \}/);
  assert.match(cp, /ptySpawn\(\{[^}]*\bmustCwd\b/);
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  const spawn = main.slice(main.indexOf("ipcMain.handle('pty:spawn'"), main.indexOf('const id = nextId++;'));
  for (const part of ['const held = opts.mustCwd ? protectedSession.protectedStart(opts.cwd) : null;', 'const shell = held?.shell ??', 'const cwd = held?.cwd ??', 'held?.args ??', 'env: held?.env ??']) assert.ok(spawn.includes(part), part);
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
    assert.deepEqual(Object.keys(j).filter((k) => /^(?:defenses|protected)\./.test(k)), ['protected.open', 'protected.openTip', 'protected.trust', 'protected.failed', 'protected.failedWhy', 'protected.failedReopen', 'protected.unknownReopen'], l);
  }
});
