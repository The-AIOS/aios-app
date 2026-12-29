/**
 * The daily note's `## Agents can handle` section, run against the framework's shared cases.
 *
 * `/today` writes the section; this App and Glass parse it. The two parsers were the same text
 * and agreed with each other, and neither was ever run against the line `/today` is told to
 * write: every parser test used a bold label, the template has none. So the template line never
 * matched its own task checked in another section, and a project wikilink in the task text was
 * dispatched as the agent.
 *
 * The fixture is a byte-identical copy of the framework's
 * `tests/fixtures/agents-can-handle.cases.json`, pinned to the hash the framework pins too. The
 * copy and the pin are a stopgap: the cases file moves into the surfaces' shared package when
 * that exists, and both go away then. Until then, a change to the cases lands in the framework
 * first, and this copy and PIN move with it.
 *
 * Set AIOS_FRAMEWORK_SRC to a framework checkout to also compare the copy against the original.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as aios from '../main/aios';

const REPO = path.join(__dirname, '..', '..');
const FIX = path.join(REPO, 'src', 'test', 'fixtures', 'agents-can-handle.cases.json');
const PIN = '1fab9364afa50166a71f4d2eb5d5c98acde903970fcbc8576e55eecbf3b8cbf0';

interface Expected { task: string; agents: string[]; command?: string; arg?: string }
interface Case { case: string; note: string[]; expect: { count: number; suggestions: Expected[] } }

const raw = fs.readFileSync(FIX, 'utf8').replace(/\r\n/g, '\n');
const fx = JSON.parse(raw) as { cases: Case[] };

test('the cases file is the framework\'s, unedited', () => {
  assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), PIN,
    'src/test/fixtures/agents-can-handle.cases.json differs from the pinned copy: change it in the framework first, then copy it here and move PIN');
  assert.ok(fx.cases.length >= 30);
});

test('the copy matches a framework checkout, when one is named', (t) => {
  const src = process.env.AIOS_FRAMEWORK_SRC;
  if (!src) { t.skip('AIOS_FRAMEWORK_SRC not set'); return; }
  const theirs = fs.readFileSync(path.join(src, 'tests', 'fixtures', 'agents-can-handle.cases.json'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(raw, theirs, 'the framework\'s cases file moved: copy it here and move PIN');
});

for (const c of fx.cases) {
  test(`agents can handle: ${c.case}`, () => {
    const got = aios.parseAgentSection(c.note.join('\n')).map((s) => {
      const o: Expected = { task: s.task, agents: s.agents };
      if (s.command !== undefined) o.command = s.command;
      if (s.arg !== undefined) o.arg = s.arg;
      return o;
    });
    assert.deepEqual(got, c.expect.suggestions);
    assert.equal(got.length, c.expect.count);
  });
}

// ── dispatching a suggestion stamps its line ────────────────────────────────
//
// Glass stamps 🚀 on each line it hands to an agent, so the count drops and the line cannot be
// handed out twice. The App typed the command into a session and stamped nothing.

const ROCKET = '\u{1F680}';
const stamp = aios.stampAgentLine;

const NOTE = [
  '## Today I ship',
  '- [ ] Draft the deck',
  '- 🤖 Draft the deck _(→ agent: [[deck-builder]])_',
  '',
  '## Agents can handle',
  '- 🤖 Draft the deck _(→ agent: [[deck-builder]])_',
  '- 🤖 Ingest the keynote _(→ command: `/aios:ingest`)_',
  '',
  '## Radar',
].join('\n');

test('stampAgentLine: stamps the line inside the section and nothing else', () => {
  const line = '- 🤖 Draft the deck _(→ agent: [[deck-builder]])_';
  const out = stamp(NOTE, line);
  assert.ok(out, 'a line in the section is stamped');
  const lines = out!.split('\n');
  assert.equal(lines[5], line + ' ' + ROCKET, 'the section line carries the stamp');
  assert.equal(lines[2], line, 'the same text outside the section is left alone');
  assert.equal(out!.split(ROCKET).length - 1, 1, 'exactly one stamp');
  assert.deepEqual(aios.parseAgentSection(out!).map((s) => s.task), ['Ingest the keynote']);
});

test('stampAgentLine: a line already stamped, or not in the section, changes nothing', () => {
  const line = '- 🤖 Draft the deck _(→ agent: [[deck-builder]])_';
  const once = stamp(NOTE, line)!;
  assert.equal(stamp(once, line), null, 'the line is gone from the open set: no second stamp');
  assert.equal(stamp(NOTE, '- 🤖 Not there _(→ agent: [[x]])_'), null);
  assert.equal(stamp(NOTE, '- [ ] Draft the deck'), null, 'a task outside the section is never stamped');
});

test('stampAgentLine: keeps the note\'s line endings', () => {
  const crlf = NOTE.replace(/\n/g, '\r\n');
  const out = stamp(crlf, '- 🤖 Ingest the keynote _(→ command: `/aios:ingest`)_')!;
  assert.ok(out.includes('`/aios:ingest`)_ ' + ROCKET + '\r\n'));
  assert.equal(out.replace(' ' + ROCKET, ''), crlf, 'nothing else moved');
});

let root = '';
let notePath = '';
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-app-stamp-'));
  const d = new Date();
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  notePath = path.join(root, 'vault', '01 - calendar', iso.slice(0, 7), `${iso}.md`);
  fs.mkdirSync(path.dirname(notePath), { recursive: true });
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Test framework\n');
});

test('stampAgentSuggestion: the dispatched line leaves the list and the count', () => {
  const prev = process.env.GLASS_FRAMEWORK_PATH;
  process.env.GLASS_FRAMEWORK_PATH = root;
  try {
    fs.writeFileSync(notePath, NOTE);
    const open = aios.listAgentSuggestions();
    assert.equal(open.length, 2);
    const fn = aios.stampAgentSuggestion;
    assert.equal(fn(open[0].raw), true);
    assert.deepEqual(aios.listAgentSuggestions().map((s) => s.task), ['Ingest the keynote']);
    assert.equal(fn(open[0].raw), false, 'dispatching it again finds nothing to stamp');
    assert.equal(fs.readFileSync(notePath, 'utf8').split(ROCKET).length - 1, 1);
    const old = path.join(path.dirname(notePath), '..', '2020-01', '2020-01-02.md');
    fs.mkdirSync(path.dirname(old)); fs.renameSync(notePath, old);
    assert.deepEqual(aios.listAgentSuggestions(), [], 'with no note for today, an older one hands out nothing');
    assert.equal(fn('- 🤖 Ingest the keynote _(→ command: `/aios:ingest`)_'), false);
  } finally {
    if (prev === undefined) delete process.env.GLASS_FRAMEWORK_PATH; else process.env.GLASS_FRAMEWORK_PATH = prev;
  }
});

// The page's own functions are EXECUTED out of renderer/app.js.
const app = fs.readFileSync(path.join(REPO, 'renderer', 'app.js'), 'utf8');

test('the stamp is wired end to end: one channel name, and the badge is re-posted', () => {
  const main = fs.readFileSync(path.join(REPO, 'src', 'main', 'main.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(REPO, 'src', 'preload', 'preload.ts'), 'utf8');
  const handler = /ipcMain\.handle\('aios:stampSuggestion',[^\n]*/.exec(main);
  assert.ok(handler, 'main.ts handles aios:stampSuggestion');
  assert.match(handler![0], /aios\.stampAgentSuggestion\(/);
  assert.match(handler![0], /; if \(r\) host\?\.postState\(\); return r; \}\);$/, 'the count is displayed state: re-post it when a line was stamped');
  assert.match(preload, /aiosStampSuggestion: \(raw: string\)[^\n]*ipcRenderer\.invoke\('aios:stampSuggestion', raw\)/);
  assert.match(app, /window\.glassShell\.aiosStampSuggestion\(s\.raw\)/);
});

