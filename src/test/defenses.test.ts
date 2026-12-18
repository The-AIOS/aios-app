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
import { parseDefenseCheck, parseLoweringPlan, isGithubHost } from '../core/defenseLevel';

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

test('#617: an internet host beyond Raised\'s own is a hole on the card, and GitHub is named as one that can push', () => {
  const c = parseDefenseCheck(JSON.stringify({ ...FIXTURES.custom, extra_hosts: ['api.github.com', 'github.com', 'registry.npmjs.org', 7, ''] }));
  assert.deepEqual(c?.extraHosts, [
    { host: 'api.github.com', github: true }, { host: 'github.com', github: true }, { host: 'registry.npmjs.org', github: false },
  ], 'strings only, GitHub marked');
  assert.deepEqual(parseDefenseCheck(JSON.stringify(FIXTURES.raised))?.extraHosts, [], 'an older switch without the field: none');
  assert.equal(isGithubHost('raw.githubusercontent.com'), false, 'the update check\'s host is not GitHub itself');
  assert.equal(isGithubHost('GitHub.com'), true);
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.match(app, /for \(const x of c\.extraHosts \|\| \[\]\) C\.appendChild\(el\('div', 'psubempty', t\(x\.github \? 'defenses\.githubHole' : 'defenses\.hostHole', \{ host: x\.host \}\)\)\);/,
    'each extra host is listed, as text, beside the excluded commands');
  for (const l of ['en', 'es', 'pt-br', 'fr', 'el']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8')) as Record<string, string>;
    assert.ok(j['defenses.hostHole']?.includes('{host}') && j['defenses.githubHole']?.includes('{host}'), l);
  }
});

