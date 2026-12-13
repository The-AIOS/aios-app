/**
 * #208: Setup never runs over a folder that already holds a vault, and a framework path set on
 * purpose never falls back to ~/aios.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as aios from '../main/aios';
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
  assert.match(f, /trustDirForClaude\(real\);\s*return \{ dir: real, partialClone: plan\.partialClone === true \};/, 'the case travels with the folder');
  for (const l of ['en', 'es', 'pt-br', 'el', 'fr']) {
    const v = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8'))['setup.refusedVault'] as string;
    assert.ok(v && v.includes('{dir}'), l);
  }
});

/* ── From the review: `~` is one folder everywhere, and an interrupted first Setup can be resumed ── */
import { expandHome, isFrameworkRemote, originUrl } from '../core/homePath';

test('`~`, `~/x` and, on Windows, `~\\x` are the home folder; anything else is resolved as given', () => {
  assert.equal(expandHome('~', '/Users/op', 'darwin'), '/Users/op');
  assert.equal(expandHome('~/dev/aios', '/Users/op', 'darwin'), '/Users/op/dev/aios');
  assert.equal(expandHome('~\\dev\\aios', 'C:\\Users\\op', 'win32'), 'C:\\Users\\op\\dev\\aios');
  assert.equal(expandHome('~/dev/aios', 'C:\\Users\\op', 'win32'), 'C:\\Users\\op\\dev\\aios');
  assert.equal(expandHome('/opt/aios', '/Users/op', 'darwin'), '/opt/aios');
  assert.equal(expandHome('~other/x', '/Users/op', 'darwin'), path.posix.resolve('~other/x'), 'another user\'s ~ is not expanded');
});

test('frameworkRoot() reads `~/dev/aios` from Settings as the same folder Setup builds in', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-208-home-'));
  const fw = path.join(home, 'dev', 'aios');
  fs.mkdirSync(fw, { recursive: true });
  fs.mkdirSync(path.join(home, '.aios'), { recursive: true });
  fs.writeFileSync(path.join(home, '.aios', 'app.json'), JSON.stringify({ frameworkPath: '~/dev/aios' }));
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, G: process.env.GLASS_FRAMEWORK_PATH };
  process.env.HOME = home; process.env.USERPROFILE = home; delete process.env.GLASS_FRAMEWORK_PATH;
  try {
    assert.equal(aios.frameworkRoot(), fs.realpathSync(fw));
    const plan = aios.planSetupCwd({ configured: '~/dev/aios', home, isDir: () => false, exists: () => false, entries: () => 0 });
    assert.deepEqual(plan, { dir: fw }, 'and Setup builds there');
  } finally {
    for (const [k, v] of [['HOME', before.HOME], ['USERPROFILE', before.USERPROFILE], ['GLASS_FRAMEWORK_PATH', before.G]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('an interrupted first Setup is resumed: a clone of the framework that stopped early, or only `.claude/`', () => {
  const d = path.resolve('/Users/op/aios');
  const git = path.join(d, '.git', 'config');
  const cfg = (url: string) => `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
  const plan = (files: Record<string, string>, names: string[]) => planSetupCwd({
    configured: d, home, isDir: (p) => p === d, exists: (p) => p === d || p in files, entries: () => names.length,
    readText: (p) => files[p], names: () => names,
  });
  for (const url of ['https://github.com/The-AIOS/aios.git', 'https://github.com/the-aios/aios', 'git@github.com:The-AIOS/aios.git', 'ssh://git@github.com/The-AIOS/aios.git']) {
    assert.deepEqual(plan({ [git]: cfg(url) }, ['.git']), { dir: d, partialClone: true }, `${url}: the setup session continues the clone (#290)`);
  }
  assert.deepEqual(plan({}, ['.claude']), { dir: d }, 'only an "allow always" left behind: the clone goes into it as before');
  for (const [what, files, names] of [
    ['a clone of the App, not the framework', { [git]: cfg('https://github.com/The-AIOS/aios-app.git') }, ['.git']],
    ['someone\'s fork', { [git]: cfg('https://github.com/someone/aios.git') }, ['.git']],
    ['a vault with its own repo', { [git]: cfg('git@github.com:op/notes.git') }, ['.git', '.obsidian', 'Daily']],
    ['.claude beside notes', {}, ['.claude', 'notes.md']],
  ] as const) {
    assert.ok('refused' in plan(files as Record<string, string>, [...names]), what);
  }
});

test('origin is read from .git/config, and only the framework repository counts', () => {
  assert.equal(originUrl('[remote "upstream"]\n\turl = a\n[remote "origin"]\n\turl = https://github.com/The-AIOS/aios.git\n'), 'https://github.com/The-AIOS/aios.git');
  assert.equal(originUrl('[core]\n'), '');
  for (const u of ['https://github.com/The-AIOS/aios-glass.git', 'https://evil.com/The-AIOS/aios.git', 'https://github.com/The-AIOS/aios.git.evil', ''])
    assert.equal(isFrameworkRemote(u), false, u);
});

test('a missing framework is named where Setup will put it, not as ~/aios', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-208-target-'));
  fs.mkdirSync(path.join(home, '.aios'), { recursive: true });
  fs.writeFileSync(path.join(home, '.aios', 'app.json'), JSON.stringify({ frameworkPath: '~/dev/aios' }));
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, G: process.env.GLASS_FRAMEWORK_PATH };
  process.env.HOME = home; process.env.USERPROFILE = home; delete process.env.GLASS_FRAMEWORK_PATH;
  try {
    assert.equal(aios.frameworkRoot(), undefined, 'the chosen folder does not exist yet');
    assert.equal(aios.frameworkTarget(), path.join(home, 'dev', 'aios'), 'but it is still where the framework goes');
  } finally {
    for (const [k, v] of [['HOME', before.HOME], ['USERPROFILE', before.USERPROFILE], ['GLASS_FRAMEWORK_PATH', before.G]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
  for (const loc of ['en', 'es', 'fr', 'pt-br', 'el']) {
    const msg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'i18n', 'locales', `${loc}.json`), 'utf8'))['setupCheck.frameworkMissing'];
    assert.ok(msg.includes('{dir}') && !msg.includes('~/aios'), `${loc}: the message names the folder in use`);
  }
});

/* ── #290: a resumed partial clone is continued, not cloned again ── */
function appFn(src: string, name: string): string {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, name);
  let depth = 0, i = src.indexOf('{', at);
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
  return src.slice(at, i + 1);
}