// runWhere tells its caller whether anything was handed over. EXECUTED, path by path: a regex
// over its source cannot tell `return true` from a path that falls off the end.
function runWhereHarness(mode: string, live: string[], choice: string | null, openPane: string | null, box = 'empty') {
  const m = /async function runWhere\(slash, name\) \{[\s\S]*?\n\}/.exec(app);
  if (!m) assert.fail('runWhere must be findable in renderer/app.js');
  const tmux = /const inTmux = .*\n/.exec(app)![0] + /function tellTmux\([\s\S]*?\n\}/.exec(app)![0] + '\n' + /function boxHasDraft\([\s\S]*?\n\}/.exec(app)![0] + '\n' + /function heldByDraft\([\s\S]*?\n\}/.exec(app)![0] + '\n';
  const did: string[] = [];
  const panes = new Map<string, { exited: boolean }>();
  if (openPane) panes.set('p1', { exited: false });
  const run = new Function(
    'window', 'pulse', 'runInPrimary', 't', 'statusInfo', 'listModal', 'createPane', 'CLAUDE', 'shq', 'byName', 'panes', 'submitToPty', 'setActive', 'untypable', 'promptBoxState', 'toast',
    tmux + m[0] + '\nreturn runWhere;',
  )(
    { glassShell: { shellConfig: async () => ({ terminalMode: mode }) } },
    { lastRunning: { running: live.map((name) => ({ name, status: 'idle' })) } },
    async () => { did.push('primary'); return true; },
    (k: string) => k, () => ({ label: '' }), async () => choice,
    () => { did.push('pane'); }, 'claude', (x: string) => x,
    (n: string) => (openPane === n ? ['p1'] : null), panes,
    () => { did.push('typed'); }, () => undefined, () => false, () => box, (k: string) => { did.push(k); },
  ) as (slash: string, name: string) => Promise<unknown>;
  return { run, did };
}

