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
  plan(rows: Row[], started: number): string[][]; all: string[] };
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
  const said = (rows: Row[], started = at) => page.plan(rows, started).map((states) => states.join('+'));
  assert.deepEqual(said([u, p]), ['', 'open']);
  assert.deepEqual(said([p, u]), ['answered', ''], 'the session may be launching it on a typed yes');
  assert.deepEqual(said([p, p]), ['replaced', 'open']);
  assert.deepEqual(said([p, other]), ['replaced', 'open']);
  const both: Row = { kind: 'reply', items: [...page.lines(PROPOSED).items, ...page.lines(PROPOSED.replace('bakery', 'site')).items], at };
  assert.deepEqual(said([both]), ['replaced+open'], 'two in one reply: each card gets its own state');
  assert.deepEqual(said([both, l]), ['launched+open', ''], 'and a launch is of the team it names');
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

/* The click, with the page's own functions and a session that only records what is typed into it. */
const fnOf = (n: string) => { const m = new RegExp(`^(?:async )?function ${n}\\(`, 'm').exec(app); assert.ok(m, n); return app.slice(m.index, app.indexOf('\n}\n', m.index) + 3); };
type Pane = { view: string; exited?: boolean; panel?: boolean; footer?: boolean; draft?: boolean; noBox?: boolean; chatSkin: { input: { value: string; focus(): void }; promptKind?: string; lostPrompt?: boolean; recording?: boolean; teamTold?: string[]; teamLaunches?: Map<string, object> } };
function click(over: Partial<Pane> = {}, state = 'open') {
  const p: Pane = { view: 'chat', chatSkin: { input: { value: '', focus() { /* */ } } }, ...over };
  const typed: string[] = [], toasts: string[] = [], launches: string[] = [];
  let answer: (r: object | null) => void = () => { /* */ };
  const card = { dataset: { uuid: 'u', team: 'bakery', plan: '3f9a1c07be42', state } };
  const run = new Function('panes', 'window', 't', 'toast', 'chatTeamCardState', 'chatTeamAsk', 'chatSkinTeamSoon', 'chatSkinPaneIdOf', 'chatSkinPanelOpen', 'chatSkinFooterFocus', 'chatSkinFooterRelease',
    'chatSkinPromptEmpty', 'chatSkinAgentCursor', 'chatSkinWorking', 'chatSkinQueueAdd', 'chatSkinSubmit', 'cs', 'card',
    ['chatTeamHeld', 'chatTeamFlush', 'chatTeamTell', 'chatTeamCanSay', 'chatTeamLaunchClick'].map(fnOf).join('') + 'return { click: () => chatTeamLaunchClick(cs, card), flush: () => chatTeamFlush(7, panes.get(7)), held: () => chatTeamHeld(panes.get(7)) };')(
    new Map([[7, p]]), { glassShell: { teamLaunch: (team: string, plan: string) => { launches.push(team + ' ' + plan); return new Promise((r) => { answer = r; }); } } },
    (k: string, v?: { names: string }) => (v ? `${k} ${v.names}` : k), (x: string) => toasts.push(x), () => { /* */ }, () => { /* */ }, () => { /* */ }, () => 7, (q: Pane) => !!q.panel, (q: Pane) => !!q.footer, async (_: number, q: Pane) => { q.footer = false; },
    (q: Pane) => !q.draft && !q.noBox, (q: Pane) => (q.noBox ? null : -1), () => false, () => { /* */ }, (_: number, __: Pane, text: string) => typed.push(text), p.chatSkin, card) as { click(): Promise<void>; flush(): Promise<void>; held(): string };
  const settle = () => new Promise((r) => setImmediate(r));
  return { p, card, typed, toasts, launches, run, settle, answer: async (r: object | null) => { answer(r); await settle(); } };
}
const TOLD = 'chat.team.told bakery-lead, bakery-plan', OK = { ok: true, sessions: ['bakery-lead', 'bakery-plan'] };

test('Launch: words typed while it launches stay in the box, and the session is told', async () => {
  const c = click();
  void c.run.click(); await c.settle();
  c.p.chatSkin.input.value = 'half a thought about flour';
  await c.answer(OK);
  assert.deepEqual([c.launches, c.typed, c.p.chatSkin.input.value], [['bakery 3f9a1c07be42'], [TOLD], 'half a thought about flour']);
});

