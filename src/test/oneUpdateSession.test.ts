/**
 * #312: one session named `update`. The pill and the self-update both open `claude --name update '/aios:update'`; a
 * session restored under that name shared it with the new run (two tabs reading "update", and the bus refused the name
 * once both were live). Run for real out of renderer/app.js.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp, what: string): string => {
  const m = re.exec(app);
  assert.ok(m, `could not find ${what} in renderer/app.js — did it get renamed?`);
  return m![0];
};
const SRC = [
  grab(/^const isUpdateRequest = .*$/m, 'isUpdateRequest'),
  grab(/^function updateSessionSlot\(list\) \{[\s\S]*?\n\}/m, 'updateSessionSlot'),
].join('\n');
const { isUpdateRequest, updateSessionSlot } = new Function(`${SRC}\nreturn { isUpdateRequest, updateSessionSlot };`)() as {
  isUpdateRequest: (m: unknown) => boolean;
  updateSessionSlot: (l: Map<string, unknown>) => { live: string | null; placeholders: string[] };
};
const UPDATE = "claude --name update '/aios:update'";

test('only the update command counts: its name and /aios:update together', () => {
  assert.equal(isUpdateRequest({ name: 'update', cmd: UPDATE }), true);
  assert.equal(isUpdateRequest({ name: 'update', cmd: 'claude --name update' }), false, 'a session someone named update, no command');
  assert.equal(isUpdateRequest({ name: 'other', cmd: "claude --name other '/aios:update'" }), false);
});

test('the slot: a live update session is revealed; restored placeholders named update are to close', () => {
  const panes = new Map<string, unknown>([
    ['restore-1', { kind: 'restore', name: 'update' }],
    ['2', { kind: 'term', name: 'alpha' }],
    ['3', { kind: 'term', name: 'update', exited: true }],
  ]);
  assert.deepEqual(updateSessionSlot(panes), { live: null, placeholders: ['restore-1'] }, 'an exited one is neither');
  panes.set('4', { kind: 'term', name: 'update' });
  assert.deepEqual(updateSessionSlot(panes), { live: '4', placeholders: ['restore-1'] });
  assert.deepEqual(updateSessionSlot(new Map()), { live: null, placeholders: [] });
});

test('the terminal intent: reveal a live one and start nothing; else close placeholders, then start the run', async () => {
  const handler = grab(/    case 'terminal': \{\n[\s\S]*?\n      return;\n    \}/m, "the 'terminal' intent");
  const settle = grab(/^function settleUpdateSlot\(\) \{[\s\S]*?\n\}/m, 'settleUpdateSlot');
  const gate = grab(/^  if \(m\.kind === 'terminal' && isUpdateRequest\(m\) && settleUpdateSlot\(\)\) return;.*$/m, 'the gate before the switch');
  const body = `${SRC}\n${settle}\nreturn async (m) => {\n${gate}\nswitch (m.kind) {\n${handler}\n} };`;
  const run = (panes: Map<string, unknown>) => {
    const log: string[] = [];
    const fn = new Function('panes', 'setActive', 'toast', 't', 'closePane', 'createPane', 'busBackground', 'tgJoinByName', 'window', body)(
      panes, (id: string) => log.push('reveal ' + id), (m: string) => log.push('toast ' + m), (k: string) => k,
      (id: string) => { panes.delete(id); log.push('close ' + id); }, async (o: { name: string }) => { log.push('create ' + o.name); return 'new'; },
      () => false, () => {}, { glassShell: { pairRunOpened: () => {} } }) as (m: unknown) => Promise<void>;
    return { fn, log };
  };
  const a = run(new Map([['restore-1', { kind: 'restore', name: 'update' }]]));
  await a.fn({ kind: 'terminal', name: 'update', cmd: UPDATE });
  assert.deepEqual(a.log, ['close restore-1', 'toast update.restoredReplaced', 'create update'], 'the placeholder goes, the new run starts');
  const b = run(new Map([['4', { kind: 'term', name: 'update' }]]));
  await b.fn({ kind: 'terminal', name: 'update', cmd: UPDATE });
  assert.deepEqual(b.log, ['reveal 4', 'toast update.alreadyOpen'], 'a live one is revealed, nothing new starts');
  const c = run(new Map([['restore-1', { kind: 'restore', name: 'update' }]]));
  await c.fn({ kind: 'terminal', name: 'update', cmd: 'claude --name update' });
  assert.deepEqual(c.log, ['create update'], 'any other session named update is left alone');
});

test('every way to start an update reaches the one-session gate, with the one command', () => {
  /* The gate sits in onIntent's 'terminal' intent. The pill (pulse.cmd → panelHost) and the menu (an intent) reach it; a
     button that called createPane itself would open a second `update` tab beside a live one. */
  const { updateFrameworkCommand } = require('../core/frameworkPair') as { updateFrameworkCommand: (c: string) => string };
  assert.match(app, /^    mkBtn\(t\('settings\.updateFramework'\), \(\) => pulse\.cmd\('aios\.updateFramework'\)\);$/m,
    'Settings → Account → Update framework runs the pill\'s command');
  assert.match(app, /railUpdate\.onclick = \(\) => pulse\.cmd\('aios\.updateFramework'\);/, 'and so does the pill');
  assert.doesNotMatch(app, /createPane\([^\n]*aios:update/, 'nothing opens an update session around the gate');
  assert.doesNotMatch(app, /ritual\('update'/, 'nor through ritual()');

  const menu = fs.readFileSync('src/main/menu.ts', 'utf8');
  assert.equal(menu.split("term('update', updateFrameworkCommand(shellSettings().claudeCmd))").length - 1, 2,
    'both menu items (the App menu, and Help on Windows and Linux) send the one command');
  assert.doesNotMatch(menu, /'\/aios:update'/, 'no hand-written update command left in the menu');
  const host = fs.readFileSync('src/main/panelHost.ts', 'utf8');
  assert.match(host, /case 'aios\.updateFramework': term\('update', updateFrameworkCommand\(aios\.shellSettings\(\)\.claudeCmd\)\); return;/);

  /* What all of them send is what the gate recognises. */
  assert.equal(isUpdateRequest({ name: 'update', cmd: updateFrameworkCommand('claude') }), true);
  assert.equal(isUpdateRequest({ name: 'update', cmd: updateFrameworkCommand('/opt/claude/bin/claude') }), true);
});
