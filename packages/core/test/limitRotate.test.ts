/**
 * aios-app#357: the rule for switching accounts when a session stops on Claude Code's usage limit.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { RESUME_LINE, SWAP_COOLDOWN_SECS, afterAppended, lastSwapAt, limitDecision, limitHitOf, scanAppended, seeAccount, toResume, type AccountSeen, type LimitRuleInput, type Stopped } from '../src/limitRotate';

/** The record Claude Code writes when a session hits the limit, as found in a real transcript (ids trimmed). */
const LIMIT_5H = { type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 1:30pm (America/New_York)" }] } };
const limitRec = (text: string) => ({ ...LIMIT_5H, message: { ...LIMIT_5H.message, content: [{ type: 'text', text }] } });
const prompt = (text: string) => ({ type: 'user', message: { role: 'user', content: text } });
const toolResult = (text: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: text }] } });
const said = (text: string) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const lines = (...recs: unknown[]) => recs.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';

test('the limit is the session\'s own API-error record, never the phrase quoted anywhere else', () => {
  assert.deepEqual(limitHitOf(LIMIT_5H), { kind: 'five_hour', resets: '1:30pm (America/New_York)' });
  assert.deepEqual(limitHitOf(limitRec("You've hit your weekly limit · resets Mon 9am")), { kind: 'weekly', resets: 'Mon 9am' });
  assert.deepEqual(limitHitOf(limitRec("You've hit your Opus weekly limit ∙ resets Dec 21")), { kind: 'weekly', resets: 'Dec 21' });
  assert.deepEqual(limitHitOf(limitRec("You've hit your 5-hour limit")), { kind: 'five_hour', resets: '' });
  const quoted = "You've hit your 5-hour limit · resets 1:30pm (America/New_York)";
  assert.equal(limitHitOf(said(quoted)), null, 'the session saying it, in its own reply');
  assert.equal(limitHitOf(toolResult(quoted)), null, 'a file or another session quoted through a tool');
  assert.equal(limitHitOf(prompt(quoted)), null, 'a prompt carrying it');
  assert.equal(limitHitOf({ ...LIMIT_5H, error: 'overloaded' }), null, 'another API error');
  assert.equal(limitHitOf({ ...LIMIT_5H, isApiErrorMessage: false }), null);
  assert.equal(limitHitOf(limitRec('Rate limited: ' + quoted)), null, 'only the line itself, from its start');
  for (const junk of [null, 'x', 3, {}, { type: 'assistant' }]) assert.equal(limitHitOf(junk), null);
});

test('stopped means the last thing was the limit, with no typed prompt after it', () => {
  assert.deepEqual(scanAppended(lines(prompt('go'), LIMIT_5H)), { stopped: { kind: 'five_hour', resets: '1:30pm (America/New_York)' }, movedOn: false });
  assert.deepEqual(scanAppended(lines(LIMIT_5H, prompt('continue'))), { stopped: null, movedOn: true }, 'prompted again: moved on');
  assert.deepEqual(scanAppended(lines(LIMIT_5H, toolResult('x'))).stopped?.kind, 'five_hour', 'a tool result is not a prompt');
  const mixed = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'x' }, { type: 'text', text: '[Request interrupted by user for tool use]' }] } };
  assert.deepEqual(scanAppended(lines(LIMIT_5H, mixed)).stopped?.kind, 'five_hour', 'a tool result with text beside it is not a prompt either');
  assert.deepEqual(scanAppended(lines(LIMIT_5H, { ...prompt('<local-command-stdout>'), isMeta: true })).stopped?.kind, 'five_hour', 'an injected record is not a prompt');
  assert.deepEqual(scanAppended(lines(LIMIT_5H, '{not json', '')).stopped?.kind, 'five_hour', 'unparseable lines are skipped');
  assert.deepEqual(scanAppended(lines(prompt('a'), said("You've hit your 5-hour limit · resets 2pm"))), { stopped: null, movedOn: false });
  assert.deepEqual(scanAppended(''), { stopped: null, movedOn: false });
});