test('#290: the setup prompt tells the session to continue a partial clone, and says nothing otherwise', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const line = new Function(`${appFn(app, 'setupContinueCloneLine')}; return setupContinueCloneLine;`)() as (p: unknown) => string;
  assert.match(line(true), /partial clone of https:\/\/github\.com\/The-AIOS\/aios in this folder: continue it/);
  assert.match(line(true), /do not clone again/);
  assert.equal(line(false), '', 'an empty folder, or one holding only .claude/, gets today\'s prompt');
  assert.equal(line(undefined), '');
  assert.match(app, /follow the sequence in the "Reading this as Claude\?" block\. '\s*\+ setupContinueCloneLine\(sc\.partialClone\)/, 'the setup launch adds it right after the first sentence');
});

test('#290: setupCwdOrSay passes the folder and the partial-clone case from main, and nothing for a refusal', async () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const make = (answer: unknown) => {
    const toasts: string[] = [];
    const fn = new Function('window', 'toast', `${appFn(app, 'setupCwdOrSay').replace(/^function/, 'async function')}; return setupCwdOrSay;`)(
      { glassShell: { prepareSetupCwd: async () => answer } }, (m: string) => toasts.push(m)) as () => Promise<{ refused: boolean; cwd: string | null; partialClone: boolean }>;
    return { fn, toasts };
  };
  assert.deepEqual(await make({ dir: '/Users/op/aios', partialClone: true }).fn(), { refused: false, cwd: '/Users/op/aios', partialClone: true });
  assert.deepEqual(await make({ dir: '/Users/op/aios', partialClone: false }).fn(), { refused: false, cwd: '/Users/op/aios', partialClone: false });
  const r = make({ refused: 'that folder holds a vault' });
  assert.deepEqual(await r.fn(), { refused: true, cwd: null, partialClone: false });
  assert.deepEqual(r.toasts, ['that folder holds a vault']);
  assert.deepEqual(await make(null).fn(), { refused: false, cwd: null, partialClone: false }, 'no answer: no folder, no claim of a clone');
});
