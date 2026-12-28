/**
 * #366: the install count, against its contract. The fixture is The-AIOS/forum COUNT-PRIVACY.md at forum main eacc148,
 * byte for byte, pinned by sha256: a new contract fails here until the code, the disclosure and the pin follow.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import { execFileSync } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  COUNT_CONTRACT_SHA256, COUNT_URL, COUNT_USER_AGENT, RETRY_MAX_MS, RETRY_MIN_MS,
  DNT_PROBE, OFF_RECORD, afterClose, afterPing, askedRecord, countAsk, countEnv, needsDntProbe, countVersion, doNotTrack, ensureCountDefault, shellDoNotTrack, readCountFile, readCountState, writeCountState, isoWeekUTC, newInstallSecret, nextStep, pingFields, pingOutcome, retryDelayMs, sendPing, weekEndsAt, weekId,
} from '../core/installCount';

const ROOT = path.join(__dirname, '..', '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const CONTRACT = path.join(ROOT, 'src', 'test', 'fixtures', 'COUNT-PRIVACY.md');
const contract = () => fs.readFileSync(CONTRACT, 'utf8');
const SECRET = 'a1'.repeat(32);

/** The ping's fields as the contract's section 1 table lists them, in order. */
function contractFields(): string[] {
  const c = contract();
  const from = c.indexOf('### `POST https://count.the-aios.com/v1/ping`');
  const to = c.indexOf('\n## 2.', from);
  assert.ok(from > 0 && to > from, 'the contract has the ping section');
  return [...c.slice(from, to).matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]);
}

const DAY = 24 * 60 * 60 * 1000;

test('the fixture is the contract, byte for byte, as pinned', () => {
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(CONTRACT)).digest('hex'), COUNT_CONTRACT_SHA256);
});

test('the contract states the rules the App follows: off until turned on, the question\'s words, the markers, the limits', () => {
  const c = contract();
  for (const line of [
    'Counting is off until the operator turns it on, in the App and, separately, in Glass. No secret is made and no ping is sent before that.',
    '> **Count this install?**',
    '> Help us know how many of us use the AIOS. If you say yes, the App keeps a random code on this computer and sends one ping a week. Change it anytime in Settings. [What\'s sent]',
    '> [Count this install]  [Don\'t count]',
    '"What\'s sent" links to the-aios.com/privacy',
    'The two buttons are the same size and weight, and neither is selected in advance.',
    '**"Don\'t count"** leaves counting off. The surface keeps a plain "off" marker, with no secret and no id in it, and does not ask again.',
    'The surface keeps a plain "asked" marker with its version and the day, and asks once more, at least 7 days later, with the same words and the same two buttons.',
    'If that one is closed too, counting stays off and Settings has the switch.',
    'A marker from an earlier version has no day: the week starts when the new version first runs.',
    'A question that was never seen, in a hidden window, or collapsed or silenced by the system or the editor, leaves counting off with no marker, and is asked again.',
    '**Settings** says what the surface keeps and sends, that nothing from the vault is sent and what turning it off does, with the "What\'s sent" link and the switch at any time.',
    'The page that "What\'s sent" links to, the-aios.com/privacy, says so.',
    '`DO_NOT_TRACK=1` in the environment, in the App and in Glass. While it is set, the surface does not ask and sends no ping.',
    'An operator who chose to count keeps that choice while a limit holds; the pings resume when the limit is lifted.',
  ]) assert.ok(c.includes(line), line);
  // the App's words are the contract's
  const en = JSON.parse(read('src/i18n/locales/en.json')) as Record<string, string>;
  assert.ok(c.includes(`> **${en['count.title']}**`));
  assert.ok(c.includes(`> ${en['count.lead']} [${en['count.sent']}]`));
  assert.ok(c.includes(`> [${en['count.yes']}]  [${en['count.no']}]`));
});

test('the ping sends exactly the contract\'s fields, in its order, to its endpoint, with its User-Agent and week id', () => {
  const c = contract();
  const f = pingFields(SECRET, '2026-W51', '0.21.0', '0.8.26');
  assert.ok(f);
  assert.deepEqual(Object.keys(f!), contractFields());
  assert.deepEqual(contractFields(), ['week_id', 'surface', 'surface_version', 'framework_release', 'week']);
  assert.ok(c.includes('`POST ' + COUNT_URL + '`'), 'the endpoint');
  assert.ok(c.includes('Its `User-Agent` is fixed: `' + COUNT_USER_AGENT + '`'), 'the User-Agent');
  assert.ok(c.includes('week_id = hex( HMAC-SHA256( install_secret, "aios-count/v1/week:" + week ) )'), 'the formula');
  assert.equal(f!.week_id, crypto.createHmac('sha256', Buffer.from(SECRET, 'hex')).update('aios-count/v1/week:2026-W51').digest('hex'));
  assert.match(f!.week_id, /^[0-9a-f]{64}$/);
  assert.equal(f!.surface, 'app');
});

test('the week id is the same all week, different every week, and different for another secret', () => {
  assert.equal(weekId(SECRET, '2026-W51'), weekId(SECRET, '2026-W51'));
  const ids = new Set(['2026-W50', '2026-W51', '2026-W52', '2027-W01'].map((w) => weekId(SECRET, w)));
  assert.equal(ids.size, 4);
  assert.notEqual(weekId(newInstallSecret(), '2026-W51'), weekId(SECRET, '2026-W51'));
});

test('the install secret: 32 random bytes from the secure source, as hex', () => {
  let asked = 0;
  const s = newInstallSecret((n) => { asked = n; return Buffer.alloc(n, 7); });
  assert.equal(asked, 32);
  assert.equal(s, '07'.repeat(32));
  assert.match(newInstallSecret(), /^[0-9a-f]{64}$/);
});

