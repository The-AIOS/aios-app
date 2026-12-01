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
  const w = world({ [real]: 3 }, [path.join(real, 'CLAUDE.md'), path.join(real, 'hooks', 'context', 'whoami')]);
  /* path.resolve: a configured absolute path is resolved, so on Windows /tmp/… is D:\tmp\… (the Windows leg caught it). */
  assert.deepEqual(planSetupCwd({ configured: '/tmp/aios-test-copy', home, ...w }), { dir: path.resolve('/tmp/aios-test-copy') });
  assert.deepEqual(planSetupCwd({ configured: '~/dev/aios-scratch', home, ...w }), { dir: path.join(home, 'dev/aios-scratch') }, '~ is the home folder');
});

test('fail closed: any non-empty folder that is not a real framework is refused, in one sentence naming it', () => {
  const d = path.resolve('/Users/op/Notes');   // as planSetupCwd resolves it, on every platform
  for (const [what, w] of [
    ['an Obsidian vault', world({ [d]: 4, [path.join(d, '.obsidian')]: 3 })],
    ['a vault with its own CLAUDE.md (CLAUDE.md alone is not a framework)', world({ [d]: 5, [path.join(d, '.obsidian')]: 3 }, [path.join(d, 'CLAUDE.md')])],
    ['a plain notes folder with no .obsidian (200 entries)', world({ [d]: 200 })],
    ['a folder holding only vault/', world({ [d]: 1, [path.join(d, 'vault')]: 7 })],
  ] as const) {
    const r = planSetupCwd({ configured: d, home, ...w });
    assert.ok('refused' in r, `${what}: ${JSON.stringify(r)}`);
    assert.ok((r as { refused: string }).refused.includes(d), (r as { refused: string }).refused);
  }
  assert.deepEqual(planSetupCwd({ configured: d, home, ...world({ [d]: 0 }) }), { dir: d }, 'an empty folder is fine');
});

test('a path that exists but is not a folder is refused, never passed on to a failing mkdir', () => {
  const f = path.resolve('/Users/op/aios-file');
  const r = planSetupCwd({ configured: f, home, isDir: () => false, exists: (p: string) => p === f, entries: () => 0 });
  assert.ok('refused' in r, JSON.stringify(r));
  assert.match((r as { refused: string }).refused, /aios-file/);
});

test('a real framework (CLAUDE.md and a framework-only file) is never refused: Setup\'s later steps run there', () => {
  const d = path.join(home, 'aios');
  for (const marker of [path.join(d, 'hooks', 'context', 'whoami'), path.join(d, '.claude-plugin', 'marketplace.json')]) {
    const w = world({ [d]: 9, [path.join(d, 'vault')]: 40, [path.join(d, '.obsidian')]: 2 }, [path.join(d, 'CLAUDE.md'), marker]);
    assert.deepEqual(planSetupCwd({ configured: undefined, home, ...w }), { dir: d }, marker);
  }
  assert.ok('refused' in planSetupCwd({ configured: undefined, home, ...world({ [d]: 2 }, [path.join(d, 'hooks', 'context', 'whoami')]) }),
    'a framework-only file without CLAUDE.md is not a framework either');
});

test('the wiring: main refuses before it creates or trusts anything, and both Setup buttons say it and stop', () => {
  const src = fs.readFileSync('src/main/aios.ts', 'utf8');
  const f = src.slice(src.indexOf('export function prepareSetupCwd('));
  assert.match(f, /if \('refused' in plan\) return plan;\s*try \{ fs\.mkdirSync\(plan\.dir/, 'refused before mkdir and trust');
  assert.match(f, /configured: storedFrameworkPath\(\) \|\| process\.env\.GLASS_FRAMEWORK_PATH, home: os\.homedir\(\)/);
  assert.match(f, /entries: \(p\) => \{ try \{ return fs\.readdirSync\(p\)[^\n]*\} catch \{ return 1; \}/, 'an unreadable folder counts as not empty');
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.equal([...app.matchAll(/const sc = await setupCwdOrSay\(\);\n\s*if \(sc\.refused\) return;/g)].length, 2);
  assert.match(app, /if \(r && typeof r === 'object' && typeof r\.refused === 'string'\) \{ toast\(r\.refused\);/);
  for (const l of ['en', 'es', 'pt-br', 'el', 'fr']) {
    const v = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8'))['setup.refusedVault'] as string;
    assert.ok(v && v.includes('{dir}'), l);
  }
});
