/**
 * A session the registry calls busy only because background agents are running, while its own turn is idle.
 * The rules (core/turnGate) and the reader (main/transcriptSince turnStateOf) are run here; the send loop's use of
 * them is checked by reading the source, like the #179 gate's.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { turnState, busyHoldStep, holdText, backgroundGiveUpReason, DELIVER_WHEN_TURN_IDLE, MAX_STEP_MS } from '../core/turnGate';
import { SUBAGENT_HOLD_MAX_MS } from '@the-aios/surface-core/subagentGate';
import { parseRequest } from '../core/commandBus';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

/* Transcript records in the shapes Claude Code 2.1.3xx writes (field order matters: bookkeeping records lead with
   `type`, conversation records lead with `parentUuid`). */
const rec = {
  prompt: (text = 'do the thing', meta = false) => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'user', ...(meta ? { isMeta: true } : {}), message: { role: 'user', content: text } }),
  toolResult: () => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
  toolUse: () => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'assistant', message: { role: 'assistant', model: 'm', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
  answer: () => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'assistant', message: { role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }),
  synthetic: () => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: No response from the server' }] } }),
  interrupt: () => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
  system: (subtype: string) => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'system', subtype }),
  compactSummary: () => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued…' } }),
  attachment: () => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'attachment', attachment: { type: 'x' } }),
  queue: (operation: string) => JSON.stringify({ type: 'queue-operation', operation, timestamp: 't' }),
  book: (type: string) => JSON.stringify({ type, sessionId: 's' }),
  apiRequest: () => JSON.stringify({ type: 'api-request', sessionId: 's' }),
  sidechain: (inner: string) => inner.replace('"isSidechain":false', '"isSidechain":true'),
};
/** A finished turn, exactly as written: the answer, the Stop hooks' summary, the turn's duration. */
const FINISHED = [rec.prompt(), rec.toolUse(), rec.toolResult(), rec.apiRequest(), rec.answer(), rec.system('stop_hook_summary'), rec.system('turn_duration')];

// ── turnState ───────────────────────────────────────────────────────────────

test('a turn is idle once Claude Code writes its turn_duration', () => {
  assert.equal(turnState(FINISHED), 'idle');
});

test('records written between turns decide nothing: still idle', () => {
  const after = ['away_summary', 'informational', 'local_command', 'bridge_status'].map(rec.system);
  const books = ['last-prompt', 'custom-title', 'agent-name', 'mode', 'permission-mode', 'session-owner', 'pr-link', 'bridge-session', 'file-history-snapshot', 'some-future-record'].map(rec.book);
  assert.equal(turnState([...FINISHED, ...after, ...books]), 'idle');
});

test('an answer is not the end of the turn: Stop hooks run after it, and a blocking one continues it', () => {
  assert.equal(turnState([rec.prompt(), rec.answer()]), 'running');
  assert.equal(turnState([rec.prompt(), rec.answer(), rec.system('stop_hook_summary')]), 'running');
});

test('anything that starts or continues a turn after the last end means a turn is running', () => {
  for (const [why, line] of [
    ['a typed prompt', rec.prompt()],
    ['a message from another session (written as a meta user record)', rec.prompt('Another session sent a message', true)],
    ['a background agent finishing', rec.prompt('<task-notification>\n<task-id>a1</task-id>')],
    ['a tool result', rec.toolResult()],
    ['a tool call', rec.toolUse()],
    ['a request to the model', rec.apiRequest()],
    ['a scheduled task firing', rec.system('scheduled_task_fire')],
  ] as const) {
    assert.equal(turnState([...FINISHED, line]), 'running', why);
  }
});

test('a queued item is not a turn: background agents\' notifications are queued in this file too', () => {
  // measured: enqueued, then removed as delivered_to_agent or absorbed_mid_turn, with the session's own turn idle
  assert.equal(turnState([...FINISHED, rec.queue('enqueue')]), 'idle');
  assert.equal(turnState([...FINISHED, rec.queue('enqueue'), rec.queue('remove')]), 'idle');
  // an item for the session itself is dequeued at once, and its user record decides
  assert.equal(turnState([...FINISHED, rec.queue('enqueue'), rec.queue('dequeue'), rec.prompt('x', true)]), 'running');
});