for (const [what, mode, live, choice, open, want, did, box] of [
  ['no live session: runs in the primary', 'ask', [], null, null, true, ['primary']],
  ['terminal mode is not "ask": runs in the primary', 'primary', ['a'], null, null, true, ['primary']],
  ['picker dismissed', 'ask', ['a'], null, null, false, []],
  ['"new terminal" picked', 'ask', ['a'], '__new', null, true, ['pane']],
  ['a live session picked', 'ask', ['a'], 'a', 'a', true, ['typed']],
  ['a session picked that has no open pane', 'ask', ['a'], 'a', null, true, ['pane']],
  ['a live session picked, with text not sent in its box', 'ask', ['a'], 'a', 'a', false, ['run.boxHasText'], 'text'],
] as [string, string, string[], string | null, string | null, boolean, string[], string?][]) {
  test(`runWhere reports a dispatch — ${what}`, async () => {
    const h = runWhereHarness(mode, live, choice, open, box);
    assert.equal(await h.run('/aios:today', 'today'), want);
    assert.deepEqual(h.did, did);
  });
}

/* ── #221: the row and its list ───── */
const pageFn = (n: string) => { const m = new RegExp(`^(?:async )?function ${n}\\(`, 'm').exec(app); assert.ok(m, n); return app.slice(m.index, app.indexOf('\n}\n', m.index) + 3); };
interface Line { task: string; agent?: string; command?: string; url?: string; raw: string }
function card(open: Line[], over: { ready?: boolean; starts?: (name: string) => boolean | Error; stamps?: boolean; handoff?: boolean; pick?: (offered: Line[]) => Line[] | null } = {}) {
  const note = [...open], did: string[] = [], toasts: string[] = [], tabs: string[] = [], lists: { title: string; rows: { label: string; desc: string; picked?: boolean; value: Line }[]; opts: Record<string, unknown> }[] = [];
  const { runSuggestions: run, pickSuggestion: go } = new Function('checkModal', 'window', 'toast', 't', 'pulse', 'renderAgentsCard', 'agentsStarting', 'ensureRunnable', 'ensurePersonalized', 'untypable', 'openPaneNames', 'createPane', 'CLAUDE', 'shq', 'addDirArgs', 'taskFileOf',
    ['suggestionLabel', 'safeSessionName', 'startSuggestion', 'runSuggestions', 'pickSuggestion'].map(pageFn).join('') + 'const agentsRepaint = () => renderAgentsCard([]);return { runSuggestions, pickSuggestion };')(
    async (title: string, rows: typeof lists[0]['rows'], opts: Record<string, unknown>) => { lists.push({ title, rows, opts }); return over.pick ? over.pick(rows.map((r) => r.value)) : null; },
    { glassShell: { aiosLists: async () => ({ suggestions: [...note] }), taskHandoff: async (p: string) => (over.handoff === false ? { error: 'no room' } : p), askUnique: async (n: string, live: string[]) => { let k = n; for (let i = 2; live.includes(k); i++) k = `${n}-${i}`; return k; },
      aiosStampSuggestion: async (raw: string) => { if (over.stamps === false) return false; const i = note.findIndex((x) => x.raw === raw); if (i >= 0) note.splice(i, 1); did.push('stamped ' + raw); return i >= 0; } } },
    (x: string) => toasts.push(x), (k: string, v?: { task: string; why?: string }) => (v ? [k, v.task, v.why].filter(Boolean).join(' | ') : k), {}, () => { /* */ }, new Set(), async () => over.ready !== false, async () => true,
    (x: string) => /\x07/.test(x), () => tabs, async (o: { name: string; cmd: string; background: boolean }) => { const ok = over.starts ? over.starts(o.name) : true; if (ok instanceof Error) throw ok; if (!ok) return null; tabs.push(o.name); did.push(`${o.name}${o.background ? ' (behind)' : ''}: ${o.cmd}`); return tabs.length; },
    'claude', (x: string) => `'${x}'`, () => '', () => '') as { runSuggestions: (l: Line[]) => Promise<void>; pickSuggestion: () => Promise<void> };
  return { run, go, note, did, toasts, lists };
}
const DECK: Line = { task: 'Draft the **deck**', agent: 'deck-builder', raw: 'a' }, TALK: Line = { task: 'Ingest the talk', command: '/aios:ingest', url: 'https://example.com/talk', raw: 'b' }, DECK2: Line = { task: 'Fix slide 3', agent: 'deck-builder', raw: 'c' };

