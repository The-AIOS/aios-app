/**
 * #357: rotate on the limit message. The rule is pure (core/limitRotate); main follows the in-App sessions' transcripts,
 * switches with the framework's own command, and resumes through the bus.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RESUME_LINE, SWAP_COOLDOWN_SECS, lastSwapAt, limitDecision, limitHitOf, scanAppended, toResume, type LimitRuleInput, type Stopped } from '../core/limitRotate';

const ROOT = path.join(__dirname, '..', '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** The record Claude Code writes when a session hits the limit, as found in a real transcript (ids trimmed). */
const LIMIT_5H = { type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 1:30pm (America/Monterrey)" }] } };
const limitRec = (text: string) => ({ ...LIMIT_5H, message: { ...LIMIT_5H.message, content: [{ type: 'text', text }] } });
const prompt = (text: string) => ({ type: 'user', message: { role: 'user', content: text } });
const toolResult = (text: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: text }] } });
const said = (text: string) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const lines = (...recs: unknown[]) => recs.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';

test('the limit is the session\'s own API-error record, never the phrase quoted anywhere else', () => {
  assert.deepEqual(limitHitOf(LIMIT_5H), { kind: 'five_hour', resets: '1:30pm (America/Monterrey)' });
  assert.deepEqual(limitHitOf(limitRec("You've hit your weekly limit · resets Mon 9am")), { kind: 'weekly', resets: 'Mon 9am' });
  assert.deepEqual(limitHitOf(limitRec("You've hit your Opus weekly limit ∙ resets Dec 21")), { kind: 'weekly', resets: 'Dec 21' });
  assert.deepEqual(limitHitOf(limitRec("You've hit your 5-hour limit")), { kind: 'five_hour', resets: '' });
  const quoted = "You've hit your 5-hour limit · resets 1:30pm (America/Monterrey)";
  assert.equal(limitHitOf(said(quoted)), null, 'the session saying it, in its own reply');
  assert.equal(limitHitOf(toolResult(quoted)), null, 'a file or another session quoted through a tool');
  assert.equal(limitHitOf(prompt(quoted)), null, 'a prompt carrying it');
  assert.equal(limitHitOf({ ...LIMIT_5H, error: 'overloaded' }), null, 'another API error');
  assert.equal(limitHitOf({ ...LIMIT_5H, isApiErrorMessage: false }), null);
  assert.equal(limitHitOf(limitRec('Rate limited: ' + quoted)), null, 'only the line itself, from its start');
  for (const junk of [null, 'x', 3, {}, { type: 'assistant' }]) assert.equal(limitHitOf(junk), null);
});

test('stopped means the last thing was the limit, with no typed prompt after it', () => {
  assert.deepEqual(scanAppended(lines(prompt('go'), LIMIT_5H)), { stopped: { kind: 'five_hour', resets: '1:30pm (America/Monterrey)' }, movedOn: false });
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

test('main: the sessions it watches, where it starts reading, the switch it uses, and the resume through the bus', () => {
  const svc = read('src/main/limitRotate.ts');
  const main = read('src/main/main.ts');
  assert.match(main, /limitRotate\.start\(\(text\) => \{ const w = mainWin; if \(w && !w\.isDestroyed\(\)\) w\.webContents\.send\('shell:intent', \{ text, kind: 'toast' \}\); \}\);/);
  assert.match(svc, /const ids = aios\.inAppSessionIds\(all\);/, 'only the sessions in this App\'s panes');
  assert.match(svc, /if \(!offsets\.has\(id\)\) \{ offsets\.set\(id, size\); return ''; \}/, 'a limit from before it looked is history');
  assert.match(svc, /const r = await aios\.swapAccount\(d\.to\);/, 'the framework\'s own switch, through the validated path');
  assert.match(svc, /aios\.rotationRuleNow\(\)/);
  assert.match(svc, /path\.join\(aios\.claudeConfigDir\(\), 'swap-log\.jsonl'\)/);
  assert.match(svc, /JSON\.stringify\(\{ action: 'send', name, from: 'aios-app-limit', prompt: RESUME_LINE \}\)/, 'one resume line, through the spawn inbox');
  assert.match(svc, /fs\.renameSync\(tmp, path\.join\(dir, `\$\{base\}\.json`\)\)/, 'written whole, then named .json');
  assert.match(svc, /stopped\.delete\(id\); \}/, 'each stopped session is resumed once');
  assert.match(svc, /const tell = waiting\.some\(\(s\) => !s\.told\);/, 'the operator is told once per wave');
  const aiosSrc = read('src/main/aios.ts');
  assert.match(aiosSrc, /export function rotationRuleNow\(\): \{ rows: AccountRow\[\]; enabled: boolean \| null; pausedUntil: number \| null \} \{\n\s+return \{ rows: swapCache\.rows, enabled: rotationCache \? rotationCache\.enabled\.value : null, pausedUntil: swapCache\.rule \? swapCache\.rule\.pausedUntil : null \};/);
});

test('every locale says it', () => {
  for (const loc of fs.readdirSync(path.join(ROOT, 'src', 'i18n', 'locales')).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(read(path.join('src', 'i18n', 'locales', loc))) as Record<string, string>;
    for (const k of ['limit.kindFiveHour', 'limit.kindWeekly', 'limit.switchedResumed', 'limit.changedResumed', 'limit.noAccount', 'limit.noAccountNoReset', 'limit.switchFailed']) assert.ok(d[k], `${loc} ${k}`);
    assert.ok(d['limit.switchedResumed'].includes('{n}') && d['limit.noAccount'].includes('{resets}'), loc);
  }
});