test('a turn that ended on an API error, or was interrupted, is over (no turn_duration follows those)', () => {
  assert.equal(turnState([rec.prompt(), rec.apiRequest(), rec.synthetic()]), 'idle');
  assert.equal(turnState([rec.prompt(), rec.toolUse(), rec.interrupt()]), 'idle');
});

test('a compaction keeps whatever state came before it', () => {
  const compacted = [rec.system('compact_boundary'), rec.compactSummary(), rec.attachment(), rec.attachment(), rec.system('informational')];
  assert.equal(turnState([...FINISHED, ...compacted]), 'idle', 'compacted while idle: still idle');
  assert.equal(turnState([rec.prompt(), rec.toolUse(), ...compacted]), 'running', 'compacted mid-turn: the turn goes on');
});

test("the operator's own local runs start no turn, but a running ! command is not idle", () => {
  for (const out of ['<local-command-stdout>ok</local-command-stdout>', '<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>', '<local-command-caveat>Caveat</local-command-caveat>']) {
    assert.equal(turnState([...FINISHED, rec.prompt(out, out.includes('caveat'))]), 'idle', out);
  }
  assert.equal(turnState([...FINISHED, rec.prompt('<bash-input>sleep 100</bash-input>')]), 'running');
});

test("a subagent's records in the main file are not this session's turn", () => {
  assert.equal(turnState([...FINISHED, rec.sidechain(rec.toolUse()), rec.sidechain(rec.toolResult())]), 'idle');
});

test('a tail that holds nothing decisive cannot tell: unknown, never idle', () => {
  assert.equal(turnState([]), 'unknown');
  assert.equal(turnState(['', '   ']), 'unknown');
  assert.equal(turnState([rec.book('mode'), rec.system('away_summary'), rec.attachment()]), 'unknown');
});

test('a cut or half-written line is skipped, never a reason to fail', () => {
  assert.equal(turnState(['"isSidechain":false,"type":"user"', ...FINISHED, '{"parentUuid":"p","type":"user","mess']), 'idle');
  // a request line is recognised by its lead alone: the big ones are never parsed
  assert.equal(turnState([...FINISHED, '{"type":"api-request-blob","hash":"x","message":{ cut here']), 'running');
});

// ── busyHoldStep ────────────────────────────────────────────────────────────

const base = { whenTurnIdle: false, backgroundMs: 0, lastBackgroundAt: 0, now: NOW };

test('a running turn holds exactly as before, and stops the background clock', () => {
  const s = busyHoldStep({ ...base, turn: 'running', backgroundMs: 5 * MIN, lastBackgroundAt: NOW - 3000 });
  assert.deepEqual(s, { do: 'hold', why: 'turn', backgroundMs: 5 * MIN, lastBackgroundAt: 0 });
});

test('a transcript that cannot tell is treated as a running turn: the old behaviour, never a guess', () => {
  const s = busyHoldStep({ ...base, turn: 'unknown', whenTurnIdle: true });
  assert.equal(s.do, 'hold');
  assert.equal(s.why, 'busy');
});

test('busy with an idle turn = background agents only: held, and the time is counted', () => {
  let s = busyHoldStep({ ...base, turn: 'idle' });
  assert.deepEqual(s, { do: 'hold', why: 'background', backgroundMs: 0, lastBackgroundAt: NOW }, 'the first sighting starts the clock at zero');
  s = busyHoldStep({ ...base, turn: 'idle', backgroundMs: s.backgroundMs, lastBackgroundAt: s.lastBackgroundAt, now: NOW + 3000 });
  assert.equal(s.backgroundMs, 3000);
});

test("after SUBAGENT_HOLD_MAX_MS on background agents alone it gives up (#179's cap, back in force)", () => {
  const near = { ...base, turn: 'idle' as const, lastBackgroundAt: NOW - 3000 };
  assert.equal(busyHoldStep({ ...near, backgroundMs: SUBAGENT_HOLD_MAX_MS - 3001 }).do, 'hold');
  assert.equal(busyHoldStep({ ...near, backgroundMs: SUBAGENT_HOLD_MAX_MS - 3000 }).do, 'give-up');
});