test('one chosen: one session with the line\'s task, then the line is marked; the same line again starts nothing', async () => {
  const c = card([DECK, TALK]);
  await Promise.all([c.run([DECK]), c.run([DECK])]); await c.run([DECK]);
  assert.deepEqual(c.did, ["deck-builder: claude --name deck-builder '/aios:agent deck-builder — Draft the **deck**'".replace('--name deck-builder', "--name 'deck-builder'"), 'stamped a']);
  assert.deepEqual(c.note, [TALK]);
});

test('several chosen: each once, each under its own name, until none is left', async () => {
  const c = card([DECK, TALK, DECK2]), all = [...c.note];
  await Promise.all([c.run([TALK]), c.run(all)]);
  assert.deepEqual(c.did.filter((x) => x.includes(': ')).map((x) => x.split(': ')[0]).sort(), ['deck-builder (behind)', 'deck-builder-2 (behind)', 'ingest']);
  assert.ok(c.did.includes("ingest: claude --name 'ingest' '/aios:ingest https://example.com/talk'"));
  assert.deepEqual(c.note, []);
});

test('one that does not start is not marked and says why; the others still start', async () => {
  const c = card([DECK, TALK], { starts: (n) => (n === 'ingest' ? true : new Error('no terminal')) });
  await c.run([...c.note]);
  assert.deepEqual([c.note, c.toasts], [[DECK], ['suggestion.failed | Draft the deck | no terminal']]);
  const shut = card([DECK, TALK], { ready: false });
  await shut.run([...shut.note]);
  assert.deepEqual([shut.note.length, shut.did], [2, []], 'AIOS is not set up yet: asked once, nothing starts');
  const odd = card([{ ...DECK, task: 'x\x07' }]);
  await odd.run([...odd.note]);
  assert.deepEqual([odd.note.length, odd.did], [1, []]);
  const kept = card([DECK], { handoff: false });
  await kept.run([...kept.note]);
  assert.deepEqual([kept.note.length, kept.did, kept.toasts.length], [1, [], 1], 'a task that could not be handed over starts nothing');
});

