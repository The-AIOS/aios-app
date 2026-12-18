/**
 * #199: the Defenses card reads the framework's switch (`hooks/install/defenses.py`, The-AIOS/aios#346) and asks it to change the
 * level. These tests run main/defenses.ts against a stand-in switch in a scratch home and framework folder: it answers each flag
 * as the real one does (the shapes are its own, from aios#615) and records every call, so a lowering without the operator's
 * confirmation shows up as a `--yes` that should not be there.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseDefenseCheck, parseLoweringPlan, lowerConfirmed, LOWER_CONFIRM_MS } from '../core/defenseLevel';

/* One --check --json answer per level, in the switch's own shape. */
const NOTES = ['The sandbox confines Bash commands only.'];
const FIXTURES: Record<string, object> = {
  standard: { level: 'standard', since: null, missing: [], excluded_commands: [], connectors_asking: [], pending_pushes: 0, notes: NOTES, restart: 'Sandbox changes apply to new sessions; restart open sessions to have them take effect.' },
  raised: { level: 'raised', since: null, missing: [], excluded_commands: [], connectors_asking: ['Slack'], pending_pushes: 2, notes: NOTES, restart: 'r' },
  custom: { level: 'custom', since: null, missing: ['sandbox.enabled is not set', 'permissions.deny lacks Bash(gh auth token*)'], excluded_commands: ['docker'], connectors_asking: [], pending_pushes: 0, notes: NOTES, restart: 'r' },
  lowered: { level: 'lowered', since: '2026-12-17 22:30', missing: ['sandbox.enabled is not set'], excluded_commands: [], connectors_asking: [], pending_pushes: 0, notes: NOTES, restart: 'r' },
};

test('#199: the four levels are read as the switch says them; anything else is unknown, never a level', () => {
  for (const [lv, fx] of Object.entries(FIXTURES)) assert.equal(parseDefenseCheck(JSON.stringify(fx))?.level, lv, lv);
  assert.deepEqual(parseDefenseCheck(JSON.stringify(FIXTURES.custom))?.missing, ['sandbox.enabled is not set', 'permissions.deny lacks Bash(gh auth token*)']);
  assert.deepEqual(parseDefenseCheck(JSON.stringify(FIXTURES.custom))?.holes, ['docker'], 'an excluded command is a hole');
  assert.equal(parseDefenseCheck(JSON.stringify(FIXTURES.lowered))?.since, '2026-12-17 22:30');
  assert.equal(parseDefenseCheck(JSON.stringify(FIXTURES.raised))?.pendingPushes, 2);
  assert.deepEqual(parseDefenseCheck(JSON.stringify({ ...FIXTURES.raised, missing: ['x'] }))?.missing, [], 'a raised answer lists no differences');
  assert.equal(parseDefenseCheck(JSON.stringify({ ...FIXTURES.standard, since: 'x' }))?.since, undefined, 'only a lowered level has a since');
  for (const bad of ['', 'not json', '[]', '{}', '{"level":"locked"}', '{"level":"Raised"}', '{"level":5}', 'null']) assert.equal(parseDefenseCheck(bad), undefined, bad);
  const odd = parseDefenseCheck(JSON.stringify({ level: 'custom', missing: ['a', 7, null, ''], excluded_commands: 'docker', pending_pushes: -3 }));
  assert.deepEqual(odd?.missing, ['a']); assert.deepEqual(odd?.holes, []); assert.equal(odd?.pendingPushes, 0);
});

test('#199: the lowering list is the switch\'s own, read from its exit-3 answer', () => {
  const out = 'Lowering to Standard loosens:\n- permissions.deny: Bash(curl * | sh)\n- sandbox.enabled (back to unset)\nRun again with --yes to do it.\n';
  assert.deepEqual(parseLoweringPlan(out), ['permissions.deny: Bash(curl * | sh)', 'sandbox.enabled (back to unset)']);
  assert.deepEqual(parseLoweringPlan('Lowering to Standard loosens:\n  nothing (no rule of the switch is in the settings)\nRun again with --yes to do it.'), []);
  assert.deepEqual(parseLoweringPlan('- sandbox.enabled'), [], 'no heading, no list');
});

test('#199: a lowering is confirmed only by the token of the list just shown, within its time', () => {
  const held = { token: 'abc', at: 1000 };
  assert.equal(lowerConfirmed('abc', held, 1000 + 5000), true);
  assert.equal(lowerConfirmed('abd', held, 1500), false, 'another token');
  assert.equal(lowerConfirmed('', held, 1500), false);
  assert.equal(lowerConfirmed('abc', null, 1500), false, 'no list was shown');
  assert.equal(lowerConfirmed('abc', held, 1000 + LOWER_CONFIRM_MS + 1), false, 'a list shown too long ago');
  assert.equal(lowerConfirmed('abc', held, 999), false, 'a clock that went back');
});

