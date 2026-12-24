/** #187: the team lines in Chat view, run from the page's own source. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const from = app.indexOf('const CHAT_TEAM_NAMES'), to = app.indexOf('/* What the script last said about each team');
assert.ok(from > 0 && to > from);
type Item = { kind: string; team?: string; plan?: string; count?: number; sessions?: string[]; done?: number; of?: number; waiting?: string[] };
type Row = { kind: 'user' } | { kind: 'reply'; items: Item[]; at: number };
const page = new Function(app.slice(from, to) + '\nreturn { lines: chatTeamLines, report: chatTeamReport, plan: chatTeamPlan, all: [CHAT_TEAM_PROPOSED, CHAT_TEAM_LAUNCHING, CHAT_TEAM_REPORT, CHAT_TEAM_STATUS, CHAT_TEAM_CLOSING].map((r) => r.source) };')() as {
  lines(t: string, draws?: (i: Item) => boolean): { items: Item[]; rest: string }; report(t: string): { from: string; result: string; more: string } | null;
  plan(rows: Row[], started: number): string[]; all: string[] };
const PROPOSED = 'Proposed team: bakery · 3 members · plan 3f9a1c07be42.', LAUNCHING = 'Launching team: bakery · bakery-lead, bakery-plan.';

test('the patterns are the ones the framework publishes (skills/aios/team-composer/SKILL.md, The fixed lines)', () => {
  const names = '[a-z0-9][a-z0-9-]*(?:, [a-z0-9][a-z0-9-]*)*';
  assert.deepEqual(page.all, [
    '^Proposed team: ([^·]+) · ([0-9]+) members · plan ([0-9a-f]{12})\\.$',
    `^Launching team: ([^·]+) · (${names})\\.$`,
    '^Team report from ([a-z0-9][a-z0-9-]*): (\\S.*?)\\.(?: (.*))?$',
    `^Team status: ([0-9]+)\\/([0-9]+) reported; waiting for: (none|${names})\\.$`,
    `^Closing crew: ([^·]+) · (${names})\\.$`,
  ]);
});

test('a line counts alone on its line, outside a code block, exactly as written; the rest of the reply stays', () => {
  const r = page.lines(`Here it is.\n${PROPOSED}\r\nLaunch it?\nTeam status: 1/2 reported; waiting for: bakery-plan.\nTeam status: 2/2 reported; waiting for: none.\nClosing crew: bakery · bakery-market.`);
  assert.deepEqual(r.items.map((i) => i.kind), ['proposed', 'status', 'status', 'closing']);
  assert.deepEqual([r.items[0].team, r.items[0].plan, r.items[1].waiting, r.items[2].waiting, r.items[3].sessions], ['bakery', '3f9a1c07be42', ['bakery-plan'], [], ['bakery-market']]);
  assert.equal(r.rest, 'Here it is.\nLaunch it?');
  for (const t of [' ' + PROPOSED, '> ' + PROPOSED, '`' + PROPOSED + '`', 'So: ' + PROPOSED, PROPOSED.slice(0, -1), '```\n' + PROPOSED + '\n```', 'Launched team: bakery · a.', 'Team status: 3/2 reported; waiting for: none.', 'Equipo propuesto: bakery · 3 members · plan 3f9a1c07be42.']) {
    assert.deepEqual(page.lines(t).items, [], t);
    assert.equal(page.lines(t).rest, t.trim());
  }
  assert.equal(page.lines(PROPOSED, () => false).rest, PROPOSED, 'a line that cannot be drawn stays text');
});

test('a report is the whole message, from its first word', () => {
  assert.deepEqual(page.report('Team report from bakery-market: about 400 loaves a day. I read three sources. Open: prices.'), { from: 'bakery-market', result: 'about 400 loaves a day.', more: 'I read three sources. Open: prices.' });
  assert.deepEqual(page.report('Team report from a: done.'), { from: 'a', result: 'done.', more: '' });
  for (const t of ['See: Team report from a: done.', 'Team report from A B: done.', 'Team report from a: done', 'Team report from a:\ndone.']) assert.equal(page.report(t), null, t);
});

test('Launch is offered for the last proposal, unanswered, from this run of the session, and for no other', () => {
  const at = 1000, p: Row = { kind: 'reply', items: page.lines(PROPOSED).items, at }, l: Row = { kind: 'reply', items: page.lines(LAUNCHING).items, at: at + 5 }, u: Row = { kind: 'user' };
  const other: Row = { kind: 'reply', items: page.lines(PROPOSED.replace('bakery', 'site')).items, at: at + 1 };
  const said = (rows: Row[], started = at) => page.plan(rows, started);
  assert.deepEqual(said([u, p]), ['', 'open']);
  assert.deepEqual(said([p, u]), ['answered', ''], 'the session may be launching it on a typed yes');
  assert.deepEqual(said([p, p]), ['replaced', 'open']);
  assert.deepEqual(said([p, other]), ['replaced', 'open']);
  assert.deepEqual(said([p, u, l]), ['launched', '', ''], 'also after the answer');
  assert.deepEqual(said([other, u, l]), ['answered', '', ''], "another team's launch says nothing about this one");
  assert.deepEqual(said([p], at + 1), ['history'], 'written before the session was reopened');
  assert.deepEqual(said([p], 0), ['history'], 'not known when it started');
});

test('a report is drawn only for a message the bus typed, under the name of the session that sent it', () => {
  const fn = (n: string) => { const i = app.indexOf(`function ${n}(`); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
  const drawn = (text: string, sender: string) => {
    let n = 0; const el = () => ({ append() { /* */ } });
    new Function('chatTeamReport', 'el', 'csIcon', 't', 'rec', 'sender', fn('chatSkinTeamReport') + 'chatSkinTeamReport(rec, sender);')(page.report, el, el, (k: string) => k, { text, body: { replaceChildren() { n++; } } }, sender);
    return n === 1;
  };
  const text = 'Team report from bakery-market: done.';
  assert.deepEqual([drawn(text, 'bakery-market'), drawn(text, 'someone-else'), drawn(text, ''), drawn('Hello.', 'bakery-market')], [true, false, false, false]);
  assert.match(fn('chatSkinBusLabel'), /if \(!r \|\| rec\.text !== text[\s\S]*chatSkinTeamReport\(rec, r\.from\);/, 'after the bus log answered');
});