test('a line that started and could not be marked never starts again; one finished meanwhile does not start', async () => {
  const c = card([DECK], { stamps: false });
  await c.run([DECK]); await c.run([DECK]);
  assert.deepEqual([c.did.length, c.toasts], [1, ['suggestion.notMarked | Draft the deck']]);
  const gone = card([TALK]);
  await gone.run([DECK, TALK]);
  assert.deepEqual(gone.did.length, 2, 'only the one still open');
});

test('Go with agents opens the list of every open line, all checked, and starts nothing by itself', async () => {
  const c = card([DECK, TALK, DECK2]);
  await c.go();
  assert.deepEqual([c.did, c.note.length], [[], 3], 'cancelled: nothing started, nothing marked');
  assert.deepEqual(c.lists[0].rows.map((r) => [r.label, r.desc, r.picked !== false]), [['Draft the deck', 'suggestion.agentDesc', true], ['Ingest the talk', 'suggestion.commandDesc', true], ['Fix slide 3', 'suggestion.agentDesc', true]]);
  assert.ok(c.lists[0].opts.fullList && !c.lists[0].opts.allowEmpty, 'check all, Cancel, and no start with none checked');
});

test('only the chosen lines start, each once, however many times it is confirmed', async () => {
  const c = card([DECK, TALK, DECK2], { pick: (rows) => rows.filter((r) => r.raw !== 'b') });
  await Promise.all([c.go(), c.go()]);
  assert.deepEqual(c.did.filter((x) => x.includes(': ')).map((x) => x.split(': ')[0]), ['deck-builder (behind)', 'deck-builder-2 (behind)']);
  assert.deepEqual(c.note, [TALK]);
  const one = card([DECK, TALK], { pick: (rows) => [rows[1]] });
  await one.go();
  assert.deepEqual(one.did, ["ingest: claude --name 'ingest' '/aios:ingest https://example.com/talk'", 'stamped b'], 'one alone opens in front');
});

test('a line that started and could not be marked is not offered again; with none left it says so', async () => {
  const c = card([DECK], { stamps: false, pick: (rows) => rows });
  await c.go(); await c.go();
  assert.deepEqual([c.did.length, c.lists.length, c.toasts], [1, 1, ['suggestion.notMarked | Draft the deck', 'suggestion.none']]);
});

test('the row, the rail icon and the shortcut all open that list, and nothing else starts these lines', () => {
  const calls = [...app.matchAll(/(?<!function )\brunSuggestions\(/g)].length;
  assert.equal(calls, 1, 'only the list starts them');
  assert.match(pageFn('pickSuggestion'), /if \(chosen\) await runSuggestions\(chosen\);/);
  assert.match(pageFn('renderAgentsCard'), /onClick: \(\) => void pickSuggestion\(\)/);
  assert.match(app, /railAgents\.addEventListener\('click', \(\) => void pickSuggestion\(\)\);/);
  assert.match(app, /case 'pickSuggestion': void pickSuggestion\(\); return;/);
});
