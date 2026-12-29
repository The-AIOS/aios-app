/**
 * #317: a restart brings back browser tabs (by their last http(s) URL, loaded only when opened) and the App's own pages
 * (by their '::' path, through the opener the menu uses), beside sessions, terminals and files. Runs the real functions
 * from renderer/app.js with the rest of the App replaced.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const fn = (re: RegExp, name: string) => { const m = re.exec(app); assert.ok(m, `${name} must be findable`); return m![0]; };
const SRC = {
  url: fn(/function browserRestoreUrl\(u\) \{[\s\S]*?\n\}/, 'browserRestoreUrl'),
  page: fn(/function restorablePage\(path\) \{[\s\S]*?\n\}/, 'restorablePage'),
  snap: fn(/function sessionsSnapshot\(\) \{[\s\S]*?\n\}/, 'sessionsSnapshot'),
  restore: fn(/async function restoreOthers\(saved, keepFront = null\) \{[\s\S]*?\n\}/, 'restoreOthers'),
};
const browserRestoreUrl = new Function(`${SRC.url} return browserRestoreUrl;`)() as (u: unknown) => string;

const OPENERS = ['openSettingsTab', 'openSetupTab', 'openPluginsTab', 'openDesignerTab', 'openShortcutsTab', 'openNextStepsTab'];
function pageFn(opened: string[]) {
  const stubs = OPENERS.map((n) => `function ${n}() { opened.push('${n}'); }`).join('\n');
  return new Function('opened', `${stubs}\n${SRC.page} return restorablePage;`)(opened) as (p: unknown) => (() => void) | null;
}

test('only an absolute http(s) URL is ever saved or reopened', () => {
  assert.equal(browserRestoreUrl('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
  assert.equal(browserRestoreUrl('http://localhost:3000/'), 'http://localhost:3000/');
  assert.equal(browserRestoreUrl('HTTPS://Example.com'), 'https://example.com/');
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'about:blank', 'example.com', 'https://', '', null, undefined, 42,
    'https://x/' + 'a'.repeat(5000)]) {
    assert.equal(browserRestoreUrl(bad), '', String(bad).slice(0, 40));
  }
});

test("the App's own pages: six reopen through their openers; Home, What's New and anything else never", () => {
  const opened: string[] = [];
  const restorablePage = pageFn(opened);
  for (const [path, opener] of [['::settings', 'openSettingsTab'], ['::setup', 'openSetupTab'], ['::plugins', 'openPluginsTab'],
    ['::designer', 'openDesignerTab'], ['::shortcuts', 'openShortcutsTab'], ['::nextsteps', 'openNextStepsTab']]) {
    const open = restorablePage(path);
    assert.ok(open, path);
    open!();
    assert.equal(opened.pop(), opener, path);
  }
  for (const no of ['::home', '::whatsnew', '::anything', 'settings', '', null, '/Users/x/notes.md']) assert.equal(restorablePage(no), null, String(no));
});

function snapshot(paneList: Array<[string, Record<string, unknown>, string?]>, front: string | null = null) {
  const panes = new Map(paneList.map(([id, p]) => [id, p]));
  const groupOf = new Map(paneList.filter(([, , g]) => g).map(([id, , g]) => [id, g!]));
  const tabGroups = new Map([['g1', { name: 'Research', color: 'blue', fold: {} }]]);
  const f = new Function('panes', 'tabOrder', 'active', 'tgOf', 'tabGroups', 'tgFold', 'opened',
    `${OPENERS.map((n) => `function ${n}() {}`).join('\n')}\n${SRC.url}\n${SRC.page}\n${SRC.snap} return sessionsSnapshot();`);
  return f(panes, { main: paneList.map(([id]) => id), term: [] }, { main: front, term: null }, (id: string) => groupOf.get(id), tabGroups,
    (g: { fold: object }) => g.fold, []);
}

test('the snapshot keeps browser tabs (last URL) and the App\'s pages, in order and in their groups; drops the rest', () => {
  const s = snapshot([
    ['t1', { kind: 'term', name: 'terminal', cwd: '/w' }],
    ['b1', { kind: 'browser', name: 'example.com', url: 'https://example.com/', at: 'https://example.com/docs/page' }, 'g1'],
    ['v1', { kind: 'view', path: '::settings' }],
    ['v2', { kind: 'view', path: '::home' }],
    ['v3', { kind: 'view', path: '::whatsnew' }],
    ['b2', { kind: 'browser', name: 'odd', url: 'file:///etc/hosts' }],
    ['b3', { kind: 'browser', name: 'fresh', url: 'https://example.org/' }],
    ['v4', { kind: 'view', path: '/w/notes.md' }, 'g1'],
    ['v5', { kind: 'view', path: '::plugins' }],
  ]);
  assert.deepEqual(s.others, [
    { kind: 'term', name: 'terminal', cwd: '/w' },
    { kind: 'browser', url: 'https://example.com/docs/page', name: 'example.com', group: 'g1' },
    { kind: 'page', path: '::settings' },
    { kind: 'browser', url: 'https://example.org/', name: 'fresh' },
    { kind: 'view', path: '/w/notes.md', group: 'g1' },
    { kind: 'page', path: '::plugins' },
  ]);
  assert.deepEqual(s.groups.map((g: { id: string }) => g.id), ['g1']);
  assert.equal(JSON.stringify(s).includes('file:'), false, 'a non-http(s) URL is never saved');
});

test('restore reopens them: browser tabs in the background, pages through their openers, focus kept; bad entries skipped', async () => {
  const calls: unknown[][] = [];
  const opened: string[] = [];
  const panes = new Map<string, Record<string, unknown>>();
  let seq = 0;
  const openBrowserPane = (url: string, label: string, opts: { background?: boolean }) => {
    calls.push(['browser', url, label, opts]); const id = 'b' + (++seq); panes.set(id, { kind: 'browser', url }); return id;
  };
  const stubs = OPENERS.map((n) => `function ${n}() { opened.push('${n}'); counter.behind = toolTabsBehind; const p = { '${n}': 0 }; }`).join('\n');
  const pathOf: Record<string, string> = { openSettingsTab: '::settings', openSetupTab: '::setup', openPluginsTab: '::plugins', openDesignerTab: '::designer', openShortcutsTab: '::shortcuts', openNextStepsTab: '::nextsteps' };
  const f = new Function('panes', 'tabGroups', 'opened', 'openBrowserPane', 'createPane', 'openViewer', 'snapshotFocus', 'restoreFocus',
    'tgAdopt', 'tgRepaint', 'persistSessions', 'pathOf', 'counter', 'setActive', 'zoneOf',
    `let tgPruneHold = 0; let toolTabsBehind = 0;\n${stubs.replace(/const p = \{ '(\w+)': 0 \};/g, "panes.set('p' + (++counter.n), { kind: 'view', path: pathOf['$1'] });")}\n${SRC.url}\n${SRC.page}\n${SRC.restore} return restoreOthers;`);
  const counter = { n: 0, behind: -1 };
  const restoreOthers = f(panes, new Map([['g1', {}]]), opened, openBrowserPane,
    async () => null, async () => {}, () => { calls.push(['snap']); return { main: 'home' }; }, (snap: unknown, id: unknown) => calls.push(['focus', snap, id]),
    () => {}, () => {}, () => {}, pathOf, counter, () => { calls.push(['front']); }, () => 'main');
  await restoreOthers({ others: [
    { kind: 'browser', url: 'https://example.com/docs', name: 'example.com', group: 'g1' },
    { kind: 'browser', url: 'javascript:alert(1)', name: 'x' },
    { kind: 'browser', url: 'https://example.org/' },
    { kind: 'page', path: '::settings' },
    { kind: 'page', path: '::home' },
    { kind: 'page', path: '::whatsnew' },
    { kind: 'page', path: '::nope' },
  ] });
  assert.deepEqual(calls.filter((c) => c[0] === 'browser'), [
    ['browser', 'https://example.com/docs', 'example.com', { background: true }],
    ['browser', 'https://example.org/', 'example.org', { background: true }],
  ], 'background tabs; the bad URL is never opened; a missing name falls back to the host');
  assert.deepEqual(opened, ['openSettingsTab'], "only a restorable page is opened; Home and What's New open on their own");
  assert.deepEqual(calls.filter((c) => c[0] !== 'browser'), [], 'a restored page never takes the front, so nothing has to be handed back');
  assert.equal(counter.behind, 1, 'the page opener runs with tool tabs opening behind (#359)');
  assert.equal(panes.get('b1')!.group, 'g1', 'the tab keeps its group');
});

test('wiring: a reopened browser tab loads only when first opened, and its address follows navigation', () => {
  const ob = fn(/function openBrowserPane\(url, label, \{ background = false \} = \{\}\) \{[\s\S]*?\n\}/, 'openBrowserPane');
  assert.match(ob, /if \(!background\) wv\.setAttribute\('src', url\);/, 'no src until woken');
  assert.match(ob, /if \(background\) paneObj\.wake = \(\) => \{ paneObj\.wake = null; wv\.setAttribute\('src', url\); \};/);
  assert.match(ob, /homePane\(id, paneObj, \{ fresh: !background \}\);\n\s*if \(!background\) setActive\(id\);\n\s*return id;/, 'no focus taken in the background');
  assert.match(ob, /wv\.addEventListener\('did-navigate', follow\);\n\s*wv\.addEventListener\('did-navigate-in-page', follow\);/);
  assert.match(ob, /const at = e && e\.isMainFrame !== false \? browserRestoreUrl\(e\.url\) : '';\n\s*if \(at && at !== paneObj\.at\) \{ paneObj\.at = at; persistSessions\(\); \}/, 'only a main-frame http(s) page is followed, and saved');
  const sa = fn(/function setActive\(id\) \{[\s\S]*?\n\}/, 'setActive');
  assert.match(sa, /if \(p\.kind === 'restore'\) \{ p\.behind = false; void materializeRestore\(id\); return; \}[^\n]*\n\s*if \(p\.kind === 'browser' && p\.wake\) p\.wake\(\);/, 'opening the tab is what loads it');
});

test("an App page or a file tab is saved the moment it opens, so a quit right after keeps it (0.18.3 hand test, A3)", () => {
  /* A quit writes only a save already pending, and setActive saves only for a session. Before this, Settings and the
     Marketplace opened after the last save were missing after a restart, although sessionsSnapshot() listed them. */
  const tool = fn(/function openToolTab\(key, titleText, build, opts\) \{[\s\S]*?\n\}/, 'openToolTab');
  const made = tool.indexOf('panes.set(id, paneObj);');
  assert.ok(made > 0, 'openToolTab registers its pane');
  assert.match(tool.slice(made), /setActive\(id\);[\s\S]*if \(restorablePage\(key\)\) persistSessions\(\);\n\}$/, 'a new restorable page is saved once it is open');
  const viewer = fn(/async function openViewer\(p(?:, o = \{\})?\) \{[\s\S]*?\n\}/, 'openViewer');   // the open verb adds options (contract 5)
  const vmade = viewer.indexOf('panes.set(id, paneObj);');
  assert.ok(vmade > 0, 'openViewer registers its pane');
  assert.match(viewer.slice(vmade), /setActive\(id\);\n\s*persistSessions\(\);[^\n]*\n\}$/, 'a new file tab is saved once it is open, whether it opens in front or behind');
  const sa = fn(/function setActive\(id\) \{[\s\S]*?\n\}/, 'setActive');
  assert.match(sa, /if \(p\.sessionId \|\| \[\.\.\.panes\.values\(\)\]\.some\(/, 'setActive saves which tab is in front (#363) only when there is a tab to save, so a first tab is still saved by its opener');
});