test('"closed" is said only of a session that is no longer running', () => {
  const i = app.indexOf('function chatTeamLive('), src = app.slice(i, app.indexOf('\n}\n', i) + 3);
  const live = (kind: string, m: object | undefined) => {
    const chip = { dataset: { session: 'a' }, firstChild: { className: '' }, lastChild: { textContent: '' } };
    const cs = { log: { querySelectorAll: () => [{ dataset: { sessions: kind }, children: [chip] }] } };
    new Function('pulse', 'statusInfo', 't', 'cs', src + 'chatTeamLive(cs);')({ lastRunning: m }, (s: string) => ({ cls: s, label: s }), (k: string) => k, cs);
    return [chip.firstChild.className, chip.lastChild.textContent];
  };
  const busy = { alive: [{ name: 'a' }], running: [{ name: 'a', status: 'busy' }] }, gone = { alive: [], running: [] };
  assert.deepEqual(live('closing', busy), ['tm-dot busy', 'busy']);
  assert.deepEqual(live('closing', gone), ['tm-dot', 'chat.team.closed']);
  assert.deepEqual(live('launching', gone), ['tm-dot', 'chat.team.off']);
  assert.deepEqual(live('closing', { alive: [{ name: 'a' }], running: [] }), ['tm-dot idle', ''], 'alive, though the panel hides it');
  assert.deepEqual(live('closing', undefined), ['', ''], 'nothing is said before the registry was read');
});
