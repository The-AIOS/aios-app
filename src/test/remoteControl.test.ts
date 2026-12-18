/**
 * #288: a `/remote-control` send is settled by the target's registry entry (core/remoteControl): done without typing when
 * Remote Control is already attached, delivered once it is attached after the typing. Claude Code 2.1.347 and later writes
 * no transcript record for the command, so before this every reconnect send ended as a false dead letter 30 min later.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isRemoteControlSend, remoteControlSettle } from '../core/remoteControl';

const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-rc288-'));
fs.mkdirSync(path.join(cfg, 'sessions'));
process.env.CLAUDE_CONFIG_DIR = cfg;
const entry = (extra: Record<string, unknown>) => fs.writeFileSync(path.join(cfg, 'sessions', `${process.pid}.json`),
  JSON.stringify({ pid: process.pid, name: 'heron', sessionId: 's', status: 'idle', ...extra }));

test('#288: what counts as the /remote-control command', () => {
  for (const p of ['/remote-control', '/remote-control heron', '  /remote-control\n', '/rc', '/rc heron']) {
    assert.equal(isRemoteControlSend(p), true, JSON.stringify(p));
  }
  for (const p of ['/remote-controls', '/rcx', 'remote-control', 'please /remote-control', '/resume', '', 'hello /rc']) {
    assert.equal(isRemoteControlSend(p), false, JSON.stringify(p));
  }
});

test('#288: the registry settles only a /remote-control send, and only when Remote Control is attached', () => {
  assert.equal(remoteControlSettle('/remote-control', false, true), 'satisfied', 'attached before typing: done, untyped');
  assert.equal(remoteControlSettle('/remote-control', true, true), 'delivered', 'attached after typing: the proof');
  assert.equal(remoteControlSettle('/remote-control', false, false), 'none', 'detached, not typed yet: type it');
  assert.equal(remoteControlSettle('/remote-control', true, false), 'none', 'typed, not attached yet: keep verifying');
  assert.equal(remoteControlSettle('/remote-control', true, undefined), 'none', 'no live target settles nothing');
  assert.equal(remoteControlSettle('/remote-control', false, undefined), 'none');
  assert.equal(remoteControlSettle('hello', false, true), 'none', 'any other send is verified as before');
  assert.equal(remoteControlSettle('hello', true, true), 'none');
  assert.equal(remoteControlSettle('/compact', true, true), 'none');
});

test('#288: the registry settles only the bare command; with text after it, it is typed and verified like any send', () => {
  for (const p of ['/remote-control', '/rc', '  /remote-control  ', '/rc\n']) {
    assert.equal(remoteControlSettle(p, false, true), 'satisfied', `bare ${JSON.stringify(p)}, attached, not typed`);
  }
  for (const p of ['/remote-control heron', '/rc please look at the build', '/remote-control  x']) {
    assert.equal(remoteControlSettle(p, false, true), 'none', `with text ${JSON.stringify(p)}, attached, not typed: typed, never dropped`);
    assert.equal(remoteControlSettle(p, true, true), 'none', `with text ${JSON.stringify(p)}, typed: its transcript is the proof, not an attachment that may predate it`);
  }
});

test('#288: the registry reader keeps only that Remote Control is attached, never the id', { skip: process.platform === 'win32' }, async () => {
  const aios = await import('../main/aios');
  const heron = () => aios.listRunningAgents().find((a) => a.name === 'heron');
  entry({ bridgeSessionId: 'session_0123456789abcdef' });
  assert.equal(heron()?.remoteControl, true);
  assert.ok(!JSON.stringify(heron()).includes('session_0123456789abcdef'), 'the bridge id itself is not carried');
  entry({});
  assert.equal(heron()?.remoteControl, undefined, 'no bridgeSessionId: not attached');
  for (const v of ['', '   ', null, 42, true, {}]) {
    entry({ bridgeSessionId: v });
    assert.equal(heron()?.remoteControl, undefined, JSON.stringify(v));
  }
});

/* The fulfiller's wiring: read from the source, as the other bus tests do. */
const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
const runSend = bus.slice(bus.indexOf('async function runSendOnce('), bus.indexOf('function runSpawn('));
const settledFn = runSend.slice(runSend.indexOf('const settledByRegistry'), runSend.indexOf('  for (;;) {'));

test('#288 wiring: the send target carries the flag from the registry', () => {
  const tbn = bus.slice(bus.indexOf('function targetByName('), bus.indexOf('function processTable('));
  assert.match(tbn, /remoteControl\?: true/);
  assert.match(tbn, /\.\.\.\(hit\.remoteControl \? \{ remoteControl: true as const \} : \{\}\)/);
});

test('#288 wiring: checked at the top of every pass, before any hold, give-up or type', () => {
  assert.ok(runSend.length > 1000 && settledFn.length > 50, 'found runSendOnce and settledByRegistry');
  const loop = runSend.slice(runSend.indexOf('  for (;;) {'));
  const check = loop.indexOf('if (isRc && settledByRegistry(target)) return;');
  assert.ok(check > 0, 'the check is in the loop');
  assert.ok(check < loop.indexOf('decideSend('), 'before the busy/undeliverable decision');
  assert.ok(check < loop.indexOf('markUndelivered('), 'before any dead letter');
  assert.ok(check < loop.indexOf("emit(win(), 'sendByName'"), 'before typing');
  assert.ok(loop.indexOf('if (!target && stoppedByAmbiguity()) return;') < check, 'after the name is known to mean one session');
});

test('#288 wiring: after the typing, each verify tick asks the registry before the transcript', () => {
  const verify = runSend.slice(runSend.indexOf('const until = Date.now() + VERIFY_WINDOW_MS;'));
  const reg = verify.indexOf('if (isRc && settledByRegistry(targetByName(req.name))) return;');
  assert.ok(reg > 0 && reg < verify.indexOf('const now = count(sessionId);'), 'registry first, then the transcript');
});

test('#288 wiring: a settled send ends with no dead letter, and only while its file is still ours', () => {
  assert.match(settledFn, /remoteControlSettle\(rcPrompt, !!firstTypedAt,/, 'typed or not is the send\'s own first-type time');
  assert.match(settledFn, /if \(settle === 'none'\) return false;/);
  assert.match(settledFn, /if \(!fs\.existsSync\(heldPath\)\) return true;/);
  assert.match(settledFn, /fs\.unlinkSync\(heldPath\)/);
  assert.doesNotMatch(settledFn, /markUndelivered|releaseForSibling|emit\(/, 'never a dead letter, a hand-off or a type');
  assert.match(runSend, /const isRc = isRemoteControlSend\(rcPrompt\);/);
});