test('the ISO week is UTC, Monday to Sunday, with the year of its Thursday', () => {
  assert.equal(isoWeekUTC(new Date('2026-12-16T12:00:00Z')), '2026-W51');
  assert.equal(isoWeekUTC(new Date('2021-01-03T12:00:00Z')), '2020-W53');
  assert.equal(isoWeekUTC(new Date('2024-12-30T00:00:00Z')), '2025-W01');
  assert.equal(isoWeekUTC(new Date('2026-12-20T23:59:59Z')), '2026-W51');   // Sunday, last second
  assert.equal(isoWeekUTC(new Date('2026-12-21T00:00:00Z')), '2026-W52');   // Monday 00:00 UTC
  assert.equal(weekEndsAt(new Date('2026-12-16T12:00:00Z')), Date.parse('2026-12-21T00:00:00Z'));
  assert.equal(weekEndsAt(new Date('2026-12-21T00:00:00Z')), Date.parse('2026-12-28T00:00:00Z'));
});

test('versions outside the contract\'s format send nothing', () => {
  for (const ok of ['0.21.0', 'v0.8.26', '0.21.0-beta.1']) assert.ok(countVersion(ok), ok);
  for (const bad of ['', '0.21', '0.21.0 x', 'x', '0.21.0-' + 'a'.repeat(33), '0.21.0+build']) assert.equal(countVersion(bad), null, bad);
  assert.equal(pingFields(SECRET, '2026-W51', '0.21.0', null), null);
  assert.equal(pingFields('not-a-secret', '2026-W51', '0.21.0', '0.8.26'), null);
});

