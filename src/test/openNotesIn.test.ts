/**
 * "Open files in": three values (Reading, Live Preview, Edit). A new install starts in Live Preview,
 * a settings file that has no such key keeps reading as Reading, and an out-of-set write is refused.
 * Every path points at a temp folder: the framework root, HOME and Claude's own stores.
 */
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as aios from '../main/aios';

let tmp = '';
const saved: Record<string, string | undefined> = {};
const KEYS = ['GLASS_FRAMEWORK_PATH', 'HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'GLASS_CLAUDE_HOME', 'GLASS_CLAUDE_JSON'];

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-app-opennotesin-'));
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.HOME = tmp; process.env.USERPROFILE = tmp;
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude'); process.env.GLASS_CLAUDE_HOME = path.join(tmp, 'claude');
  process.env.GLASS_CLAUDE_JSON = path.join(tmp, 'claude.json');
});
after(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A fresh framework folder; `shell` is the settings file's content, or undefined for none. */
function framework(name: string, shell?: object): string {
  const root = path.join(tmp, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Test framework\n');
  if (shell) { fs.mkdirSync(path.join(root, '.glass'), { recursive: true }); fs.writeFileSync(path.join(root, '.glass', 'shell.json'), JSON.stringify(shell)); }
  process.env.GLASS_FRAMEWORK_PATH = root;
  return root;
}
const stored = (root: string) => JSON.parse(fs.readFileSync(path.join(root, '.glass', 'shell.json'), 'utf8'));

test("'live' survives shellSettings()", () => {
  framework('live', { openNotesIn: 'live' });
  assert.equal(aios.shellSettings().openNotesIn, 'live');
  framework('src', { openNotesIn: 'source' });
  assert.equal(aios.shellSettings().openNotesIn, 'source');
});

test('a missing key reads as rendered', () => {
  framework('missing', { showHints: false });
  assert.equal(aios.shellSettings().openNotesIn, 'rendered');
});

test('an unknown value reads as rendered', () => {
  framework('unknown', { openNotesIn: 'wysiwyg' });
  assert.equal(aios.shellSettings().openNotesIn, 'rendered');
});

test('a newcomer is seeded live, an upgrader is not', () => {
  const fresh = framework('newcomer');
  assert.equal(aios.shellSettings().openNotesIn, 'live', 'no settings file at all reads live before the seed runs');
  aios.seedClaudeDefaults();
  assert.equal(stored(fresh).openNotesIn, 'live', 'the newcomer decision is written down');
  assert.equal(aios.shellSettings().openNotesIn, 'live');

  const upgrader = framework('upgrader', { showHints: true });
  assert.equal(aios.shellSettings().openNotesIn, 'rendered', 'a settings file without the key is an upgrader');
  aios.seedClaudeDefaults();
  assert.equal(stored(upgrader).openNotesIn, undefined, 'seeding never gives an upgrader the new default');
  assert.equal(aios.shellSettings().openNotesIn, 'rendered');
});

test('setSetting refuses other values', () => {
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  const guard = (x: string) => /if \(key === 'openNotesIn' && value !== 'rendered' && value !== 'live' && value !== 'source'\) return aios\.shellSettings\(\);/.test(x);
  assert.ok(guard(main), 'an out-of-set openNotesIn is refused before it is stored');
  assert.equal(guard(main.replace(" && value !== 'live'", '')), false, 'negative control: dropping a value from the set is caught');
  assert.ok(main.indexOf("key === 'openNotesIn' && value") < main.indexOf('aios.setShellSetting(key, value);'), 'the guard runs before the write');
});

test('the Settings select offers all three, named as the viewer\'s buttons name them', () => {
  const app = fs.readFileSync('renderer/app.js', 'latin1');
  const opts = "[[t('viewer.rendered'), 'rendered'], [t('viewer.live'), 'live'], [t('viewer.edit'), 'source']]";
  assert.ok(app.includes(opts), 'Rendered, Live Preview, Edit, in that order, with the buttons\' own strings');
  assert.equal(app.includes(opts.replace("[t('viewer.live'), 'live'], ", '')), false, 'negative control');
  const buttons = /const bR = mk\(t\('viewer\.rendered'\), 'rendered'[^\n]*\n\s*const bL = [^\n]*mk\(t\('viewer\.live'\), 'live'[^\n]*\n\s*const bS = mk\(t\('viewer\.edit'\), 'source'/;
  assert.match(app, buttons, 'the buttons use the same three strings');
  /* The hint names the modes by those same names, in every locale, and no locale keeps a second set of names. */
  for (const loc of ['en', 'es', 'pt-br', 'el', 'fr']) {
    const b = JSON.parse(fs.readFileSync(`src/i18n/locales/${loc}.json`, 'utf8'));
    for (const k of ['viewer.rendered', 'viewer.live', 'viewer.edit']) {
      assert.ok(String(b[k] || '').trim(), `${loc} has ${k}`);
      assert.ok(b['settings.openNotesInHint'].includes(b[k]), `${loc}: the hint names "${b[k]}"`);
    }
    assert.deepEqual(Object.keys(b).filter((k) => k.startsWith('openNotesIn.')), [], `${loc}: no second set of mode names`);
  }
  assert.match(fs.readFileSync('renderer/i18n.js', 'utf8'), /"viewer\.live"/, 'the generated bundle carries them');
});

test('the viewer opens in the setting, narrowed by what the file can do', () => {
  const app = fs.readFileSync('renderer/app.js', 'latin1');
  assert.match(app, /let OPENNOTESIN = 'rendered';/);
  const line = /let mode = [^\n]*/.exec(app)![0];
  const want = "let mode = !renderable ? 'source' : file.editable === false ? 'rendered' : OPENNOTESIN === 'source' ? 'source' : OPENNOTESIN === 'live' && MD_EXT.test(name) ? 'live' : 'rendered';";
  assert.ok(line.startsWith(want), 'unsaveable → Reading, markdown + live → live, other renderable + live → Reading, none renderable → source');
  assert.equal(line.startsWith(want.replace('!renderable ?', 'false ?')), false, 'negative control');
});