test('wiring: a tool tab opened while a restore runs is placed behind, never brought to the front (#359)', () => {
  const ot = fn(/function openToolTab\(key, titleText, build, opts\) \{[\s\S]*?\n\}/, 'openToolTab');
  assert.equal(ot.match(/if \(!toolTabsBehind\) setActive\(id\);/g)?.length, 2, 'both the reopen and the new tab respect it');
  assert.doesNotMatch(ot, /^\s*setActive\(id\);/m, 'no unconditional setActive left');
  const ro = fn(/async function restoreOthers\(saved, keepFront = null\) \{[\s\S]*?\n\}/, 'restoreOthers');
  assert.match(ro, /toolTabsBehind\+\+;\n\s*try \{ restorablePage\(o\.path\)\(\); \} finally \{ toolTabsBehind--; \}/);
});

/* ── #363: the tab that was in front comes back in front, whatever its kind ── */
test('#363: the snapshot marks the tab in front of its half, and no other', () => {
  const list: Array<[string, Record<string, unknown>]> = [
    ['b1', { kind: 'browser', name: 'x', url: 'https://example.com/' }], ['v1', { kind: 'view', path: '::settings' }],
    ['v2', { kind: 'view', path: '/w/notes.md' }], ['t1', { kind: 'term', name: 'terminal' }], ['v0', { kind: 'view', path: '::home' }]];
  const fronts = (id: string | null): unknown[] => snapshot(list, id).others.filter((o: { front?: boolean }) => o.front).map((o: { kind: string }) => o.kind);
  assert.deepEqual([fronts('b1'), fronts('v1'), fronts('v2'), fronts('t1')], [['browser'], ['page'], ['view'], ['term']]);
  assert.deepEqual([fronts('v0'), fronts(null)], [[], []], 'Home in front: nothing covers it after a restart');
});

