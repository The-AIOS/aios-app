/** #187: what the framework's team-plan.py answers, read strictly, and the note a team's name stands for. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { isPlanHash, noteForTeam, parseTeamCheck, parseTeamLaunch } from '../core/teamPlan';

const member = { role: 'chief of staff', session: 'bakery-lead', agent: 'cos', tier: 'judgment', kind: 'standing', owns: 'the team log', reports_to: 'operator', task: 'Wear the `cos` agent.' };
const answer = { ok: true, refused: [], warnings: ['w'], note: '/v/bakery.md', group: 'bakery', charter: 'Good bread.', plan: '3f9a1c07be42', line: 'x', members: [member, { ...member, session: 'bakery-market', kind: 'crew' }], close: {} };

test('the plan is read whole or not at all', () => {
  const p = parseTeamCheck(JSON.stringify(answer), 'bakery');
  assert.deepEqual([p?.plan, p?.charter, p?.members.map((m) => `${m.session} ${m.kind}`), p?.warnings], ['3f9a1c07be42', 'Good bread.', ['bakery-lead standing', 'bakery-market crew'], ['w']]);
  const bad: Record<string, unknown> = {
    'an older framework prints text': 'ok: the plan is valid.', 'nothing': '', 'a list': '[]',
    'another team': { ...answer, group: 'other' }, 'no hash': { ...answer, plan: 'nope' }, 'no members': { ...answer, members: [] },
    'a session that is not a name': { ...answer, members: [{ ...member, session: '../x' }] }, 'an unknown kind': { ...answer, members: [{ ...member, kind: 'boss' }] },
  };
  for (const [what, a] of Object.entries(bad)) assert.equal(parseTeamCheck(typeof a === 'string' ? a : JSON.stringify(a), 'bakery'), null, what);
  const refused = parseTeamCheck(JSON.stringify({ ok: false, refused: ['bakery-lead: no first task'], warnings: [], group: 'bakery' }), 'bakery');
  assert.deepEqual([refused?.plan, refused?.refused], ['', ['bakery-lead: no first task']]);
});

test('a launch counts only when the script says which sessions it asked for', () => {
  const said = "Wrote 2 spawn-inbox request(s), group 'bakery':\n  /x/bakery-lead.json\nWrite this line in your reply, alone on its line:\r\nLaunching team: bakery · bakery-lead, bakery-market.\r\n";
  assert.deepEqual(parseTeamLaunch(said, 'bakery'), { ok: true, sessions: ['bakery-lead', 'bakery-market'] });
  assert.deepEqual(parseTeamLaunch('refused: the plan changed after it was approved\n', 'bakery'), { ok: false, why: 'the plan changed after it was approved' });
  assert.deepEqual(parseTeamLaunch('No live surface (AIOS App or Glass), so nothing was written.\n  spawn --tier x a b\n', 'bakery'), { ok: false, why: '' });
  assert.deepEqual(parseTeamLaunch('', 'bakery'), { ok: false, why: '' });
});

test('a team name is only compared with the notes that are there', () => {
  const files = ['bakery.md', '_index.md', 'a'];
  assert.equal(noteForTeam('bakery', files), 'bakery.md');
  for (const t of ['../projects/bakery', 'Bakery', '', 'a', null, 7]) assert.equal(noteForTeam(t, files), '', String(t));
  assert.deepEqual(['3f9a1c07be42', '3F9A1C07BE42', '3f9a1c07be4', '--approved', null].map(isPlanHash), [true, false, false, false, false]);
});

test('the script runs on the click only, with the hash of the card, and answers into the inbox this App watches', () => {
  const main = fs.readFileSync('src/main/teamPlan.ts', 'utf8'), app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.match(main, /if \(!note \|\| !isPlanHash\(hash\)\) return \{ ok: false, why: '' \};\n\s+return parseTeamLaunch\(await run\(\['launch', note, '--approved', hash\]\)/);
  assert.match(main, /AIOS_INBOX_DIR: inboxDir\(\)/);
  assert.equal(app.split('glassShell.teamLaunch(').length, 2, 'one caller');
  assert.equal(app.split('chatTeamLaunchClick(').length, 3, "the button's click, and nothing else");
  assert.match(app, /button\('launch', \(\) => void chatTeamLaunchClick\(cs, card\)\);/);
});