test('time spent on a running turn in between does not count, and does not reset what was counted', () => {
  let st = { backgroundMs: 0, lastBackgroundAt: 0 };
  let now = NOW;
  const pass = (turn: 'idle' | 'running') => {
    const s = busyHoldStep({ turn, whenTurnIdle: false, ...st, now });
    st = { backgroundMs: s.backgroundMs, lastBackgroundAt: s.lastBackgroundAt };
    now += 3000;
    return s.do;
  };
  for (let i = 0; i < 400; i++) assert.equal(pass('idle'), 'hold');        // ~20 min on agents
  for (let i = 0; i < 2000; i++) assert.equal(pass('running'), 'hold');    // a 100-min turn: never a dead letter
  const counted = st.backgroundMs;
  assert.ok(counted >= 19 * MIN && counted <= 20 * MIN, `kept ${counted}`);
  let last = 'hold';
  let passes = 0;
  while (last === 'hold' && passes < 2000) { last = pass('idle'); passes++; }
  assert.equal(last, 'give-up', 'the agents-only time adds up to the cap across the turn');
  assert.ok(passes * 3000 >= SUBAGENT_HOLD_MAX_MS - counted - 3000, 'and only the agents-only time counts');
});

test('a gap longer than MAX_STEP_MS (the machine slept) counts as MAX_STEP_MS', () => {
  const s = busyHoldStep({ ...base, turn: 'idle', lastBackgroundAt: NOW - 8 * 60 * MIN });
  assert.equal(s.backgroundMs, MAX_STEP_MS);
  assert.equal(s.do, 'hold');
});

test('the opt-in types into an idle turn at once, agents or not', () => {
  const s = busyHoldStep({ ...base, turn: 'idle', whenTurnIdle: true });
  assert.equal(s.do, 'type');
  assert.equal(s.why, 'background');
  // …even past the cap: the sender asked for it to be typed, so there is nothing to give up on
  assert.equal(busyHoldStep({ ...base, turn: 'idle', whenTurnIdle: true, backgroundMs: SUBAGENT_HOLD_MAX_MS * 2 }).do, 'type');
});

test('the opt-in never types into a running turn, or one it cannot see', () => {
  assert.equal(busyHoldStep({ ...base, turn: 'running', whenTurnIdle: true }).do, 'hold');
  assert.equal(busyHoldStep({ ...base, turn: 'unknown', whenTurnIdle: true }).do, 'hold');
});

// ── what the held file and the dead letter say ──────────────────────────────

test('each hold reason names the session and what happens next', () => {
  assert.match(holdText('turn', 'lead'), /'lead' is in the middle of a turn/);
  assert.match(holdText('busy', 'lead'), /'lead' is busy/);
  assert.match(holdText('background', 'lead'), /idle at its prompt but has background agents running/);
  assert.match(holdText('background', 'lead'), /60 min/);
  assert.match(holdText('background', 'lead'), /"deliver":"when-turn-idle"/);
  /* 0.20.0 hand test, A9: the text said only "send with deliver:when-turn-idle", and a new send that way waited behind
     this one (oldest first, another sender cannot replace). It now names the one way that works: the same sender, with
     "replaces" naming this message's file. */
  assert.match(holdText('background', 'lead', 'a9-1.json'), /send it again from the same sender with "deliver":"when-turn-idle" and "replaces":"a9-1\.json"/);
  assert.match(holdText('background', 'lead', 'a9-1.json'), /without "replaces" waits behind this one/);
  assert.match(holdText('background', 'lead'), /"replaces":"<this file>"/, 'no name known: says what to put there');
  const bus = require('node:fs').readFileSync('src/main/commandBus.ts', 'utf8') as string;
  assert.match(bus, /holdText\(step\.why, req\.name, step\.why === 'background' \? writtenName\(path\.basename\(heldPath\)\) : ''\)/, 'the App passes the file name the sender wrote');
  assert.doesNotMatch(bus, /typing it now, as the sender asked/, 'the log does not claim a type that the queue may still hold back');
  assert.match(holdText('status', 'lead', "'lead' is waiting"), /'lead' is waiting/);
  assert.match(holdText('status', 'lead', "'lead' is waiting", 'waiting'), /dialog or a prompt/);
  assert.match(holdText('queue', 'lead', 'a.json.holding'), /behind an older message to 'lead' \(a\.json\.holding\)/);
  assert.match(holdText('subagents', 'lead'), /background subagents/);
  assert.match(holdText('draft', 'lead'), /input box of 'lead' holds text that was not sent/);
});

