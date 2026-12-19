/**
 * #366: the install count, against its contract. The fixture is The-AIOS/forum COUNT-PRIVACY.md at forum main e8b16ea,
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
  DNT_PROBE, OFF_RECORD, afterPing, countEnv, needsDntProbe, countVersion, doNotTrack, ensureCountDefault, shellDoNotTrack, readCountFile, readCountState, writeCountState, isoWeekUTC, newInstallSecret, nextStep, pingFields, pingOutcome, retryDelayMs, sendPing, weekEndsAt, weekId,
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

test('the fixture is the contract, byte for byte, as pinned', () => {
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(CONTRACT)).digest('hex'), COUNT_CONTRACT_SHA256);
});

test('the contract states the rules the App follows: on by default, the notice-ack gate, DO_NOT_TRACK, off stays off', () => {
  const c = contract();
  for (const line of [
    'Counting is on by default, in the App and, separately, in Glass, unless the operator has already declined telemetry:',
    '`DO_NOT_TRACK=1` in the environment makes the default off, in the App and in Glass.',
    '**No ping is sent until the notice has been shown on that machine.** *Shown* means an operator interaction with the notice: dismissing it, choosing to keep counting on, or turning it off.',
    'The surface records that interaction as a notice-ack marker, and no ping is sent before that marker exists.',
    'The surface keeps only a plain "off" marker, with no secret and no id in it.',
    'the default never turns it back on, and only the operator does.',
  ]) assert.ok(c.includes(line), line);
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
  assert.deepEqual(nextStep({ secret: SECRET }, wed), { act: 'none' }, 'on by default, but the operator has not answered the notice');
  assert.deepEqual(nextStep({ secret: SECRET, noticeAck: false }, wed), { act: 'none' });
  assert.deepEqual(nextStep(S, wed), { act: 'send', week: '2026-W51' });
  assert.deepEqual(nextStep({ ...S, settled: '2026-W51' }, wed), { act: 'none' });
  assert.deepEqual(nextStep({ ...S, retryWeek: '2026-W51', retryAt: wed + 1000 }, wed), { act: 'wait', until: wed + 1000, week: '2026-W51' });
  assert.deepEqual(nextStep({ ...S, retryWeek: '2026-W51', retryAt: wed - 1 }, wed), { act: 'send', week: '2026-W51' });
  const nextMon = Date.parse('2026-12-21T09:00:00Z');
  assert.deepEqual(nextStep({ ...S, settled: '2026-W51' }, nextMon), { act: 'send', week: '2026-W52' });
  assert.deepEqual(nextStep({ ...S, retryWeek: '2026-W51', retryAt: nextMon + 5000 }, nextMon), { act: 'send', week: '2026-W52' });
  assert.deepEqual(afterPing(S, '2026-W51', 204, wed), { secret: SECRET, settled: '2026-W51', noticeAck: true }, 'a ping keeps the marker');
});

test('on by default: no record makes a new secret without the marker; an off record stays off and holds no secret; unreadable reads as off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-count-'));
  try {
    const file = path.join(dir, 'install-count.json');
    assert.deepEqual(readCountFile(file), { kind: 'unset' });
    const f = ensureCountDefault(file, {}, (n) => Buffer.alloc(n, 9));
    assert.deepEqual(f, { kind: 'on', state: { secret: '09'.repeat(32) } });
    assert.equal(readCountState(file)!.noticeAck, undefined, 'nothing is sent before the operator answers the notice');
    assert.deepEqual(ensureCountDefault(file, {}, () => Buffer.alloc(32, 1)), f, 'an existing secret is kept');
    writeCountState(OFF_RECORD, file);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"off":true}', 'the off record holds no secret');
    assert.deepEqual(ensureCountDefault(file, {}), { kind: 'off' }, 'the default never turns an off install back on');
    assert.equal(readCountState(file), null);
    fs.writeFileSync(file, '{not json');
    assert.deepEqual(ensureCountDefault(file, {}), { kind: 'off' }, 'present but unreadable is not unset');
    assert.equal(fs.readFileSync(file, 'utf8'), '{not json', 'and is not overwritten by the default');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('DO_NOT_TRACK=1 makes the default off: no secret is made and nothing is written', () => {
  assert.equal(doNotTrack({ DO_NOT_TRACK: '1' }), true);
  assert.equal(doNotTrack({ DO_NOT_TRACK: ' 1 ' }), true);
  for (const v of [undefined, '', '0', 'true', 'yes']) assert.equal(doNotTrack(v === undefined ? {} : { DO_NOT_TRACK: v }), false, String(v));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-count-'));
  try {
    const file = path.join(dir, 'install-count.json');
    let asked = 0;
    assert.deepEqual(ensureCountDefault(file, { DO_NOT_TRACK: '1' }, (n) => { asked++; return Buffer.alloc(n, 3); }), { kind: 'unset' });
    assert.equal(asked, 0, 'no secret made');
    assert.ok(!fs.existsSync(file), 'nothing written');
    assert.equal(readCountState(file), null, 'and it reads as off');
    assert.equal(ensureCountDefault(file, {}).kind, 'on', 'with DO_NOT_TRACK unset, the default applies again');
    assert.equal(readCountState(file)!.noticeAck, undefined, 'on by default, not yet answered');
    assert.deepEqual(ensureCountDefault(file, { DO_NOT_TRACK: '1' }), { kind: 'unset' }, 'DO_NOT_TRACK set later withdraws an unanswered default');
    assert.ok(!fs.existsSync(file), 'secret and all');
    writeCountState({ secret: SECRET, noticeAck: true }, file);
    assert.deepEqual(ensureCountDefault(file, { DO_NOT_TRACK: '1' }), { kind: 'on', state: { secret: SECRET, noticeAck: true } }, 'an operator who answered is not overruled');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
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
  assert.match(svc, /if \(!needsDntProbe\(readCountFile\(stateFile\(\)\), process\.env\)\) return Promise\.resolve\(false\);/, 'no shells started when the answer cannot change anything');
  const SA = { secret: SECRET };
  assert.equal(needsDntProbe({ kind: 'unset' }, {}), true);
  assert.equal(needsDntProbe({ kind: 'on', state: SA }, {}), true, 'default-on, unanswered: DO_NOT_TRACK could still withdraw it');
  assert.equal(needsDntProbe({ kind: 'on', state: { ...SA, noticeAck: true } }, {}), false, 'answered');
  assert.equal(needsDntProbe({ kind: 'off' }, {}), false, 'off');
  assert.equal(needsDntProbe({ kind: 'unset' }, { DO_NOT_TRACK: '1' }), false, 'already known from the environment');
  assert.match(svc, /ensureDefault\(countEnv\(process\.env, dnt\)\)/, 'the default reads the shell\'s answer');
  assert.match(svc, /export async function checkNow[^{]*\{\n\s+if \(inFlight\) return;\n\s+await settle\(\);/, 'no ping before the default is settled');
  const main = read('src/main/main.ts');
  for (const h of ["'count:status', () => installCount.statusSettled()", "'count:set', (_e, on: unknown) => installCount.setEnabledSettled(on === true)", "'count:ack', () => installCount.noticeAckSettled()"]) assert.ok(main.includes(h), h);
});

test('LIVE: the probe snippet reads the variable from the environment a shell gives it', { skip: process.platform === 'win32' }, () => {
  const run = (env: NodeJS.ProcessEnv) => execFileSync('/bin/sh', ['-c', DNT_PROBE], { env, encoding: 'utf8' });
  assert.equal(shellDoNotTrack([run({ PATH: process.env.PATH, DO_NOT_TRACK: '1' })]), true);
  assert.equal(shellDoNotTrack([run({ PATH: process.env.PATH })]), false);
  assert.equal(shellDoNotTrack([run({ PATH: process.env.PATH, DO_NOT_TRACK: '0' })]), false);
});

test('the disclosure, in every locale, names every field the contract sends, the endpoint, the User-Agent and the twice-in-a-week cost', () => {
  const fields = contractFields();
  for (const loc of fs.readdirSync(path.join(ROOT, 'src', 'i18n', 'locales')).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(read(path.join('src', 'i18n', 'locales', loc))) as Record<string, string>;
    const text = ['count', 'countHint', 'countFieldWeek', 'countFieldVersion', 'countFieldFramework', 'countFieldWeekName', 'countNot', 'countSecret', 'countDnt']
      .map((k) => { assert.ok(d['settings.' + k], `${loc} settings.${k}`); return d['settings.' + k]; }).join('\n');
    for (const f of fields) assert.match(text, new RegExp('(^|[^a-z_])' + f + '([^a-z_]|$)'), `${loc} names ${f}`);
    assert.ok(text.includes('count.the-aios.com'), `${loc} names the endpoint`);
    assert.ok(text.includes(COUNT_USER_AGENT), `${loc} names the User-Agent`);
  }
  const en = JSON.parse(read('src/i18n/locales/en.json')) as Record<string, string>;
  assert.match(en['settings.countSecret'], /twice that week/);
  assert.match(en['settings.countHint'], /^On by default\./);
  assert.match(en['settings.countSecret'], /keeps counting off/);
  assert.equal(en['settings.countDnt'], 'DO_NOT_TRACK=1 turns counting off by default. The App reads it from its own environment and from your bash or zsh login shell; another shell (fish, for one) is not read.');
  for (const loc of fs.readdirSync(path.join(ROOT, 'src', 'i18n', 'locales')).filter((f) => f.endsWith('.json'))) {
    const v = (JSON.parse(read(path.join('src', 'i18n', 'locales', loc))) as Record<string, string>)['settings.countDnt'];
    assert.ok(v.includes('DO_NOT_TRACK=1') && /bash/.test(v) && /zsh/.test(v) && /fish/.test(v) && !/launchctl/.test(v), `${loc}: names where it is read, and what is not`);
  }
  assert.ok(contract().includes('The App\'s and Glass\'s disclosure says so.'), 'the contract asks the disclosure for the cost');
});

test('the switch is in Settings; the notice is on Next steps and once after an update; off is one click and stays off', () => {
  const app = read('renderer/app.js');
  const main = read('src/main/main.ts');
  const svc = read('src/main/installCount.ts');
  const pre = read('src/preload/preload.ts');
  const settings = /function openSettingsTab\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.ok(settings.includes('window.glassShell.countSet(cnToggle.checked)'), 'the switch is in the Settings tab');
  assert.ok(settings.includes('countDisclosure(cnLabel'), 'Settings shows the disclosure');
  assert.ok(settings.includes("cnLabel.appendChild(el('div', 'thint', t('settings.countDnt')))"), 'Settings says where DO_NOT_TRACK is read');
  const next = /function openNextStepsTab\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(next, /const count = section\('', t\('nextSteps\.countTitle'\), t\('nextSteps\.countBody'\)\);\n\s+countNoticeBody\(count, 'ns-b'\);/);
  const body = /async function countNoticeBody\(parent, cls, after\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(body, /countDisclosure\(parent, cls\);/, 'the notice says what is sent');
  assert.match(body, /keep\.addEventListener\('click', async \(\) => \{ paint\(await window\.glassShell\.countAck\(\)/, 'Keep counting on sets the marker');
  assert.match(body, /off\.addEventListener\('click', async \(\) => \{ paint\(await window\.glassShell\.countSet\(false\)/, 'one click turns it off');
  assert.ok(!body.includes('countSet(true)'), 'the notice never turns counting on');
  // the marker comes only from a click or a hand close, never from showing the notice
  assert.equal([...app.matchAll(/countAck\(/g)].length, 2, 'Keep counting on, and the hand close');
  const close = /async function requestClosePane\(id\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(close, /if \(p\.kind === 'view' && p\.path === '::count' && !closingGroup\) await window\.glassShell\.countAck\(\)/, 'closing the notice by hand dismisses it');
  assert.ok(!/function closePane\(id\) \{[\s\S]*?\n\}/.exec(app)![0].includes('countAck'), 'a programmatic close sets nothing');
  assert.match(app, /closingGroup = true;\n\s+try \{ for \(const id of tgMembers\(gid\)\) await requestClosePane\(id\); \} finally \{ closingGroup = false; \}/, 'closing a whole group is not an answer');
  // every other loop that closes several tabs at once goes through closePane, which never answers the notice
  assert.deepEqual([...app.matchAll(/for \(const [^\n]*\) await requestClosePane\(/g)].map((m) => m[0]), ['for (const id of tgMembers(gid)) await requestClosePane('], 'the group close is the only bulk hand close');
  assert.ok(!/function openCountNoticeTab\(\) \{[\s\S]*?\n\}/.exec(app)![0].includes('countAck'), 'opening the notice sets nothing');
  const maybe = /async function maybeShowCountNotice\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(maybe, /if \(PROFILE_WAS_EMPTY\) return;/, 'a first-ever launch is told on Next steps, not here');
  assert.match(maybe, /if \(st && st\.on && !st\.acked\) openCountNoticeTab\(\);/, 'until the operator answers it');
  assert.match(app, /try \{ await maybeShowWhatsNew\(\); \} finally \{ await maybeShowCountNotice\(\); \}/, 'after What\'s New');
  assert.equal([...app.matchAll(/countSet\(/g)].length, 2, 'the Settings switch and the one-click off; nothing else sets it');
  assert.match(main, /ipcMain\.handle\('count:set', \(_e, on: unknown\) => installCount\.setEnabledSettled\(on === true\)\);/);
  assert.match(main, /ipcMain\.handle\('count:status', \(\) => installCount\.statusSettled\(\)\);/);
  assert.match(main, /ipcMain\.handle\('count:ack', \(\) => installCount\.noticeAckSettled\(\)\);/);
  assert.match(pre, /countSet: \(on: boolean\): Promise<\{ on: boolean; acked: boolean \}> => ipcRenderer\.invoke\('count:set', on === true\)/);
  // main: the default runs at start; off writes the off record; the marker is set only by the switch or an answer to the notice
  assert.match(svc, /export function start\(\): void \{\n\s+if \(timer\) return;\n\s+void settle\(\);/, 'the default is settled at start');
  assert.match(svc, /try \{ writeCountState\(OFF_RECORD, stateFile\(\)\); \}/);
  assert.match(svc, /if \(on\) \{\n\s+if \(!readState\(\)\) writeState\(\{ secret: newInstallSecret\(\), noticeAck: true \}\);/);
  assert.match(svc, /if \(st && st\.noticeAck !== true\) \{ writeState\(\{ \.\.\.st, noticeAck: true \}\); void checkNow\(\); \}/);
  assert.equal([...svc.matchAll(/noticeAck: true/g)].length, 2, 'the marker is written by the switch and by an answer to the notice, nowhere else');
  assert.match(svc, /export function ensureDefault\(env: NodeJS\.ProcessEnv = process\.env, file: string = stateFile\(\)\): void \{ ensureCountDefault\(file, env\); \}/, 'the default reads DO_NOT_TRACK');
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