test('the cooldown reads the framework\'s swap log as the watcher does: actual swaps only', () => {
  const log = [
    { ts: 100, action: 'rotate', rc: 0 },
    { ts: 300, action: 'declined', rc: 0 },
    { ts: 250, action: 'rotate', rc: 0, reason: 'manual' },
    { ts: 400, action: 'rotate', rc: 1 },
  ].map((r) => JSON.stringify(r)).join('\n') + '\nnot json\n';
  assert.equal(lastSwapAt(log), 250);
  assert.equal(lastSwapAt(''), 0);
  assert.equal(SWAP_COOLDOWN_SECS, 900, 'the watcher\'s COOLDOWN_SECS');
});

test('the rule: switch only when rotation is on, not paused, past the cooldown, and the framework calls another account available', () => {
  const now = 10_000;
  const row = (email: string, state: string, rotation = true) => ({ email, alias: '', state, detail: '', rotation });
  const base: LimitRuleInput = { rotationEnabled: true, pausedUntil: null, rows: [row('a@x.io', 'active'), row('b@x.io', 'capped'), row('c@x.io', 'available')], current: 'a@x.io', lastSwap: 0, now };
  assert.deepEqual(limitDecision(base), { act: 'switch', to: 'c@x.io' });
  assert.deepEqual(limitDecision({ ...base, rotationEnabled: false }), { act: 'stay', why: 'off' });
  assert.deepEqual(limitDecision({ ...base, rotationEnabled: null }), { act: 'stay', why: 'unknown' }, 'a framework that cannot say');
  assert.deepEqual(limitDecision({ ...base, rows: [row('a@x.io', 'unknown'), row('c@x.io', 'unknown')] }), { act: 'stay', why: 'unknown' }, 'an older list: no guessing');
  assert.deepEqual(limitDecision({ ...base, pausedUntil: now + 1 }), { act: 'stay', why: 'paused' });
  assert.deepEqual(limitDecision({ ...base, pausedUntil: now - 1 }), { act: 'switch', to: 'c@x.io' }, 'a pause that ended');
  assert.deepEqual(limitDecision({ ...base, lastSwap: now - SWAP_COOLDOWN_SECS + 1 }), { act: 'stay', why: 'cooldown' });
  assert.deepEqual(limitDecision({ ...base, lastSwap: now - SWAP_COOLDOWN_SECS }), { act: 'switch', to: 'c@x.io' }, 'the cooldown has passed');
  assert.deepEqual(limitDecision({ ...base, rows: [row('a@x.io', 'active'), row('b@x.io', 'capped'), row('c@x.io', 'available', false)] }), { act: 'stay', why: 'none' }, 'out of rotation');
  assert.deepEqual(limitDecision({ ...base, rows: [row('a@x.io', 'available'), row('b@x.io', 'expired')] }), { act: 'stay', why: 'none' }, 'never the account it stopped on');
});

test('resume: once the account changed (by the App or by the watcher) and settled, each session that stopped under another account', () => {
  const s = (account: string): Stopped => ({ hit: { kind: 'five_hour', resets: '' }, account, at: 0 });
  const stopped = new Map([['s1', s('a@x.io')], ['s2', s('a@x.io')], ['s3', s('c@x.io')]]);
  assert.deepEqual(toResume(stopped, 'c@x.io', 1000, 6000), ['s1', 's2']);
  assert.deepEqual(toResume(stopped, 'c@x.io', 1000, 5999), [], 'not before the change settles');
  assert.deepEqual(toResume(stopped, 'a@x.io', 1000, 99_000).length, 1, 'the current account\'s own stops wait');
  assert.deepEqual(toResume(stopped, '', 0, 99_000), [], 'no account read: nothing');
  assert.equal(RESUME_LINE, 'continue');
});