test('Launch: a session that cannot be told yet is told once it can, once', async () => {
  for (const block of [{ panel: true }, { draft: true }]) {
    const c = click();
    void c.run.click(); await c.settle();
    Object.assign(c.p, block);
    await c.answer(OK);
    assert.deepEqual([c.typed, c.p.chatSkin.teamTold], [[], [TOLD]], 'kept');
    await c.run.flush();
    assert.deepEqual(c.typed, [], 'still in the way');
    Object.assign(c.p, { panel: false, draft: false, footer: true });   // with the footer to hand back, two pulses can overlap
    await Promise.all([c.run.flush(), c.run.flush()]); await c.run.flush();
    assert.deepEqual(c.typed, [TOLD]);
  }
  assert.match(fnOf('chatSkinTeamTick'), /if \(cs && cs\.teamTold && cs\.teamTold\.length\) void chatTeamFlush\(id, p\);\n[^\n]*continue;/, 'every pulse, whatever the view');
});

test('what is kept is typed only into a prompt box seen empty, in chat and in terminal view', async () => {
  const input = () => ({ input: { value: '', focus() { /* */ } }, teamTold: [TOLD] });
  const flushed = async (over: Partial<Pane>) => { const c = click(over); await c.run.flush(); return [c.typed.length, c.p.chatSkin.teamTold?.length]; };
  for (const view of ['chat', 'term']) {
    assert.deepEqual(await flushed({ view, chatSkin: input() }), [1, 0], view);
    for (const way of [{ noBox: true }, { draft: true }, { panel: true }]) assert.deepEqual(await flushed({ view, ...way, chatSkin: input() }), [0, 1], view + ' ' + Object.keys(way));
  }
  assert.deepEqual(await flushed({ view: 'term', footer: true, chatSkin: input() }), [0, 1], 'in terminal view the footer is the operator\'s: no key is pressed there');
  assert.deepEqual(await flushed({ view: 'chat', footer: true, chatSkin: input() }), [1, 0]);
  assert.deepEqual(await flushed({ view: 'chat', chatSkin: { ...input(), promptKind: 'permission' } }), [0, 1]);
  assert.deepEqual(await flushed({ view: 'term', chatSkin: { ...input(), promptKind: 'permission' } }), [1, 0], 'read in chat view only: the empty box is what counts');
});

test('Launch does nothing, and says why, while the session could not be told', async () => {
  const input = (value: string) => ({ input: { value, focus() { /* */ } } });
  const cases: Array<[Partial<Pane>, string]> = [[{ chatSkin: input('a draft') }, 'chat.hat.boxBusy'], [{ panel: true }, 'chat.send.panel'], [{ draft: true }, 'chat.send.draft'],
    [{ chatSkin: { ...input(''), promptKind: 'question' } }, 'chat.send.panel'], [{ chatSkin: { ...input(''), lostPrompt: true } }, 'chat.send.panel'], [{ chatSkin: { ...input(''), recording: true } }, 'chat.send.draft']];
  for (const [over, why] of cases) {
    const c = click(over);
    void c.run.click(); await c.settle();
    assert.deepEqual([c.launches, c.typed, c.toasts], [[], [], [why]]);
  }
  const f = click({ footer: true });
  void f.run.click(); await f.settle();
  assert.equal(f.launches.length, 1, 'the footer hands the keyboard back first, as a send does');
});

test('Launch: a second click, a card that is not open and a refused launch', async () => {
  const c = click();
  void c.run.click(); void c.run.click(); await c.settle(); void c.run.click(); await c.settle();
  assert.equal(c.launches.length, 1);
  await c.answer({ ok: false, why: 'the plan changed' });
  assert.deepEqual([c.typed, c.toasts, c.p.chatSkin.teamLaunches?.size], [[], ['chat.team.failed the plan changed'], 0], 'nothing is said to the session, and it can be tried again');
  for (const state of ['changed', 'answered', 'history', 'launched']) { const x = click({}, state); void x.run.click(); await x.settle(); assert.deepEqual(x.launches, [], state); }
});

test('an open card whose note gives another plan is "changed": Launch is hidden', () => {
  const look = (now: string | null) => {
    const button = (act: string) => ({ dataset: { act }, hidden: false, disabled: false }), launch = button('launch'), edit = button('edit');
    const card = { dataset: { uuid: 'u', team: 'bakery', plan: '3f9a1c07be42', state: '' }, classList: { toggle() { /* */ } }, querySelectorAll: () => [launch, edit], querySelector: () => ({ textContent: '', hidden: false }) };
    new Function('chatTeamPlanOf', 't', 'card', fnOf('chatTeamCardState') + "chatTeamCardState(card, {}, 'open');")(() => now && { plan: now, refused: [] }, (k: string) => k, card);
    return [card.dataset.state, launch.hidden, edit.hidden];
  };
  assert.deepEqual(look('3f9a1c07be42'), ['open', false, false]);
  assert.deepEqual(look('000000000000'), ['changed', true, false]);
  assert.deepEqual(look(null), ['changed', true, false]);
});