test('the background dead letter says what happened and what to do, typed or not', () => {
  const never = backgroundGiveUpReason('lead', 61 * MIN, false);
  assert.match(never, /'lead' was idle at its prompt but kept background agents running for 61 min/);
  assert.match(never, /not typed into it/);
  assert.match(never, /"deliver":"when-turn-idle"/);
  const once = backgroundGiveUpReason('lead', 61 * MIN, true);
  assert.match(once, /typed into 'lead' once/);
  assert.match(once, /not typed again/);
});

// ── the request field ───────────────────────────────────────────────────────

test('"deliver":"when-turn-idle" is read on a send, in any case and spacing', () => {
  for (const v of ['when-turn-idle', ' When-Turn-Idle ']) {
    const r = parseRequest(JSON.stringify({ action: 'send', name: 'lead', prompt: 'hi', deliver: v }));
    assert.equal(r?.deliver, DELIVER_WHEN_TURN_IDLE, JSON.stringify(v));
    assert.equal(r?.fieldError, undefined);
  }
});

test('absent means the old behaviour, and nothing changes for a request without it', () => {
  const r = parseRequest(JSON.stringify({ action: 'send', name: 'lead', prompt: 'hi' }));
  assert.equal(r?.deliver, undefined);
  assert.equal(r?.fieldError, undefined);
  assert.equal(parseRequest(JSON.stringify({ action: 'send', name: 'lead', prompt: 'hi', deliver: null }))?.fieldError, undefined);
});

test('a value it does not know is refused naming the field, never delivered another way', () => {
  for (const v of ['when-idle', 'now', 7, true]) {
    const r = parseRequest(JSON.stringify({ action: 'send', name: 'lead', prompt: 'hi', deliver: v }));
    assert.equal(r?.deliver, undefined);
    assert.equal(r?.fieldError?.field, 'deliver', JSON.stringify(v));
    assert.match(r?.fieldError?.reason ?? '', /when-turn-idle/);
  }
});

test('the field belongs to send only: other verbs ignore it', () => {
  const r = parseRequest(JSON.stringify({ action: 'spawn', name: 'lead', task: 'hi', deliver: 'nonsense' }));
  assert.equal(r?.deliver, undefined);
  assert.equal(r?.fieldError, undefined);
});

// ── the reader ──────────────────────────────────────────────────────────────