/* The stand-in switch, in a scratch framework folder; HOME is scratch too, so nothing real is read or written. */
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-199-home-'));
const fw = path.join(home, 'aios');
const sw = path.join(fw, 'hooks', 'install');
fs.mkdirSync(sw, { recursive: true });
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GLASS_FRAMEWORK_PATH = fw;
process.env.CLAUDE_CODE_SESSION_ID = 'a-session-the-app-was-started-from';
const STUB = `import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
args = sys.argv[1:]
with open(os.path.join(here, 'calls'), 'a') as f: f.write(' '.join(args) + ' | SID=' + os.environ.get('CLAUDE_CODE_SESSION_ID', '-') + ' | AIOS_ROOT=' + os.environ.get('AIOS_ROOT', '') + '\\n')
state = open(os.path.join(here, 'state')).read().strip()
fx = json.load(open(os.path.join(here, 'fixtures.json')))
if args == ['--check', '--json']:
    print(fx[state] if state in fx else 'garbage')
elif args == ['--set', 'raised']:
    print('Raised.\\n+ sandbox.enabled = true\\nSandbox changes apply to new sessions; restart open sessions to have them take effect.')
elif args == ['--set', 'standard']:
    print('Lowering to Standard loosens:\\n- permissions.deny: Bash(curl * | sh)\\n- sandbox.enabled (back to unset)\\nRun again with --yes to do it.')
    sys.exit(3)
elif args == ['--set', 'standard', '--yes']:
    print('Standard. Loosened:\\n- sandbox.enabled (back to unset)')
elif args == ['--update-lower']:
    print('Lowering to Standard loosens:\\n- sandbox.enabled (back to unset)\\nRun again with --yes to do it.')
    sys.exit(3)
elif args == ['--update-lower', '--yes']:
    print('Lowered to Standard for this update; back to Raised when it ends. Loosened:\\n- sandbox.enabled (back to unset)')
else:
    sys.exit(9)
`;
fs.writeFileSync(path.join(sw, 'defenses.py'), STUB);
fs.writeFileSync(path.join(sw, 'fixtures.json'), JSON.stringify(Object.fromEntries(Object.entries(FIXTURES).map(([k, v]) => [k, JSON.stringify(v)]))));
const setState = (s: string) => fs.writeFileSync(path.join(sw, 'state'), s);
const calls = (): string[] => { try { return fs.readFileSync(path.join(sw, 'calls'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };

test('#199 main: the card shows each level the switch reports, and runs it with the App\'s framework folder', { skip: process.platform === 'win32' }, async () => {
  const d = await import('../main/defenses');
  const real = fs.realpathSync(fw);
  for (const lv of Object.keys(FIXTURES)) {
    setState(lv);
    const v = await d.defensesCheck();
    assert.equal(v.state, 'ok', JSON.stringify(v));
    assert.equal(v.state === 'ok' && v.check.level, lv);
  }
  assert.ok(calls().every((c) => c.endsWith(`AIOS_ROOT=${real}`)), 'the switch is told which framework folder the App uses');
  assert.ok(calls().every((c) => c.includes(' | SID=- | ')), 'and no session id: the App acts as the operator, never as a session');
  setState('unparseable');
  assert.equal((await d.defensesCheck()).state, 'unreadable', 'an answer it cannot read is not a level');
});

test('#199 main: raising is one call; lowering only after the list was shown, with its token, once', { skip: process.platform === 'win32' }, async () => {
  const d = await import('../main/defenses');
  fs.rmSync(path.join(sw, 'calls'), { force: true });
  setState('raised');
  assert.equal((await d.defensesRaise()).ok, true);
  assert.deepEqual(calls().map((c) => c.split(' | ')[0]), ['--set raised']);

  fs.rmSync(path.join(sw, 'calls'), { force: true });
  assert.deepEqual(await d.defensesLower('anything'), { ok: false, lines: [], message: 'not confirmed' }, 'no list shown: refused');
  const plan = await d.defensesLowerPlan();
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.plan, ['permissions.deny: Bash(curl * | sh)', 'sandbox.enabled (back to unset)']);
  assert.match(plan.token, /^[0-9a-f]{32}$/);
  assert.equal((await d.defensesLower('0'.repeat(32))).ok, false, 'another token: refused');
  assert.equal((await d.defensesLower(plan.token)).ok, false, 'a wrong try used up the shown list: show it again');
  const again = await d.defensesLowerPlan();
  assert.equal((await d.defensesLower(again.token)).ok, true, 'the shown list, confirmed');
  assert.equal((await d.defensesLower(again.token)).ok, false, 'a token confirms one lowering');
  assert.deepEqual(calls().map((c) => c.split(' | ')[0]), ['--set standard', '--set standard', '--set standard --yes'],
    'the switch saw exactly one lowering, after a list');
});

test('#199 main: lowering for an update is the operator\'s own action, with its own list, and its token runs only that kind', { skip: process.platform === 'win32' }, async () => {
  const d = await import('../main/defenses');
  fs.rmSync(path.join(sw, 'calls'), { force: true });
  setState('raised');
  const plan = await d.defensesLowerPlan('update');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.plan, ['sandbox.enabled (back to unset)']);
  assert.equal((await d.defensesLower(plan.token)).ok, true);
  const std = await d.defensesLowerPlan('standard');
  assert.equal((await d.defensesLower(std.token)).ok, true);
  assert.deepEqual(calls().map((c) => c.split(' | ')[0]), ['--update-lower', '--update-lower --yes', '--set standard', '--set standard --yes'],
    'each token runs the kind of lowering its list was shown for, and nothing else');
});

test('#199 main: without the switch, or without a framework, the card says so and runs nothing', { skip: process.platform === 'win32' }, async () => {
  const d = await import('../main/defenses');
  fs.renameSync(path.join(sw, 'defenses.py'), path.join(sw, 'defenses.py.off'));
  try {
    assert.deepEqual(await d.defensesCheck(), { state: 'unavailable', reason: 'no-switch' }, 'an older framework');
    assert.equal((await d.defensesRaise()).ok, false);
  } finally { fs.renameSync(path.join(sw, 'defenses.py.off'), path.join(sw, 'defenses.py')); }
});

test('#199: the App holds no permission or sandbox rule of its own; the switch owns them', () => {
  const files = ['renderer/app.js', ...['src/main', 'src/core'].flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.ts')).map((f) => path.join(d, f)))];
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /autoAllowBashIfSandboxed|allowUnsandboxedCommands|denyRead|denyWrite|allowWrite|allowedDomains/, `${f} names a sandbox rule`);
  }
  const main = fs.readFileSync('src/main/defenses.ts', 'utf8');
  assert.doesNotMatch(main, /writeFile|settings\.json'\)/, 'main/defenses.ts writes no settings itself');
});

test('#199 wiring: the card, its IPC, the lowering gate and the watch', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  assert.match(fs.readFileSync('renderer/index.html', 'utf8'), /<div id="pDefenses" class="pcard"><\/div>/);
  assert.match(app, /pDefenses: 'shield',/);
  assert.match(app, /\['pDefenses', 'pulse\.defenses'\]/, 'it can be hidden in Settings like every card');
  assert.match(main, /ipcMain\.handle\('defenses:lower', \(_e, token: unknown\) => defenses\.defensesLower\(typeof token === 'string' \? token : ''\)\);/);
  assert.match(main, /ipcMain\.handle\('defenses:lowerPlan', \(_e, kind: unknown\) => defenses\.defensesLowerPlan\(kind === 'update' \? 'update' : 'standard'\)\);/,
    'the kind is one of two known values, never a flag the renderer writes');
  assert.match(fs.readFileSync('src/main/defenses.ts', 'utf8'), /const r = await runSwitch\(\[\.\.\.PLAN_FLAGS\[held\.kind\], '--yes'\]\);/,
    'the confirmed lowering is the kind main held with the token');
  const flow = app.slice(app.indexOf('async function defensesLowerFlow('), app.indexOf('\n}\n', app.indexOf('async function defensesLowerFlow(')));
  assert.ok(flow.length > 100, 'found the lowering flow');
  assert.ok(flow.indexOf('defensesLowerPlan(') > 0 && flow.indexOf('defensesLowerPlan(') < flow.indexOf('confirmModal(') && flow.indexOf('confirmModal(') < flow.indexOf('defensesLower(plan.token)'),
    'the list is asked for, shown and confirmed before the lowering');
  assert.match(flow, /if \(!yes\) return;/, 'a cancel lowers nothing');
  const card = app.slice(app.indexOf('async function refreshDefenses()'), app.indexOf('async function defensesRaiseFlow()'));
  assert.match(card, /if \(c\.level !== 'lowered'\) \{/, 'no control while an update holds it lowered');
  assert.match(card, /if \(c\.level === 'raised'\) \{[^}]*defensesLowerFlow\('update'\)/, 'under Raised, the operator lowers for an update here');
  assert.match(app, /else if \(msg\.type === 'defensesChanged'\) void refreshDefenses\(\);/);
  assert.match(app, /window\.addEventListener\('focus', \(\) => void refreshDefenses\(\)\);/);
  assert.match(main, /defenses\.watchDefenses\(\(\) => host\?\.postDefensesChanged\(\)\)/);
  const watch = fs.readFileSync('src/main/defenses.ts', 'utf8');
  assert.match(watch, /fs\.watch\(d,/, 'the folders are watched, never the files (an atomic replace ends a file watch)');
  for (const l of ['en', 'es', 'pt-br', 'fr', 'el']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8')) as Record<string, string>;
    for (const k of ['pulse.defenses', 'defenses.level.standard', 'defenses.level.raised', 'defenses.level.custom', 'defenses.level.lowered', 'defenses.lowerTitle', 'defenses.restart']) {
      assert.ok(j[k], `${l}: ${k}`);
    }
  }
});