test('#199: the lowering list is the switch\'s own, read from its exit-3 answer', () => {
  const out = 'Lowering to Standard loosens:\n- permissions.deny: Bash(curl * | sh)\n- sandbox.enabled (back to unset)\nRun again with --yes to do it.\n';
  assert.deepEqual(parseLoweringPlan(out), ['permissions.deny: Bash(curl * | sh)', 'sandbox.enabled (back to unset)']);
  assert.deepEqual(parseLoweringPlan('Lowering to Standard loosens:\n  nothing (no rule of the switch is in the settings)\nRun again with --yes to do it.'), []);
  assert.deepEqual(parseLoweringPlan('- sandbox.enabled'), [], 'no heading, no list');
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

let clock = 1_000_000;
const tick = () => { clock += 11_000; };   // past the cooldown after a no
test('#199 main: raising is one call; a lowering needs main\'s own yes, which the window cannot give', { skip: process.platform === 'win32' }, async () => {
  const d = await import('../main/defenses');
  d.setDefensesClock(() => clock);
  fs.rmSync(path.join(sw, 'calls'), { force: true });
  setState('raised');
  assert.equal((await d.defensesRaise()).ok, true);
  assert.deepEqual(calls().map((c) => c.split(' | ')[0]), ['--set raised']);

  /* Before main installs its dialog, nothing confirms: the window asking is not enough. */
  fs.rmSync(path.join(sw, 'calls'), { force: true });
  assert.deepEqual(await d.defensesLower('standard'), { ok: false, lines: [], message: 'cancelled' });
  assert.deepEqual(calls().map((c) => c.split(' | ')[0]), ['--set standard'], 'the list was asked for; no --yes was run');

  /* The dialog says no (Cancel, Escape, closed): nothing is lowered. */
  tick();
  const shown: { kind: string; plan: string[] }[] = [];
  d.setLowerConfirm(async (kind, plan) => { shown.push({ kind, plan }); return false; });
  fs.rmSync(path.join(sw, 'calls'), { force: true });
  assert.equal((await d.defensesLower('standard')).message, 'cancelled');
  assert.deepEqual(shown, [{ kind: 'standard', plan: ['permissions.deny: Bash(curl * | sh)', 'sandbox.enabled (back to unset)'] }], 'the dialog was shown the switch\'s own list');
  assert.deepEqual(calls().map((c) => c.split(' | ')[0]), ['--set standard']);

  /* A dialog that throws is a no. */
  tick();
  d.setLowerConfirm(async () => { throw new Error('no window'); });
  assert.equal((await d.defensesLower('standard')).message, 'cancelled');

  /* Yes: exactly the kind asked for, once each. */
  tick();
  d.setLowerConfirm(async () => true);
  fs.rmSync(path.join(sw, 'calls'), { force: true });
  assert.equal((await d.defensesLower('standard')).ok, true);
  assert.equal((await d.defensesLower('update')).ok, true);
  assert.deepEqual(calls().map((c) => c.split(' | ')[0]), ['--set standard', '--set standard --yes', '--update-lower', '--update-lower --yes']);
  d.setLowerConfirm(async () => false);
});

test('#199 main: one lowering at a time; another is refused while its dialog is open, and for 10 s after a no', { skip: process.platform === 'win32', timeout: 10_000 }, async () => {
  const d = await import('../main/defenses');
  d.setDefensesClock(() => clock);
  tick();
  setState('raised');
  let release: (v: boolean) => void = () => {};
  let opened = 0;
  d.setLowerConfirm(() => { opened++; return new Promise<boolean>((res) => { release = res; }); });
  const first = d.defensesLower('standard');
  while (!opened) await new Promise((r) => setTimeout(r, 20));   // the first dialog is open
  assert.deepEqual(await d.defensesLower('standard'), { ok: false, lines: [], message: 'busy' }, 'a second while the first is open');
  assert.deepEqual(await d.defensesLower('update'), { ok: false, lines: [], message: 'busy' });
  assert.equal(opened, 1, 'only one dialog was ever opened');
  release(false);
  assert.equal((await first).message, 'cancelled');
  /* Straight after a no: refused, no dialog. */
  d.setLowerConfirm(async () => { opened++; return false; });
  clock += d.LOWER_AFTER_NO_MS - 1;
  assert.equal((await d.defensesLower('standard')).message, 'busy', 'reopened within 10 s of a no');
  assert.equal(opened, 1);
  clock += 2;
  assert.equal((await d.defensesLower('standard')).message, 'cancelled', 'after 10 s it is asked again');
  assert.equal(opened, 2);
  /* A yes leaves no cooldown. */
  tick();
  d.setLowerConfirm(async () => true);
  assert.equal((await d.defensesLower('standard')).ok, true);
  assert.equal((await d.defensesLower('update')).ok, true, 'a yes does not hold the next one');
  d.setLowerConfirm(async () => false);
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
  assert.match(main, /ipcMain\.handle\('defenses:lower', \(_e, kind: unknown\) => defenses\.defensesLower\(kind === 'update' \? 'update' : 'standard'\)\);/,
    'the window sends only a kind, one of two known values');
  assert.doesNotMatch(main, /defenses:lowerPlan|defenses:confirm/, 'no IPC through which the window could answer the question itself');
  const ask = main.slice(main.indexOf('defenses.setLowerConfirm('), main.indexOf('});', main.indexOf('defenses.setLowerConfirm(')));
  assert.match(ask, /dialog\.showMessageBox\(/, 'the yes is a native dialog in main');
  assert.match(ask, /buttons: \[t\('modal\.cancel'\), t\('defenses\.lowerConfirm'\)\],\n\s*defaultId: 0,\n\s*cancelId: 0,/, 'Cancel is the default and the Escape answer');
  assert.match(ask, /return r\.response === 1;/, 'only the Lower button is a yes');
  assert.match(fs.readFileSync('src/preload/preload.ts', 'utf8'), /defensesLower: \(kind\?: 'standard' \| 'update'\)/, 'the bridge takes a kind and nothing else');
  const flow = app.slice(app.indexOf('async function defensesLowerFlow('), app.indexOf('\n}\n', app.indexOf('async function defensesLowerFlow(')));
  assert.ok(flow.length > 100, 'found the lowering flow');
  assert.doesNotMatch(flow, /confirmModal\(/, 'the page does not ask: main does');
  assert.match(flow, /else if \(r && r\.message === DEFENSES_BUSY\) toast\(t\('defenses\.busy'\)\);/, 'a refused click says so: it never goes dead');
  assert.match(app, /const DEFENSES_BUSY = 'busy';/, 'the word main answers with');
  assert.match(flow, /window\.glassShell\.defensesLower\(upd \? 'update' : 'standard'\)/);
  const card = app.slice(app.indexOf('async function refreshDefenses()'), app.indexOf('async function defensesRaiseFlow()'));
  assert.match(card, /if \(c\.level !== 'lowered'\) \{/, 'no control while an update holds it lowered');
  assert.match(card, /if \(c\.level === 'raised'\) C\.appendChild\(el\('div', 'psubempty', t\('defenses\.raisedFor'\)\)\);/,
    'under Raised the card says what it is for, and the way out for a build');
  assert.match(card, /if \(c\.level === 'raised'\) \{[^}]*defensesLowerFlow\('update'\)/, 'under Raised, the operator lowers for an update here');
  assert.match(app, /else if \(msg\.type === 'defensesChanged'\) void refreshDefenses\(\);/);
  assert.match(app, /window\.addEventListener\('focus', \(\) => void refreshDefenses\(\)\);/);
  assert.match(main, /defenses\.watchDefenses\(\(\) => host\?\.postDefensesChanged\(\)\)/);
  const watch = fs.readFileSync('src/main/defenses.ts', 'utf8');
  assert.match(watch, /fs\.watch\(d,/, 'the folders are watched, never the files (an atomic replace ends a file watch)');
  for (const l of ['en', 'es', 'pt-br', 'fr', 'el']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8')) as Record<string, string>;
    for (const k of ['pulse.defenses', 'defenses.level.standard', 'defenses.level.raised', 'defenses.level.custom', 'defenses.level.lowered', 'defenses.lowerTitle', 'defenses.restart', 'defenses.busy', 'defenses.raisedFor']) {
      assert.ok(j[k], `${l}: ${k}`);
    }
  }
});