async function restored(others: object[], keepFront: string | null = null): Promise<string[]> {
  const log: string[] = [];
  const panes = new Map<string, Record<string, unknown>>([['live', { kind: 'term', zone: 'term' }]]);
  const add = (id: string, p: Record<string, unknown>): string => { panes.set(id, p); return id; };
  const f = new Function('panes', 'tabGroups', 'openBrowserPane', 'createPane', 'openViewer', 'openSettingsTab', 'setActive', 'zoneOf', 'noop',
    `let tgPruneHold = 0; let toolTabsBehind = 0; const tgAdopt = noop, tgRepaint = noop, persistSessions = noop;\n${OPENERS.filter((n) => n !== 'openSettingsTab').map((n) => `function ${n}() {}`).join('\n')}\n${SRC.url}\n${SRC.page}\n${SRC.restore} return restoreOthers;`);
  await f(panes, new Map(), (url: string) => add('browser', { kind: 'browser', url, zone: 'main' }),
    async (o: { background?: boolean }) => { assert.equal(o.background, true); return add('term', { kind: 'term', zone: 'term' }); },
    async (p: string, o: { background?: boolean }) => { log.push('file behind ' + !!(o && o.background)); add('file', { kind: 'view', path: p, zone: 'main' }); },
    () => add('page', { kind: 'view', path: '::settings', zone: 'main' }),
    (id: string) => log.push('front ' + id), (p: { zone: string }) => p.zone, () => { /* stub */ })({ others }, keepFront);
  return log;
}
test('#363: every tab comes back behind, then the one that was in front comes forward', async () => {
  const B = { kind: 'browser', url: 'https://example.com/' }, P = { kind: 'page', path: '::settings' }, V = { kind: 'view', path: '/w/notes.md' }, T = { kind: 'term', name: 'terminal' };
  assert.deepEqual(await restored([{ ...B, front: true }, P, V]), ['file behind true', 'front browser'], 'not the last file tab');
  assert.deepEqual(await restored([B, { ...P, front: true }, V]), ['file behind true', 'front page']);
  assert.deepEqual(await restored([{ ...V, front: true }, B, P]), ['file behind true', 'front file']);
  assert.deepEqual(await restored([B, P, V]), ['file behind true'], 'a session or Home was in front: nothing here takes it');
  assert.deepEqual(await restored([{ ...B, front: true }, V, { ...T, front: true }]), ['file behind true', 'front browser', 'front term'], 'one for each half');
  assert.deepEqual(await restored([{ ...B, front: true }, { ...T, front: true }], 'live'), ['front browser'], 'never in the half of a terminal that is still running (#359)');
});

