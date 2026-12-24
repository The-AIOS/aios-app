/** #187: what the framework's team-plan.py answers, read strictly, and the note a team's name stands for. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Module from 'node:module';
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

test('a linked note is refused, for the plan and for the launch; the real one is read and launched', { skip: process.platform === 'win32' ? 'a link needs rights there' : false }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), was = process.env.GLASS_FRAMEWORK_PATH, wasBus = process.env.AIOS_BUS_DIR;
  const notes = path.join(root, 'vault', '00 - notes', 'projects'), ran = path.join(root, 'ran.txt');
  try {
    fs.mkdirSync(notes, { recursive: true });
    fs.mkdirSync(path.join(root, 'hooks', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(notes, 'bakery.md'), 'x');
    fs.symlinkSync(path.join(notes, 'bakery.md'), path.join(notes, 'linked.md'));
    fs.writeFileSync(path.join(root, 'hooks', 'agents', 'team-plan.py'), `import sys, json, os
team = os.path.basename(sys.argv[2])[:-3]
open(${JSON.stringify(ran)}, 'a').write(sys.argv[1] + ' ' + team + '\\n')
a = json.loads(${JSON.stringify(JSON.stringify(answer))}); a['group'] = team
print(json.dumps(a) if sys.argv[1] == 'check' else 'Launching team: ' + team + ' · bakery-lead.')
`);
    process.env.GLASS_FRAMEWORK_PATH = root; process.env.AIOS_BUS_DIR = path.join(root, 'inbox');
    /* The real main module, with a stand-in for Electron, as the bus tests have. */
    const mod = Module as unknown as { _load: (r: string, p: unknown, m: boolean) => unknown }, load = mod._load, any: unknown = new Proxy(() => undefined, { get: (_, k) => (k === 'getPath' ? () => root : k === 'isPackaged' ? false : any), apply: () => any });
    mod._load = function (this: unknown, r, p, m) { return r === 'electron' ? any : load.call(this, r, p, m); };
    let main: typeof import('../main/teamPlan');
    try { main = require('../main/teamPlan'); } finally { mod._load = load; }
    const { teamCheck, teamLaunch } = main;
    const hash = '3f9a1c07be42';
    assert.equal((await teamCheck('bakery'))?.plan, hash);
    assert.deepEqual(await teamLaunch('bakery', hash), { ok: true, sessions: ['bakery-lead'] });
    assert.equal(await teamCheck('linked'), null);
    assert.deepEqual(await teamLaunch('linked', hash), { ok: false, why: '' });
    assert.equal(fs.readFileSync(ran, 'utf8'), 'check bakery\nlaunch bakery\n', 'the script never ran on the link');
  } finally {
    if (was === undefined) delete process.env.GLASS_FRAMEWORK_PATH; else process.env.GLASS_FRAMEWORK_PATH = was;
    if (wasBus === undefined) delete process.env.AIOS_BUS_DIR; else process.env.AIOS_BUS_DIR = wasBus;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
