/**
 * #199: Edit defenses, one button in the Running card. It opens a session named `defenses` on the framework's own command,
 * /aios:defenses (The-AIOS/aios#346), and that is all the App does: no card, no level read, no rule written, no dialog.
 * openDefenses() is run for real out of renderer/app.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp, what: string): string => {
  const m = re.exec(app);
  assert.ok(m, `could not find ${what} in renderer/app.js — did it get renamed?`);
  return m![0];
};

test('the button opens `claude --name defenses /aios:defenses`; a live one is revealed; a restored one is replaced', () => {
  const src = [grab(/^const ritual = .*$/m, 'ritual'), grab(/^function openDefenses\(\) \{[\s\S]*?\n\}/m, 'openDefenses')].join('\n');
  const run = (panes: Map<string, unknown>): string[] => {
    const log: string[] = [];
    new Function('panes', 'setActive', 'closePane', 'createPane', 'CLAUDE', 'shq', `${src}\nopenDefenses();`)(
      panes, (id: string) => log.push('reveal ' + id), (id: string) => { panes.delete(id); log.push('close ' + id); },
      (o: { name: string; cmd: string }) => log.push('create ' + o.name + ' | ' + o.cmd), 'claude', (s: string) => `'${s}'`);
    return log;
  };
  const NEW = "create defenses | claude --name defenses '/aios:defenses'";
  assert.deepEqual(run(new Map()), [NEW]);
  assert.deepEqual(run(new Map([['4', { kind: 'term', name: 'defenses' }]])), ['reveal 4'], 'never a second one');
  assert.deepEqual(run(new Map([['5', { kind: 'term', name: 'defenses', exited: true }]])), [NEW], 'an ended tab is not a session');
  assert.deepEqual(run(new Map([['r', { kind: 'restore', name: 'defenses' }]])), ['close r', NEW]);
  assert.doesNotMatch(src, /permission-mode|--yes|--set/, 'nothing is chosen for the operator');
});

test('it sits in the Running card, only with a framework that has the command', async () => {
  const card = grab(/^function renderPulseRunning\(m\) \{[\s\S]*?\n\}/m, 'renderPulseRunning');
  assert.match(card, /if \(data\.defenses\) \{\n\s*const b = pbtn\(R, \{ emoji: 'shield', label: t\('defenses\.edit'\)/);
  assert.match(fs.readFileSync('src/main/panelHost.ts', 'utf8'), /type: 'running',\n[^\n]*\n\s*defenses: aios\.hasDefensesCommand\(\),/);
  const fw = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-199-'));
  const was = process.env.GLASS_FRAMEWORK_PATH;
  process.env.GLASS_FRAMEWORK_PATH = fw;
  try {
    const { hasDefensesCommand, frameworkRoot } = await import('../main/aios');
    if (frameworkRoot() !== fs.realpathSync(fw)) return;   // this computer has a folder set in Settings, which wins over the env
    assert.equal(hasDefensesCommand(), false, 'an older framework: no button');
    fs.mkdirSync(path.join(fw, 'plugins', 'aios', 'commands'), { recursive: true });
    fs.writeFileSync(path.join(fw, 'plugins', 'aios', 'commands', 'defenses.md'), '# x');
    assert.equal(hasDefensesCommand(), true);
  } finally {
    if (was === undefined) delete process.env.GLASS_FRAMEWORK_PATH; else process.env.GLASS_FRAMEWORK_PATH = was;
    fs.rmSync(fw, { recursive: true, force: true });
  }
});

test('the App holds no level, no rule and no dialog of its own: no card, no Settings row, no IPC', () => {
  const srcs = ['renderer/app.js', 'renderer/index.html', 'src/preload/preload.ts',
    ...['src/main', 'src/core'].flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.ts')).map((f) => path.join(d, f)))];
  for (const f of srcs) {
    const s = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /pDefenses|pulse\.defenses|defenses:(check|raise|lower)|defenses\.py/, f);
    assert.doesNotMatch(s, /autoAllowBashIfSandboxed|allowUnsandboxedCommands|denyRead|denyWrite|allowWrite|allowedDomains/, `${f} names a sandbox rule`);
  }
  for (const l of ['en', 'es', 'pt-br', 'fr', 'el']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8')) as Record<string, string>;
    assert.deepEqual(Object.keys(j).filter((k) => /defenses/.test(k)), ['defenses.edit', 'defenses.editTip'], l);
  }
});
