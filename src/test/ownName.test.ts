/** A session opened again keeps its name in the Claude app (#462): where the name comes from, and the command that carries it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ownName } from '../main/ownName';
import { protectedResumeCmd, resumedId } from '../core/protectedSession';

const ID = 'aaaa1111-a1a1-4a1a-8a1a-aaaa11112222';
const named = (agentName: string): string => JSON.stringify({ type: 'agent-name', agentName, sessionId: ID });
const said = (text: string): string => JSON.stringify({ type: 'user', message: { content: text } });

async function nameOf(lines: string[], chunk?: number, maxBack?: number): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-name-')), f = path.join(dir, ID + '.jsonl');
  try { fs.writeFileSync(f, lines.join('\n') + '\n'); return await ownName(f, chunk, maxBack); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the last name counts, however the file is cut while it is read', async () => {
  const lines = [named('first-name'), said('hola ñandú 👋 '.repeat(9)), named('desk-2'), said('x'.repeat(9000)), said('y'.repeat(50))];
  for (const chunk of [7, 64, 100, 151, 1000, 8191, 1 << 18]) assert.equal(await nameOf(lines, chunk), 'desk-2', 'in parts of ' + chunk);
  assert.equal(await nameOf([named('Market-Desk')]), 'Market-Desk', 'as it was written, capitals too');
});

test('no name of its own, or one a launch cannot carry: none', async () => {
  assert.equal(await nameOf([said('hello')]), '');
  assert.equal(await nameOf([]), '');
  assert.equal(await nameOf([said(named('not-mine'))]), '', 'a name quoted in a message');
  assert.equal(await nameOf([JSON.stringify({ type: 'user', agentName: 'not-mine', note: 'agent-name' })]), '');
  for (const bad of ['Two Words', "x'; touch y; '", '--settings', '']) assert.equal(await nameOf([named('older'), named(bad)]), '', `${bad}: and not the older one`);
  assert.equal(await nameOf([named('older'), said('z'.repeat(5000))], 1000, 2000), '', 'too far back to be sure: no name, never a guess');
  assert.equal(await ownName(path.join(os.tmpdir(), 'no-such-dir', ID + '.jsonl')), '');
});

const app = fs.readFileSync('renderer/app.js', 'utf8').replace(/\r\n/g, '\n');
const fn = (re: RegExp): string => { const m = re.exec(app); assert.ok(m, String(re)); return m[0]; };
/** The page's own command, for this system's shell and for the other. */
const command = (name: string | null, win: boolean): Promise<string> => (new Function('CLAUDE', 'window', 'IS_WIN',
  `${fn(/const PS_SINGLE_QUOTES = [^\n]*\n/)}${fn(/function shq\(s\) \{[\s\S]*?\n\}/)}\n${fn(/async function resumeCmd\(sessionId\) \{[\s\S]*?\n\}/)}\nreturn resumeCmd;`)(
  'claude', { glassShell: { sessionOwnName: async () => { if (name === null) throw new Error('no answer'); return name; } } }, win) as (id: string) => Promise<string>)(ID);

test('the command carries the name, and without one it is the command of before', async () => {
  for (const win of [false, true]) {
    assert.equal(await command('desk-2', win), `claude --resume '${ID}' --name 'desk-2'`);
    assert.equal(await command('', win), `claude --resume '${ID}'`);
    assert.equal(await command(null, win), `claude --resume '${ID}'`, 'no answer from the App: it still opens');
  }
  assert.equal(resumedId(await command('desk-2', false)), ID, 'the look for a live copy still finds the session');
});

test('a protected session is opened again with its protection and its name', async () => {
  const plan = { cwd: '/p', args: ['--settings', '/p/s.json'], prompt: '/x', env: {} };
  const cmd = protectedResumeCmd(await command('protected', false), plan) ?? '';
  assert.match(cmd, new RegExp(`^claude \\S*--settings\\S* \\S+ --resume '${ID}' --name 'protected'$`));
});

test('a restored tab opens with that command, and the tab keeps its own label', async () => {
  const made: { name: string; cmd: string }[] = [];
  const panes = new Map<string, Record<string, unknown>>([['r1', { kind: 'restore', name: 'My label', sessionId: ID, manualName: true, behind: true }]]);
  const run = new Function('panes', 'env', `const { window, createPane } = env, CLAUDE = 'claude', shq = (x) => "'" + x + "'", noop = () => {}, tabOrder = { main: [], term: [] }, tabGroups = new Map();
    const closePane = (id) => panes.delete(id), zoneOf = () => 'term', setActive = noop, paintStrip = noop, persistSessions = noop, chatSkinSessionChanged = noop, toast = noop, t = (k) => k;
    ${fn(/async function resumeCmd\(sessionId\) \{[\s\S]*?\n\}/)}\n${fn(/async function materializeRestore\(id\) \{[\s\S]*?\n\}/)}\nreturn materializeRestore;`)(panes, {
    window: { glassShell: { sessionOwnName: async () => 'desk-2', sessionHolder: async () => null } },
    createPane: async (o: { name: string; cmd: string }) => { made.push({ name: o.name, cmd: o.cmd }); panes.set('t1', { kind: 'term' }); return 't1'; } }) as (id: string) => Promise<boolean>;
  assert.equal(await run('r1'), true);
  assert.deepEqual(made, [{ name: 'My label', cmd: `claude --resume '${ID}' --name 'desk-2'` }]);
});

test('a session opened from the Running list opens with that command', async () => {
  const open = fn(/ {2}const open = \(\) => \{\n[\s\S]*?void resumeCmd\(a\.id\)[\s\S]*?\n {2}\};/), made: unknown[] = [];
  new Function('a', 'byName', 'resumeCmd', 'createPane', 'toast', 't', 'panes', 'setActive', open + '\nopen();')(
    { name: 'desk-2', id: ID }, () => null, async (id: string) => 'reopen ' + id, (o: { name: string; cmd: string }) => made.push([o.name, o.cmd]), () => undefined, (k: string) => k, new Map(), () => undefined);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(made, [['desk-2', 'reopen ' + ID]]);
});

test('the App reads only a file named by an id', () => {
  const main = fs.readFileSync('src/main/main.ts', 'utf8').replace(/\r\n/g, '\n');
  assert.match(main, /ipcMain\.handle\('session:ownName', \(_e, id: unknown\) => \{\n\s*const file = typeof id === 'string' && \/\^\[0-9a-f\]\[0-9a-f-\]\{7,63\}\$\/i\.test\(id\) \? transcriptPath\(id\) : undefined;/);
});