/* Records as Claude Code writes them, the contents replaced. A local command starts no turn; a plugin's command does. */
const answer = (more: object = {}, message: object = {}) => ({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'Done.' }], ...message }, ...more });
const local = (name: string, out: string) => [
  { ...prompt('<local-command-caveat>Caveat: the messages below were generated by the user while running local commands.</local-command-caveat>'), isMeta: true },
  prompt(`<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args></command-args>`), prompt(`<local-command-stdout>${out}</local-command-stdout>`)];
const today = prompt('<command-message>aios:today</command-message>\n<command-name>/aios:today</command-name>');

/** What came after the limit, and whether the session is still stopped (aios-app#464, aios-glass#108). */
const AFTER: [string, object[], boolean][] = [
  ['a prompt', [prompt('go on')], false],
  ['nothing', [], true],
  ['a tool result', [toolResult('go on')], true],
  ['a prompt, then the limit again', [prompt('go on'), LIMIT_5H], true],
  ['a prompt, an answer, then the limit again', [prompt('go on'), answer(), LIMIT_5H], true],
  ['/login', local('login', 'Login successful'), true],
  ['/usage', local('usage', 'Usage'), true],
  ['Esc', [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }], true],
  ['/login, then a prompt', [...local('login', 'Login successful'), prompt('go on')], false],
  ['a plugin command with an answer', [today, answer()], false],
  ['a command named first, with an answer', [local('compact', '')[1], answer()], false],
  ['another API error', [answer({ isApiErrorMessage: true, error: 'overloaded' })], true],
  ['a line Claude Code wrote itself', [answer({}, { model: '<synthetic>' })], true],
  ["a subagent's answer", [answer({ isSidechain: true })], true],
];
test('what counts as moved on, read in one look or in two', () => {
  const stands = (r: ReturnType<typeof afterAppended>, before: boolean): boolean => (r === null ? before : r !== 'movedOn');
  for (const [name, after, still] of AFTER) {
    assert.equal(stands(afterAppended(lines(LIMIT_5H, ...after), false), false), still, `${name}, in one look`);
    assert.equal(stands(afterAppended(after.length ? lines(...after) : '', true), true), still, `${name}, in two`);
    if (!after.includes(LIMIT_5H)) assert.equal(afterAppended(after.length ? lines(...after) : '', false), null, `${name}, with no limit before it: no change`);
  }
  assert.deepEqual(afterAppended(lines(prompt('go'), LIMIT_5H), false), { kind: 'five_hour', resets: '1:30pm (America/New_York)' }, 'the limit itself is handed back, with its reset');
  assert.deepEqual(afterAppended('{cut\n' + lines(LIMIT_5H) + 'null\n\n', false), { kind: 'five_hour', resets: '1:30pm (America/New_York)' }, 'lines that are not records are skipped');
});

test('a stop first read together with a new account counts under the one before (aios-app#466, aios-glass#108)', () => {
  const start: AccountSeen = { last: '', changedAt: 0 };
  const first = seeAccount(start, 'a@x.io', 100);
  assert.deepEqual(first, { seen: { last: 'a@x.io', changedAt: 0 }, stopsUnder: 'a@x.io' }, 'the first look is no change');
  const same = seeAccount(first!.seen, 'a@x.io', 200);
  assert.deepEqual(same, { seen: { last: 'a@x.io', changedAt: 0 }, stopsUnder: 'a@x.io' });
  assert.equal(seeAccount(same!.seen, '', 250), null, 'no account to be read: nothing is taken up');
  const changed = seeAccount(same!.seen, 'b@x.io', 300);
  assert.deepEqual(changed, { seen: { last: 'b@x.io', changedAt: 300 }, stopsUnder: 'a@x.io' });
  assert.deepEqual(seeAccount(changed!.seen, 'b@x.io', 400), { seen: { last: 'b@x.io', changedAt: 300 }, stopsUnder: 'b@x.io' }, 'the next look is under the new one');
  const stops = new Map<string, Stopped>([['s', { hit: { kind: 'five_hour', resets: '' }, account: changed!.stopsUnder, at: 300 }]]);
  assert.deepEqual(toResume(stops, 'b@x.io', changed!.seen.changedAt, 6000), ['s'], 'so it is told to continue');
});
