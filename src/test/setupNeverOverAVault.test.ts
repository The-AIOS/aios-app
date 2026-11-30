/**
 * #208: Setup never runs over a folder that already holds a vault, and a framework path set on
 * purpose never falls back to ~/aios.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { planSetupCwd } from '../main/aios';

const home = '/Users/op';
function world(dirs: Record<string, number>, files: string[] = []) {
  return {
    isDir: (p: string) => p in dirs,
    exists: (p: string) => p in dirs || files.includes(p),
    entries: (p: string) => dirs[p] ?? 0,
  };
}

test('no framework path set: Setup goes to ~/aios, as for every newcomer', () => {
  assert.deepEqual(planSetupCwd({ configured: undefined, home, ...world({}) }), { dir: path.join(home, 'aios') });
  assert.deepEqual(planSetupCwd({ configured: '', home, ...world({ [path.join(home, 'aios')]: 0 }) }), { dir: path.join(home, 'aios') },
    'an empty ~/aios (made by an earlier Setup) is fine');
});

test('a framework path set on purpose is where Setup goes, even when it does not exist; never ~/aios', () => {
  const real = path.join(home, 'aios');
  const w = world({ [real]: 3, [path.join(real, 'vault')]: 12, [path.join(real, '.obsidian')]: 2 }, [path.join(real, 'CLAUDE.md')]);
  assert.deepEqual(planSetupCwd({ configured: '/tmp/aios-test-copy', home, ...w }), { dir: '/tmp/aios-test-copy' });
  assert.deepEqual(planSetupCwd({ configured: '~/dev/aios-scratch', home, ...w }), { dir: path.join(home, 'dev/aios-scratch') }, '~ is the home folder');
});

test('a folder that holds a vault but is not a framework is refused, in one sentence naming it', () => {
  const d = '/Users/op/Notes';
  for (const w of [
    world({ [d]: 4, [path.join(d, '.obsidian')]: 3 }),
    world({ [d]: 4, [path.join(d, 'vault')]: 7 }),
    world({ [d]: 4, [path.join(d, 'vault')]: 1, [path.join(d, 'vault', '.obsidian')]: 1 }),
  ]) {
    const r = planSetupCwd({ configured: d, home, ...w });
    assert.ok('refused' in r, JSON.stringify(r));
    assert.match((r as { refused: string }).refused, /\/Users\/op\/Notes/);
  }
  assert.deepEqual(planSetupCwd({ configured: d, home, ...world({ [d]: 1, [path.join(d, 'vault')]: 0 }) }), { dir: d }, 'an empty vault/ is not a vault');
});

test('the framework itself (CLAUDE.md) is never refused: Setup\'s later steps run there', () => {
  const d = path.join(home, 'aios');
  const w = world({ [d]: 9, [path.join(d, 'vault')]: 40, [path.join(d, '.obsidian')]: 2 }, [path.join(d, 'CLAUDE.md')]);
  assert.deepEqual(planSetupCwd({ configured: undefined, home, ...w }), { dir: d });
});

test('the wiring: main refuses before it creates or trusts anything, and both Setup buttons say it and stop', () => {
  const src = fs.readFileSync('src/main/aios.ts', 'utf8');
  const f = src.slice(src.indexOf('export function prepareSetupCwd('));
  assert.match(f, /if \('refused' in plan\) return plan;\s*try \{ fs\.mkdirSync\(plan\.dir/, 'refused before mkdir and trust');
  assert.match(f, /configured: storedFrameworkPath\(\) \|\| process\.env\.GLASS_FRAMEWORK_PATH, home: os\.homedir\(\)/);
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.equal([...app.matchAll(/const sc = await setupCwdOrSay\(\);\n\s*if \(sc\.refused\) return;/g)].length, 2);
  assert.match(app, /if \(r && typeof r === 'object' && typeof r\.refused === 'string'\) \{ toast\(r\.refused\);/);
  for (const l of ['en', 'es', 'pt-br', 'el', 'fr']) {
    const v = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8'))['setup.refusedVault'] as string;
    assert.ok(v && v.includes('{dir}'), l);
  }
});