/* Sessions come back beside the other tabs, and take longer: they must not end up over the one that was in front. The real
   offer, sequence and hand-over, for both ways a launch brings sessions back. */
const LAUNCH = [fn(/const otherWasInFront = [\s\S]*?;\n/, 'otherWasInFront'), fn(/async function offerRestore\(\) \{[\s\S]*?\n\}/, 'offerRestore'),
  fn(/async function materializeRestore\(id\) \{[\s\S]*?\n\}/, 'materializeRestore'), fn(/const zoneOf = [^\n]*\n/, 'zoneOf'), SRC.restore].join('\n');
async function launch(o: { unattended: boolean; split: boolean; others: object[]; active?: string; sessions?: string[]; click?: string }): Promise<Record<string, string | null>> {
  const panes = new Map<string, Record<string, unknown>>(); const active: Record<string, string | null> = { main: null, term: null };
  const saved = { active: o.active ?? '', others: o.others, sessions: (o.sessions ?? ['s1']).map((sessionId) => ({ sessionId, name: sessionId })) };
  const soon = () => new Promise((r) => setTimeout(r, 2));
  let started: Promise<unknown> = Promise.resolve();
  const f = new Function('panes', 'active', 'restoreOnLaunch', 'UNATTENDED', 'split', 'env', `
    const { soon, saw } = env; const noop = () => {}; let tgPruneHold = 0, toolTabsBehind = 0; const tabGroups = new Map(), tabOrder = { main: [], term: [] }, liveAdoption = null, CLAUDE = 'claude';
    const tgAdopt = noop, tgRepaint = noop, persistSessions = noop, toast = noop, paintStrip = noop, chatSkinSessionChanged = noop, shq = (x) => x, t = (k) => k;
    const window = { glassShell: { locateSessions: async (ids) => Object.fromEntries(ids.map((i) => [i, { exists: true, live: false }])), sessionHolder: async () => null } }, resumeCmd = async (id) => 'claude --resume ' + id;
    const checkModal = async (_t, items) => items.map((i) => i.value);
    const setActive = (id) => { const p = panes.get(id); if (p.kind === 'restore') { p.behind = false; void materializeRestore(id); return; } active[zoneOf(p)] = id; };
    const closePane = (id) => { const p = panes.get(id); panes.delete(id); if (active[zoneOf(p)] === id) active[zoneOf(p)] = null; };
    const createRestoreTab = (s) => { const id = 'tab-' + s.sessionId; panes.set(id, { kind: 'restore', name: s.name, sessionId: s.sessionId, behind: s.behind === true }); return id; };
    const createPane = async ({ name, cmd, background }) => { const id = cmd ? 'run-' + name : 'term'; if (cmd) { saw(name); await soon(); await soon(); }
      const was = { ...active }; panes.set(id, { kind: 'term', exited: false }); const z = zoneOf(panes.get(id)); active[z] = background && was[z] ? was[z] : id; return id; };
    const openViewer = async (path) => { await soon(); panes.set('file', { kind: 'view', path }); };
    const openBrowserPane = () => { panes.set('browser', { kind: 'browser' }); active.main = 'browser'; return 'browser'; };
    const browserRestoreUrl = (u) => u, restorablePage = () => null;
    const materializeInSequence = async (ids) => { for (const id of ids) await materializeRestore(id); };
    ${LAUNCH}
    return { offerRestore, setActive };`)(panes, active, saved, o.unattended ? 'summary' : 'off', o.split, {
    soon, saw: (name: string) => { if (o.click === name) started = started.then(() => f.setActive('tab-' + name)); } }) as { offerRestore(): Promise<void>; setActive(id: string): void };
  await f.offerRestore(); await started;
  for (let i = 0; i < 25; i++) await soon();
  return active;
}
test('#363: a session that comes back starts behind the tab that was in front of its half', async () => {
  const T = { kind: 'term', name: 'terminal', front: true }, V = { kind: 'view', path: '/w/notes.md', front: true };
  for (const unattended of [false, true]) {
    const s = { unattended, sessions: ['s1', 's2'] }, how = unattended ? 'unattended' : 'offer';
    assert.equal((await launch({ ...s, split: true, others: [T] })).term, 'term', how + ': a plain terminal, in the terminal half');
    assert.equal((await launch({ ...s, split: false, others: [V] })).main, 'file', how + ': a file, with one half');
    const both = await launch({ ...s, split: true, others: [V], active: 's1' });
    assert.deepEqual([both.main, both.term], ['file', 'run-s1'], how + ': the file in its half, the session in the other');
    assert.equal((await launch({ ...s, split: false, others: [{ ...V, front: false }], active: 's2' })).main, 'run-s2', how + ': the session that was in front is in front');
  }
  assert.equal((await launch({ unattended: false, split: true, others: [T], click: 's1' })).term, 'run-s1', 'opened by hand while it starts: it comes to the front');
});

test('#363: a tab that opened behind hands the view back, and never starts a tab not yet reopened', () => {
  const run = (kind: string) => {
    const log: string[] = []; const active: Record<string, string | null> = { main: 'home', term: 'new' };
    const panes = new Map([['home', { kind: 'view' }], ['old', { kind }], ['new', { kind: 'term' }]]);
    new Function('panes', 'active', 'setActive', 'setVisible', 'document', `${fn(/function restoreFocus\(snap, exceptId\) \{[\s\S]*?\n\}/, 'restoreFocus')} restoreFocus({ main: 'home', term: 'old', el: null }, 'new');`)(
      panes, active, (id: string) => { log.push('open ' + id); }, (z: string) => { log.push('show ' + z + ' ' + active[z]); }, {});
    return log;
  };
  assert.deepEqual(run('restore'), ['show term old'], 'shown again as it was, not started');
  assert.deepEqual(run('term'), ['open old'], 'a running tab goes through setActive, as every switch does');
});