function fakeTranscript(sid: string, lines: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turngate-'));
  fs.mkdirSync(path.join(dir, 'projects', '-x'), { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = dir;
  const f = path.join(dir, 'projects', '-x', `${sid}.jsonl`);
  fs.writeFileSync(f, lines.join('\n') + '\n');
  return f;
}

test('turnStateOf reads the end of the real file', async () => {
  const { turnStateOf } = await import('../main/transcriptSince');
  const f = fakeTranscript('sess-a1b2c3d4', FINISHED);
  assert.equal(turnStateOf('sess-a1b2c3d4'), 'idle');
  fs.appendFileSync(f, rec.prompt('next', true) + '\n');
  assert.equal(turnStateOf('sess-a1b2c3d4'), 'running', 'a changed file is read again, not served from the cache');
  assert.equal(turnStateOf('no-such-session'), 'unknown');
});

test('turnStateOf reaches further back when the end holds only bookkeeping', async () => {
  const { turnStateOf, TURN_TAIL_STEPS } = await import('../main/transcriptSince');
  const filler = rec.book('api-request-route').replace('"s"}', `"s","pad":"${'x'.repeat(4000)}"}`);
  const many = Math.ceil((TURN_TAIL_STEPS[0] * 1.5) / filler.length);
  fakeTranscript('sess-e5f6a7b8', [...FINISHED, ...Array(many).fill(filler)]);
  assert.equal(turnStateOf('sess-e5f6a7b8'), 'idle');
});

// ── the send loop's use of it (read from the source) ────────────────────────

test('the busy hold asks the transcript, and only for a busy target', () => {
  const src = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  const hold = src.indexOf("if (decision.do === 'hold')");
  assert.ok(hold > 0);
  const step = src.indexOf('busyHoldStep(', hold);
  assert.ok(step > hold, 'the busy hold goes through busyHoldStep');
  assert.match(src.slice(hold, step), /isBusy\(target\.status\)/, 'only a busy target is read for its turn');
  assert.match(src, /backgroundGiveUpReason\(/, 'a background-only give-up is a dead letter with its own reason');
});

test('the opt-in skips the subagent hold but keeps the landed-in-a-subagent guard', () => {
  const src = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.match(src, /subLive: typeIntoIdleTurn \? 0 : liveSubagents\(/, 'opted in and the turn idle: the subagent hold does not apply');
  assert.match(src, /if \(firstTypedAt && landedInSubagent\(sessionId\)\) return;/, '#179: a copy in a subagent still ends the send');
  assert.match(src, /if \(now <= before && landedInSubagent\(sessionId\)\) return;/, '…in the verify loop too');
});

test('a send whose request has a field it cannot honour is refused before anything is typed', () => {
  const src = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  const fn = src.indexOf('async function runSend(');
  const refuse = src.indexOf('if (req.fieldError) { markUndelivered(heldPath, req, req.fieldError.reason); return; }', fn);
  const firstType = src.indexOf("emit(win(), 'sendByName'", fn);
  assert.ok(refuse > fn && refuse < firstType, 'refused at the top of runSend');
});

// ── the held file's note ────────────────────────────────────────────────────

test('writeHoldNote adds _hold and keeps every other field', async () => {
  const { writeHoldNote } = await import('../main/holdNote');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holdnote-'));
  const f = path.join(dir, 'lead.json.holding');
  const body = { action: 'send', name: 'lead', prompt: 'hi', _claim: { surface: 'app', pid: 1, at: 2 }, _queuedAt: 3 };
  fs.writeFileSync(f, JSON.stringify(body));
  const note = { why: 'background' as const, text: holdText('background', 'lead'), since: NOW, surface: 'app' };
  assert.equal(writeHoldNote(f, note), true);
  const got = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepEqual(got, { ...body, _hold: note });
  assert.equal(writeHoldNote(f, null), true, 'null removes it');
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), body);
  assert.equal(writeHoldNote(f, null), false, 'nothing to remove: not rewritten');
  assert.deepEqual(fs.readdirSync(dir), ['lead.json.holding'], 'no temporary file left behind');
});

test('writeHoldNote never brings back a held file that was moved away (that is how a sender cancels)', async () => {
  const { writeHoldNote } = await import('../main/holdNote');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holdnote-'));
  const f = path.join(dir, 'lead.json.holding');
  assert.equal(writeHoldNote(f, { why: 'turn', text: 't', since: NOW, surface: 'app' }), false);
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing created');
});

test('the inbox README documents the hold note, the background cap and the opt-in', async () => {
  const { buildInboxReadme } = await import('../core/inboxReadme');
  const doc = buildInboxReadme('0.2.0');
  assert.match(doc, /_hold \{why,text,since\}/);
  assert.match(doc, /Busy is not always a turn/);
  assert.match(doc, /60 min in all, then is dead-lettered/);
  assert.match(doc, /"deliver": "when-turn-idle"/);
  assert.match(doc, /"surface": "app"/, 'Glass does not read it, so the doc says how to make sure the App takes it');
  assert.match(doc, /move its `\.holding` file out of this folder/, 'how to cancel a waiting message');
});