test('LIVE: the exact bytes on the wire, and the secret is not among them', async () => {
  let raw = Buffer.alloc(0);
  const server = net.createServer((sock) => {
    sock.on('data', (d: Buffer) => {
      raw = Buffer.concat([raw, d]);
      const s = raw.toString('latin1');
      const head = s.indexOf('\r\n\r\n');
      const len = /\r\nContent-Length: (\d+)\r\n/.exec(s);
      if (head > 0 && len && raw.length >= head + 4 + Number(len[1])) sock.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    const port = (server.address() as net.AddressInfo).port;
    const body = JSON.stringify(pingFields(SECRET, '2026-W51', '0.21.0', '0.8.26'));
    const status = await sendPing(body, `http://127.0.0.1:${port}/v1/ping`, 5000);
    assert.equal(status, 204);
    const expected =
      'POST /v1/ping HTTP/1.1\r\n' +
      `Host: 127.0.0.1:${port}\r\n` +
      'User-Agent: aios-count/1\r\n' +
      'Content-Type: application/json\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Connection: close\r\n' +
      '\r\n' +
      `{"week_id":"${weekId(SECRET, '2026-W51')}","surface":"app","surface_version":"0.21.0","framework_release":"0.8.26","week":"2026-W51"}`;
    assert.equal(raw.toString('latin1'), expected);
    const wire = raw.toString('latin1');
    for (const form of [SECRET, Buffer.from(SECRET, 'hex').toString('base64'), Buffer.from(SECRET, 'hex').toString('latin1')]) assert.ok(!wire.includes(form), 'the secret never appears');
  } finally {
    server.close();
  }
});

test('LIVE: a 3xx is dropped, never followed: one request reaches the server and nothing goes to the Location', async () => {
  let hits = 0;
  const server = net.createServer((sock) => {
    hits++;
    sock.on('data', () => sock.end('HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    const port = (server.address() as net.AddressInfo).port;
    const status = await sendPing('{}', `http://127.0.0.1:${port}/v1/ping`, 5000);
    assert.equal(status, 302);
    assert.equal(pingOutcome(status), 'drop');
    assert.equal(hits, 1);
  } finally { server.close(); }
});

test('the state file is owner-only, even over a leftover temp file with a wider mode', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-count-'));
  try {
    const file = path.join(dir, 'install-count.json');
    fs.writeFileSync(file + '.tmp', 'stale', { mode: 0o644 });
    fs.chmodSync(file + '.tmp', 0o644);
    writeCountState({ secret: SECRET }, file);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.ok(!fs.existsSync(file + '.tmp'));
    assert.deepEqual(readCountState(file), { secret: SECRET });
    fs.writeFileSync(file, '{"secret":"short"}');
    assert.equal(readCountState(file), null, 'no valid secret reads as off');
    assert.equal(readCountState(path.join(dir, 'missing.json')), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('LIVE: a network failure answers 0, so it is retried', async () => {
  const server = net.createServer(); await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((r) => server.close(() => r()));
  assert.equal(await sendPing('{}', `http://127.0.0.1:${port}/v1/ping`, 2000), 0);
});

test('the answers: 2xx done; 400 and 413 dropped; network, 429 and 5xx retried', () => {
  assert.equal(pingOutcome(204), 'done');
  for (const s of [400, 413, 404, 403, 301, 302, 307, 308]) assert.equal(pingOutcome(s), 'drop', String(s));
  for (const s of [0, 429, 500, 502, 503]) assert.equal(pingOutcome(s), 'retry', String(s));
});

test('a retry waits a random 1 to 6 hours, different between attempts, and never past the week', () => {
  assert.equal(retryDelayMs(() => 0), RETRY_MIN_MS);
  assert.ok(retryDelayMs(() => 0.999999) <= RETRY_MAX_MS);
  assert.equal(RETRY_MIN_MS, 3_600_000); assert.equal(RETRY_MAX_MS, 21_600_000);
  const seen = new Set(Array.from({ length: 20 }, () => retryDelayMs()));
  assert.ok(seen.size > 1, 'delays differ');
  for (const d of seen) assert.ok(d >= RETRY_MIN_MS && d <= RETRY_MAX_MS);
  const wed = Date.parse('2026-12-16T12:00:00Z');
  const r = afterPing({ secret: SECRET }, '2026-W51', 503, wed, () => 0.5);
  assert.equal(r.retryWeek, '2026-W51');
  assert.ok(r.retryAt! >= wed + RETRY_MIN_MS && r.retryAt! <= wed + RETRY_MAX_MS);
  const late = Date.parse('2026-12-20T22:00:00Z');   // Sunday 22:00 UTC: a 3 h retry would land in the next week
  assert.deepEqual(afterPing({ secret: SECRET }, '2026-W51', 0, late, () => 0.5), { secret: SECRET, settled: '2026-W51' });
  assert.deepEqual(afterPing({ secret: SECRET }, '2026-W51', 413, wed), { secret: SECRET, settled: '2026-W51' });
  assert.deepEqual(afterPing({ secret: SECRET, retryWeek: '2026-W51', retryAt: 1 }, '2026-W51', 204, wed), { secret: SECRET, settled: '2026-W51' });
});

test('when to send: off sends nothing; nothing before the notice-ack marker; once a week; a waiting retry waits; an old week is never sent', () => {
  const wed = Date.parse('2026-12-16T12:00:00Z');
  const S = { secret: SECRET, noticeAck: true };
  assert.deepEqual(nextStep(null, wed), { act: 'none' });
  assert.deepEqual(nextStep({ secret: 'bad', noticeAck: true }, wed), { act: 'none' });
  assert.deepEqual(nextStep({ secret: SECRET }, wed), { act: 'none' }, 'a secret the operator did not choose sends nothing');
  assert.deepEqual(nextStep({ secret: SECRET, noticeAck: false }, wed), { act: 'none' });
  assert.deepEqual(nextStep(S, wed), { act: 'send', week: '2026-W51' });
  assert.deepEqual(nextStep(S, wed, true), { act: 'none' }, 'DO_NOT_TRACK=1 after a yes: no ping');
  assert.deepEqual(nextStep({ ...S, retryWeek: '2026-W51', retryAt: wed - 1 }, wed, true), { act: 'none' }, 'no retry either');
  assert.deepEqual(nextStep({ ...S, settled: '2026-W51' }, wed), { act: 'none' });
  assert.deepEqual(nextStep({ ...S, retryWeek: '2026-W51', retryAt: wed + 1000 }, wed), { act: 'wait', until: wed + 1000, week: '2026-W51' });
  assert.deepEqual(nextStep({ ...S, retryWeek: '2026-W51', retryAt: wed - 1 }, wed), { act: 'send', week: '2026-W51' });
  const nextMon = Date.parse('2026-12-21T09:00:00Z');
  assert.deepEqual(nextStep({ ...S, settled: '2026-W51' }, nextMon), { act: 'send', week: '2026-W52' });
  assert.deepEqual(nextStep({ ...S, retryWeek: '2026-W51', retryAt: nextMon + 5000 }, nextMon), { act: 'send', week: '2026-W52' });
  assert.deepEqual(afterPing(S, '2026-W51', 204, wed), { secret: SECRET, settled: '2026-W51', noticeAck: true }, 'a ping keeps the marker');
});

test('opt-in: nothing is made with no record; a record the default made is withdrawn; an off record stays off; unreadable reads as off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-count-'));
  try {
    const file = path.join(dir, 'install-count.json');
    assert.deepEqual(readCountFile(file), { kind: 'unset' });
    assert.deepEqual(ensureCountDefault(file), { kind: 'unset' }, 'no record stays no record');
    assert.deepEqual(fs.readdirSync(dir), [], 'nothing is written before the operator chooses');
    writeCountState({ secret: SECRET }, file);
    assert.deepEqual(ensureCountDefault(file), { kind: 'unset' }, 'a secret without the marker was made by a build that counted by default: withdrawn');
    assert.deepEqual(fs.readdirSync(dir), [], 'secret and all');
    writeCountState({ secret: SECRET, noticeAck: true }, file);
    assert.deepEqual(ensureCountDefault(file), { kind: 'on', state: { secret: SECRET, noticeAck: true } }, 'the operator\'s choice is kept');
    const at = Date.parse('2027-01-04T18:30:00Z'), later = at + 30 * DAY;
    writeCountState(askedRecord('0.22.0', false, at), file);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"asked":"0.22.0","day":"2027-01-04"}', 'the asked record holds no secret, no id and no hour');
    assert.deepEqual(ensureCountDefault(file, later), { kind: 'asked', version: '0.22.0', day: '2027-01-04', last: false }, 'kept, with its day');
    writeCountState(askedRecord('0.22.1', true, at), file);
    assert.deepEqual(ensureCountDefault(file, later), { kind: 'asked', version: '0.22.1', day: '2027-01-04', last: true });
    // records 0.21.0 wrote: asked once gets the day this version first runs, and keeps it; asked twice stays as it is
    fs.writeFileSync(file, '{"asked":"0.21.0"}');
    assert.deepEqual(ensureCountDefault(file, at), { kind: 'asked', version: '0.21.0', day: '2027-01-04', last: false });
    ensureCountDefault(file, later);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"asked":"0.21.0","day":"2027-01-04"}', 'a later launch does not move the day');
    fs.writeFileSync(file, '{"asked":"0.21.1","last":true}');
    assert.deepEqual(ensureCountDefault(file, at), { kind: 'asked', version: '0.21.1', day: null, last: true });
    assert.equal(fs.readFileSync(file, 'utf8'), '{"asked":"0.21.1","last":true}');
    for (const day of ['yesterday', '2027-13-45', 5, null]) {
      fs.writeFileSync(file, JSON.stringify({ asked: '0.22.0', day }));
      assert.deepEqual(readCountFile(file), { kind: 'off' }, `a day that is not one: ${day}`);
    }
    fs.writeFileSync(file, JSON.stringify({ asked: '0.21.0', id: 'x' }));
    assert.deepEqual(readCountFile(file), { kind: 'off' }, 'an asked record carrying anything else is not one: it reads as off');
    writeCountState(OFF_RECORD, file);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"off":true}', 'the off record holds no secret');
    assert.deepEqual(ensureCountDefault(file), { kind: 'off' }, 'off stays off');
    assert.equal(readCountState(file), null);
    fs.writeFileSync(file, '{not json');
    assert.deepEqual(ensureCountDefault(file), { kind: 'off' }, 'present but unreadable is not unset');
    assert.equal(fs.readFileSync(file, 'utf8'), '{not json', 'and is not overwritten');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const core = read('src/core/installCount.ts');
  const ensure = /export function ensureCountDefault\(.*\): CountFile \{[\s\S]*?\n\}/.exec(core)![0];
  assert.ok(!/newInstallSecret/.test(ensure), 'the launch path makes no secret');
  assert.deepEqual(ensure.match(/writeCountState\(.*/g), ['writeCountState(askedRecord(f.version, false, now), file);'], 'and writes only the day of an asked record');
});

test('when the question is shown: no record, or once more at least 7 days after it was closed; never off, on, or under DO_NOT_TRACK=1', () => {
  assert.equal(doNotTrack({ DO_NOT_TRACK: '1' }), true);
  assert.equal(doNotTrack({ DO_NOT_TRACK: ' 1 ' }), true);
  for (const v of [undefined, '', '0', 'true', 'yes']) assert.equal(doNotTrack(v === undefined ? {} : { DO_NOT_TRACK: v }), false, String(v));
  const V = '0.22.0', at = Date.parse('2027-01-04T23:59:00Z'), start = Date.parse('2027-01-04');
  const closed = { kind: 'asked', version: V, day: '2027-01-04', last: false } as const, on = { kind: 'on', state: { secret: SECRET, noticeAck: true } } as const;
  assert.equal(countAsk({ kind: 'unset' }, {}, at), true, 'never asked, or never answered nor closed');
  assert.equal(countAsk({ kind: 'unset' }, { DO_NOT_TRACK: '1' }, at), false, 'DO_NOT_TRACK=1: not shown');
  for (const [now, ask] of [[at, false], [at + DAY, false], [at + 7 * DAY - 1, false], [start + 8 * DAY, true], [at + 400 * DAY, true], [at - 30 * DAY, false]] as const) assert.equal(countAsk(closed, {}, now), ask, new Date(now).toISOString());
  for (let h = 0; h < 24; h++) {   // whatever the hour it was closed at, 7 whole days pass first, and never more than 8
    const t = start + h * 3_600_000, rec = { ...closed, day: askedRecord(V, false, t).day };
    assert.deepEqual([countAsk(rec, {}, t + 7 * DAY - 1), countAsk(rec, {}, t + 8 * DAY)], [false, true], `closed at ${h}:00`);
  }
  assert.equal(countAsk({ ...closed, day: null }, {}, at + 400 * DAY), false, 'no day: not by itself');
  assert.equal(countAsk({ ...closed, last: true }, {}, at + 400 * DAY), false, 'closed twice: then only Settings');
  assert.equal(countAsk(closed, { DO_NOT_TRACK: '1' }, at + 9 * DAY), false);
  assert.equal(countAsk({ kind: 'off' }, {}, at), false, '"Don\'t count": not asked again');
  assert.equal(countAsk(on, {}, at), false, 'already counting');
  // what closing leaves
  assert.deepEqual(afterClose({ kind: 'unset' }, {}, V, at), { asked: V, day: '2027-01-04' });
  assert.deepEqual(afterClose(closed, {}, '0.22.1', at + 9 * DAY), { asked: '0.22.1', day: '2027-01-13', last: true }, 'the second close is the last');
  assert.equal(afterClose(closed, {}, '0.22.1', at + DAY), null, 'a question the App would not show leaves nothing');
  assert.equal(afterClose({ kind: 'unset' }, { DO_NOT_TRACK: '1' }, V, at), null, 'under DO_NOT_TRACK=1, nothing is stored');
  assert.equal(afterClose({ kind: 'off' }, {}, V, at), null);
  assert.equal(afterClose(on, {}, V, at), null);
});

test('DO_NOT_TRACK from the operator\'s login shell counts: a Dock or Finder launch does not inherit a shell export', () => {
  assert.equal(shellDoNotTrack(['welcome banner\n@@DNT=1@@\n']), true);
  assert.equal(shellDoNotTrack([null, '\n@@DNT= 1 @@\n']), true, 'any shell that sets it');
  for (const o of [['\n@@DNT=@@\n'], ['\n@@DNT=0@@\n'], [null], ['DO_NOT_TRACK=1 echoed by a banner'], ['@@DNT=1\n@@']]) assert.equal(shellDoNotTrack(o), false, JSON.stringify(o));
  assert.deepEqual(countEnv({ A: 'x' }, true), { A: 'x', DO_NOT_TRACK: '1' });
  assert.deepEqual(countEnv({ A: 'x' }, false), { A: 'x' });
  assert.equal(doNotTrack(countEnv({}, true)), true);
  const svc = read('src/main/installCount.ts');
  assert.match(svc, /const cp = execFile\(sh, \['-ilc', DNT_PROBE\], \{ timeout: 8000, killSignal: 'SIGKILL', windowsHide: true \}/, 'a login, interactive shell, killed outright at the timeout');
  assert.match(svc, /cp\.stdin\?\.end\(\);/, 'stdin closed at once, so a profile that reads it cannot wait out the timeout');
  assert.match(svc, /if \(!needsDntProbe\(process\.env\)\) return Promise\.resolve\(false\);/, 'no shells started when the App\'s own environment already says');
  assert.equal(needsDntProbe({}), true, 'a limit on every record: the shell is asked');
  assert.equal(needsDntProbe({ DO_NOT_TRACK: '1' }), false, 'already known from the environment');
  assert.match(svc, /const step = nextStep\(state, now\(\), limited\(\)\);/, 'no ping while DO_NOT_TRACK=1 is set, the yes kept');
  assert.match(svc, /if \(on\) \{\n\s+if \(limited\(\)\) return status\(\);/, 'no new secret while it is set');
  assert.match(svc, /function limited\(\): boolean \{ return doNotTrack\(countEnv\(process\.env, shellDnt\)\); \}/);
  assert.match(svc, /shellDnt = dnt;/, 'the question reads the shell\'s answer');
  assert.match(svc, /const env = countEnv\(process\.env, shellDnt\);\n\s+return \{ on: f\.kind === 'on', ask: countAsk\(f, env, Date\.now\(\)\), dnt: doNotTrack\(env\) \};/);
  assert.match(svc, /export async function checkNow[^{]*\{\n\s+if \(inFlight\) return;\n\s+await settle\(\);/, 'no ping before the default is settled');
  const main = read('src/main/main.ts');
  for (const h of ["'count:status', () => installCount.statusSettled()", "'count:set', (_e, on: unknown) => installCount.setEnabledSettled(on === true)", "'count:closed', () => installCount.closedSettled()"]) assert.ok(main.includes(h), h);
  assert.ok(!main.includes("'count:ack'"), 'no answer other than the operator\'s choice reaches the count');
});

test('LIVE: the probe snippet reads the variable from the environment a shell gives it', { skip: process.platform === 'win32' }, () => {
  const run = (env: NodeJS.ProcessEnv) => execFileSync('/bin/sh', ['-c', DNT_PROBE], { env, encoding: 'utf8' });
  assert.equal(shellDoNotTrack([run({ PATH: process.env.PATH, DO_NOT_TRACK: '1' })]), true);
  assert.equal(shellDoNotTrack([run({ PATH: process.env.PATH })]), false);
  assert.equal(shellDoNotTrack([run({ PATH: process.env.PATH, DO_NOT_TRACK: '0' })]), false);
});

test('the words: Settings stays short and links to the page that lists every field; no locale promises or says anonymous', () => {
  const en = JSON.parse(read('src/i18n/locales/en.json')) as Record<string, string>;
  for (const loc of fs.readdirSync(path.join(ROOT, 'src', 'i18n', 'locales')).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(read(path.join('src', 'i18n', 'locales', loc))) as Record<string, string>;
    assert.deepEqual(Object.keys(d).filter((k) => /^settings\.count/.test(k)), ['settings.count', 'settings.countHint', 'settings.countDntSet', 'settings.countOn', 'settings.countOff'], `${loc}: no field list in Settings`);
    assert.equal(d['settings.countHint'].match(/[.](?= |$)/g)?.length, 4, `${loc}: four sentences`);
  }
  // the maintainer's words for the question (Sat 19 Dec), and legal's: Settings carries the same line beside its switch
  const LINE = 'Help us know how many of us use the AIOS. If you say yes, the App keeps a random code on this computer and sends one ping a week.';
  assert.equal(en['count.lead'], LINE + ' Change it anytime in Settings.');
  assert.equal(en['settings.countHint'], LINE + ' Nothing from your vault is sent. Turning this off deletes the code and stops sending.');
  assert.equal(en['count.sent'], 'What\'s sent');
  assert.equal(en['settings.countDntSet'], 'DO_NOT_TRACK is set: nothing is sent until it is unset.');
  // What's New is written anew for each release: the rule goes to the cards that speak of the count, whatever their number
  const aboutCount = (d: Record<string, string>): string[] => Object.keys(d).filter((k) => /^whatsnew\.(sub|[hb]\d+)$/.test(k) && /install count|count this install|\bpings?\b/i.test(d[k]));
  assert.deepEqual(aboutCount({ 'whatsnew.h1': 'Stopped on the limit? The App moves on', 'whatsnew.h2': 'An install count you can turn on', 'whatsnew.b2': 'If you say yes, the App keeps a random code on this computer and sends one ping a week.' }), ['whatsnew.h2', 'whatsnew.b2'], '0.21.0\'s own card is found');
  for (const k of ['count.tab', 'count.title', 'count.lead', 'count.yes', 'count.no', 'count.isOff', 'nextSteps.countTitle', 'settings.count', 'settings.countHint', ...aboutCount(en)])
    assert.doesNotMatch(en[k], /\b(only|ever|never|anonymous|anonymously)\b/i, `${k}: says what happens, no reassurance`);
  for (const loc of fs.readdirSync(path.join(ROOT, 'src', 'i18n', 'locales')).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(read(path.join('src', 'i18n', 'locales', loc))) as Record<string, string>;
    for (const [k, v] of Object.entries(d)) if (/^(count\.|settings\.count|nextSteps\.count|whatsnew\.)/.test(k)) assert.doesNotMatch(v, /Glass/, `${loc} ${k}: Glass 0.7.0 does not count, so no count string says it does`);
  }
  for (const loc of fs.readdirSync(path.join(ROOT, 'src', 'i18n', 'locales')).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(read(path.join('src', 'i18n', 'locales', loc))) as Record<string, string>;
    for (const [k, v] of Object.entries(d)) if (/^(count\.|settings\.count|nextSteps\.count|whatsnew\.)/.test(k)) assert.doesNotMatch(v, /anonym|anónim|anônim|ανώνυμ/i, `${loc} ${k}: pseudonymous, not anonymous`);
  }
  assert.equal(en['count.title'], 'Count this install?');
  assert.equal(en['count.yes'], 'Count this install');
  assert.equal(en['count.no'], 'Don\'t count');
});

test('the question: on Next steps and after an update, two answers alike; only "Count this install" turns it on; "Don\'t count" is off; a hand close is the asked record', () => {
  const app = read('renderer/app.js');
  const main = read('src/main/main.ts');
  const svc = read('src/main/installCount.ts');
  const pre = read('src/preload/preload.ts');
  const settings = /function openSettingsTab\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.ok(settings.includes('window.glassShell.countSet(cnToggle.checked)'), 'the switch is in the Settings tab');
  assert.match(settings, /const cnStatus = await window\.glassShell\.countStatus\(\)\.catch\(\(\) => null\);\n\s+cnToggle\.checked = !!\(cnStatus && cnStatus\.on\);/, 'the switch shows the record: off unless chosen');
  assert.match(settings, /const cnRow = row\(wrap, t\('settings\.count'\), cnToggle, t\('settings\.countHint'\)\);/, 'Settings carries the question\'s line beside its switch');
  assert.match(settings, /countSentLink\(cnLabel\.appendChild\(el\('div', 'thint'\)\)\);/, 'and the What\'s sent link');
  assert.match(settings, /if \(cnStatus && cnStatus\.dnt\) cnLabel\.appendChild\(el\('div', 'thint', t\('settings\.countDntSet'\)\)\);/, 'while DO_NOT_TRACK is set, the switch says so');
  assert.match(settings, /cnToggle\.disabled = !!\(cnStatus && cnStatus\.dnt && !cnStatus\.on\);/, 'and cannot turn counting on');
  assert.match(settings, /cnToggle\.disabled = !!\(st && st\.dnt && !st\.on\);/, 'nor after turning it off');
  assert.ok(!app.includes('countDisclosure'), 'the fields are on the privacy page, one click away');
  assert.match(app, /const COUNT_PRIVACY_URL = 'https:\/\/the-aios\.com\/privacy';/);
  assert.match(app, /a\.addEventListener\('click', \(\) => void window\.glassShell\.openExternal\(COUNT_PRIVACY_URL\)\);/, 'What\'s sent opens the privacy page');
  const next = /function openNextStepsTab\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(next, /const count = section\('', t\('nextSteps\.countTitle'\), t\('count\.lead'\)\);\n\s+countNoticeBody\(count, 'ns-b'\);/, 'a new install is asked on Next steps, in the same words');
  const tab = /function openCountNoticeTab\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(tab, /el\('div', 'tbig', t\('count\.title'\)\)[\s\S]*el\('div', 'tsub', t\('count\.lead'\)\)/, 'the question, then its line');
  const body = /async function countNoticeBody\(parent, cls, after\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(body, /countSentLink\(link\);/, 'the What\'s sent link with the answers');
  assert.match(body, /const yes = el\('button', 'vbtn', t\('count\.yes'\)\);/);
  assert.match(body, /const no = el\('button', 'vbtn', t\('count\.no'\)\);/, 'the two answers are the same kind of button');
  assert.ok(!body.includes('primary'), 'neither answer is the default');
  assert.match(body, /yes\.addEventListener\('click', async \(\) => \{ paint\(await window\.glassShell\.countSet\(true\)/, '"Count this install" turns it on');
  assert.match(body, /no\.addEventListener\('click', async \(\) => \{ paint\(await window\.glassShell\.countSet\(false\)/, '"Don\'t count" writes the off record');
  assert.match(body, /if \(!on && !ask\) return;/, 'no answers offered when the App would not ask (DO_NOT_TRACK, or already answered)');
  assert.equal([...app.matchAll(/countSet\(/g)].length, 3, 'the Settings switch and the two answers; nothing else sets it');
  // closing by hand is the asked record; nothing else writes it
  const close = /async function requestClosePane\(id\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(close, /if \(p\.kind === 'view' && \(p\.path === '::count' \|\| \(p\.path === '::nextsteps' && p\.countSeen\)\)\) await window\.glassShell\.countClosed\(\)/, 'closing the question by hand: its own tab, or Next steps once the question was in view');
  assert.match(next, /countNoticeBody\(count, 'ns-b'\);\n\s+watchCountSeen\(count\);/, 'Next steps watches whether its question is in view');
  assert.equal([...app.matchAll(/\.countSeen = true/g)].length, 1, 'one place says the question was seen (viewCountSeen.e2e.test.ts runs it)');
  assert.equal([...app.matchAll(/countClosed\(/g)].length, 1, 'only the hand close writes the asked record');
  assert.ok(!/countClosed|countSet/.test(/function closePane\(id\) \{[\s\S]*?\n\}/.exec(app)![0]), 'a programmatic close writes nothing, so a question never seen is asked again');
  assert.ok(!/countSet|countClosed/.test(tab.replace(/await countNoticeBody[^\n]*/, '')), 'opening the question writes nothing');
  const maybe = /async function maybeShowCountNotice\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(maybe, /if \(PROFILE_WAS_EMPTY\) return;/, 'a first-ever launch is asked on Next steps, not here');
  assert.match(maybe, /if \(st && st\.ask\) openCountNoticeTab\(\);/, 'only when the App would ask');
  assert.match(app, /try \{ await maybeShowWhatsNew\(\); \} finally \{ await maybeShowCountNotice\(\); \}/, 'after What\'s New');
  assert.match(main, /ipcMain\.handle\('count:set', \(_e, on: unknown\) => installCount\.setEnabledSettled\(on === true\)\);/);
  assert.match(main, /ipcMain\.handle\('count:status', \(\) => installCount\.statusSettled\(\)\);/);
  assert.match(main, /ipcMain\.handle\('count:closed', \(\) => installCount\.closedSettled\(\)\);/);
  assert.ok(!/countAck|count:ack/.test(pre + main), 'no other answer path');
  assert.match(pre, /countClosed: \(\): Promise<\{ on: boolean; ask: boolean; dnt: boolean \}> => ipcRenderer\.invoke\('count:closed'\)/);
  // main: the secret is written only by the operator's choice, with the marker; off writes the off record; closing, the asked record
  assert.match(svc, /export function start\(\): void \{\n\s+if \(timer\) return;\n\s+void settle\(\);/, 'settled at start');
  assert.match(svc, /try \{ writeCountState\(OFF_RECORD, stateFile\(\)\); \}/);
  assert.match(svc, /if \(on\) \{\n\s+if \(limited\(\)\) return status\(\);[^\n]*\n\s+if \(!readState\(\)\) writeState\(\{ secret: newInstallSecret\(\), noticeAck: true \}\);/);
  assert.equal([...svc.matchAll(/newInstallSecret\(\)/g)].length, 1, 'one place makes a secret: the operator\'s choice');
  assert.equal([...svc.matchAll(/noticeAck: true/g)].length, 1, 'the marker is written with that secret, nowhere else');
  assert.match(svc, /const rec = afterClose\(readCountFile\(stateFile\(\)\), countEnv\(process\.env, shellDnt\), app\.getVersion\(\), Date\.now\(\)\);\n\s+if \(rec\)/, 'closing writes only what afterClose allows');
  assert.match(svc, /export function ensureDefault\(file: string = stateFile\(\)\): void \{ ensureCountDefault\(file\); \}/);
  // the state lives in userData, never the vault
  assert.match(svc, /path\.join\(app\.getPath\('userData'\), 'install-count\.json'\)/);
  // nothing else in the App sends to the endpoint
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'test') walk(rel); continue; }
      if (rel === path.join('renderer', 'i18n.js')) continue;   // generated from the locales, which only describe it
      if (/\.(ts|js)$/.test(e.name) && fs.readFileSync(path.join(ROOT, rel), 'utf8').includes('count.the-aios.com')) hits.push(rel);
    }
  };
  walk('src'); walk('renderer');
  assert.deepEqual(hits.sort(), [path.join('src', 'core', 'installCount.ts')]);
});

/**
 * LIVE, main's own code: src/main/installCount.ts loaded with Electron stubbed (userData is a temp dir), the login-shell probe
 * stubbed (it answers DO_NOT_TRACK as each case says, and no shell starts), and https/http stubbed so no request can leave
 * (every attempt is recorded and fails as a network error). A fresh load is a relaunch.
 */
function loadMainCount(userData: string, shellDnt: string, attempts: string[], version: string): typeof import('../main/installCount') {
  const Module = require('module') as { _load(r: string, p: unknown, m: boolean): unknown };
  const noop = () => { /* stub */ };
  const electron = {
    app: { isPackaged: false, getPath: (k: string) => (k === 'userData' ? userData : os.tmpdir()), getVersion: () => version, on: noop, whenReady: () => Promise.resolve() },
    ipcMain: { on: noop, handle: noop, removeHandler: noop },
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => undefined },
    Notification: Object.assign(class { on() { return this; } show() { /* */ } }, { isSupported: () => false }),
    nativeImage: { createFromDataURL: () => ({}) },
    shell: { openExternal: () => Promise.resolve() },
  };
  const cp = { ...require('child_process'), execFile: (_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string) => void) => {
    setImmediate(() => cb(null, `\n@@DNT=${shellDnt}@@\n`));
    return { stdin: { end: noop } };
  } };
  const net = (scheme: string) => ({ request: (o: { hostname?: string; path?: string }) => {
    attempts.push(`${scheme}://${o.hostname}${o.path}`);
    const h: Record<string, (e?: unknown) => void> = {};
    const req = { on: (ev: string, f: (e?: unknown) => void) => { h[ev] = f; return req; }, end: () => setImmediate(() => h.error?.(new Error('blocked in the test'))), destroy: noop };
    return req;
  } });
  const origLoad = Module._load;
  Module._load = function (this: unknown, r: string, p: unknown, m: boolean) {
    if (r === 'electron') return electron;
    if (r === 'child_process') return cp;
    if (r === 'https') return net('https');
    if (r === 'http') return net('http');
    return origLoad.call(this, r, p, m);
  } as typeof Module._load;
  try {
    for (const f of ['../main/installCount', '../core/installCount']) delete require.cache[require.resolve(f)];
    return require('../main/installCount') as typeof import('../main/installCount');
  } finally { Module._load = origLoad; }
}

test('LIVE: nothing is stored before a choice; "Don\'t count" is off and not asked again; closing is asked once more after 7 days; the choice persists', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-count-main-'));
  const before = process.env.DO_NOT_TRACK;
  const beforeFw = process.env.GLASS_FRAMEWORK_PATH;
  const realNow = Date.now, t0 = Date.parse('2027-01-04T18:30:00Z');
  delete process.env.DO_NOT_TRACK;
  /* a framework with a release, so a check that may send does (a path stored in Settings wins over this; either has one) */
  const fw = path.join(dir, 'fw');
  fs.mkdirSync(path.join(fw, 'plugins', 'aios', '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(fw, 'plugins', 'aios', '.claude-plugin', 'plugin.json'), '{"version":"0.8.27"}');
  process.env.GLASS_FRAMEWORK_PATH = fw;
  const attempts: string[] = [];
  const files = () => fs.readdirSync(dir).filter((f) => f !== 'fw');
  try {
    const file = path.join(dir, 'install-count.json');
    // a new install, or one updating into 0.21.0: the App settles, asks, and checks, and writes nothing
    let m = loadMainCount(dir, '', attempts, '0.21.0');
    assert.deepEqual(await m.statusSettled(), { on: false, ask: true, dnt: false }, 'off, and the question may be asked');
    await m.checkNow(Date.now, async () => { attempts.push('send'); return 204; });
    assert.deepEqual(files(), [], 'no secret, no record, nothing in userData before a choice');
    assert.deepEqual(attempts, [], 'nothing sent');
    // a question never answered nor closed (the App quit, a hidden window): a relaunch finds nothing and asks again
    m = loadMainCount(dir, '', attempts, '0.21.0');
    assert.deepEqual(await m.statusSettled(), { on: false, ask: true, dnt: false });
    assert.deepEqual(files(), []);
    // a shell's DO_NOT_TRACK=1: not asked, closing stores nothing, and the switch says so
    m = loadMainCount(dir, '1', attempts, '0.21.0');
    assert.deepEqual(await m.statusSettled(), { on: false, ask: false, dnt: true });
    assert.deepEqual(await m.closedSettled(), { on: false, ask: false, dnt: true });
    assert.deepEqual(files(), [], 'nothing stored under DO_NOT_TRACK');
    // closed by hand: the asked record; not asked again for 7 days, an update included; asked once more; then never
    const launch = async (version: string, day: number) => { Date.now = () => t0 + day * DAY; m = loadMainCount(dir, '', attempts, version); return (await m.statusSettled()).ask; };
    const kept = () => fs.readFileSync(file, 'utf8');
    assert.equal(await launch('0.22.0', 0), true);
    assert.deepEqual(await m.closedSettled(), { on: false, ask: false, dnt: false });
    assert.equal(kept(), '{"asked":"0.22.0","day":"2027-01-04"}');
    assert.deepEqual([await launch('0.22.0', 1), await launch('0.22.1', 1), await launch('0.23.0', 6.9)], [false, false, false], 'not within 7 days, an update included');
    assert.equal(await launch('0.22.0', 8), true, 'once more, without an update');
    assert.deepEqual(await m.closedSettled(), { on: false, ask: false, dnt: false });
    assert.equal(kept(), '{"asked":"0.22.0","day":"2027-01-12","last":true}');
    assert.deepEqual([await launch('0.22.0', 20), await launch('0.24.0', 400)], [false, false], 'then only Settings');
    // updating from 0.21.0, where it was closed once: this version's first run starts the week; closed twice there: never
    fs.writeFileSync(file, '{"asked":"0.21.0"}');
    assert.equal(await launch('0.22.0', 0), false, 'the update alone does not ask');
    assert.equal(kept(), '{"asked":"0.21.0","day":"2027-01-04"}');
    assert.deepEqual([await launch('0.22.0', 5), await launch('0.22.0', 8)], [false, true]);
    assert.deepEqual(m.setEnabled(false), { on: false, ask: false, dnt: false }, '"Don\'t count" the second time is final');
    assert.equal(await launch('0.24.0', 400), false);
    fs.writeFileSync(file, '{"asked":"0.21.1","last":true}');
    assert.deepEqual([await launch('0.22.0', 0), await launch('0.22.0', 400)], [false, false]);
    assert.equal(kept(), '{"asked":"0.21.1","last":true}', 'left as it is');
    Date.now = realNow;
    // "Count this install": the secret, with the marker, written only now
    assert.deepEqual(await m.setEnabledSettled(true), { on: true, ask: false, dnt: false });
    await new Promise((r) => setTimeout(r, 100));   // the check the choice starts (its request blocked here) is over before the relaunch
    const chosen = readCountState(file)!;
    assert.ok(chosen.noticeAck === true && /^[0-9a-f]{64}$/.test(chosen.secret), 'the secret and the marker');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    // the choice persists: a relaunch keeps the same secret, does not ask, and a DO_NOT_TRACK set later changes nothing
    m = loadMainCount(dir, '', attempts, '0.22.0');
    assert.deepEqual(await m.statusSettled(), { on: true, ask: false, dnt: false });
    assert.equal(readCountState(file)!.secret, chosen.secret, 'the same secret after a relaunch');
    // DO_NOT_TRACK=1 set after the yes: no ping while it holds, the yes kept
    m = loadMainCount(dir, '1', attempts, '0.22.0');
    let sent = 0;
    await m.checkNow(Date.now, async () => { sent++; return 204; });
    assert.equal(sent, 0, 'no ping under DO_NOT_TRACK');
    assert.deepEqual(m.status(), { on: true, ask: false, dnt: true }, 'the yes is kept');
    assert.equal(readCountState(file)!.secret, chosen.secret);
    // an on record with DO_NOT_TRACK=1: no ping and the record kept; DO_NOT_TRACK lifted: the ping goes
    const yes = { secret: SECRET, noticeAck: true };
    writeCountState(yes, file);
    m = loadMainCount(dir, '1', attempts, '0.22.0');
    const bodies: string[] = [];
    await m.checkNow(Date.now, async (b) => { bodies.push(b); return 204; });
    assert.equal(bodies.length, 0, 'nothing sent while DO_NOT_TRACK is set');
    assert.deepEqual(readCountState(file), yes, 'the yes kept, untouched');
    m = loadMainCount(dir, '', attempts, '0.22.0');
    await m.checkNow(Date.now, async (b) => { bodies.push(b); return 204; });
    assert.equal(bodies.length, 1, 'DO_NOT_TRACK lifted: the ping goes');
    assert.equal((JSON.parse(bodies[0]) as { surface: string }).surface, 'app');
    assert.equal(readCountState(file)!.settled, isoWeekUTC(new Date()), 'and the week is settled');
    // "Don't count" while counting (or the switch off), here under DO_NOT_TRACK: the off record, kept by a relaunch, never asked again
    m = loadMainCount(dir, '1', attempts, '0.22.0');
    assert.deepEqual(await m.statusSettled(), { on: true, ask: false, dnt: true });
    assert.deepEqual(m.setEnabled(false), { on: false, ask: false, dnt: true }, 'turning it off works under DO_NOT_TRACK');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"off":true}');
    m = loadMainCount(dir, '1', attempts, '0.23.0');
    assert.deepEqual(await m.statusSettled(), { on: false, ask: false, dnt: true }, 'off: the switch says the signal is set');
    assert.deepEqual(m.setEnabled(true), { on: false, ask: false, dnt: true }, 'no new secret while DO_NOT_TRACK is set');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"off":true}');
    m = loadMainCount(dir, '', attempts, '0.23.0');
    assert.deepEqual(await m.statusSettled(), { on: false, ask: false, dnt: false });
    assert.deepEqual(await m.closedSettled(), { on: false, ask: false, dnt: false });
    assert.equal(fs.readFileSync(file, 'utf8'), '{"off":true}', 'a close after "Don\'t count" changes nothing');
    // "Don't count" on a new install: the off record, at once
    fs.rmSync(file);
    m = loadMainCount(dir, '', attempts, '0.21.0');
    assert.deepEqual(await m.setEnabledSettled(false), { on: false, ask: false, dnt: false });
    assert.equal(fs.readFileSync(file, 'utf8'), '{"off":true}');
    // a record a default-on build left (a secret, no marker) is withdrawn at launch: not the operator's choice
    writeCountState({ secret: SECRET }, file);
    m = loadMainCount(dir, '', attempts, '0.21.0');
    assert.deepEqual(await m.statusSettled(), { on: false, ask: true, dnt: false });
    assert.deepEqual(files(), []);
    const tried: string[] = attempts.slice();
    assert.ok(tried.every((a) => a.startsWith('https://count.the-aios.com/')), `only the endpoint was ever tried: ${tried.join(', ')}`);
  } finally {
    Date.now = realNow;
    if (before === undefined) delete process.env.DO_NOT_TRACK; else process.env.DO_NOT_TRACK = before;
    if (beforeFw === undefined) delete process.env.GLASS_FRAMEWORK_PATH; else process.env.GLASS_FRAMEWORK_PATH = beforeFw;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
