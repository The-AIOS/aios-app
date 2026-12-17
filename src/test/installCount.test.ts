/**
 * #366: the install count, against its contract. The fixture is The-AIOS/forum COUNT-PRIVACY.md at forum main 93b5d29,
 * byte for byte, pinned by sha256: a new contract fails here until the code, the disclosure and the pin follow.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  COUNT_CONTRACT_SHA256, COUNT_URL, COUNT_USER_AGENT, RETRY_MAX_MS, RETRY_MIN_MS,
  afterPing, countVersion, readCountState, writeCountState, isoWeekUTC, newInstallSecret, nextStep, pingFields, pingOutcome, retryDelayMs, sendPing, weekEndsAt, weekId,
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

test('when to send: off sends nothing; once a week; a waiting retry waits; an old week is never sent', () => {
  const wed = Date.parse('2026-12-16T12:00:00Z');
  assert.deepEqual(nextStep(null, wed), { act: 'none' });
  assert.deepEqual(nextStep({ secret: 'bad' }, wed), { act: 'none' });
  assert.deepEqual(nextStep({ secret: SECRET }, wed), { act: 'send', week: '2026-W51' });
  assert.deepEqual(nextStep({ secret: SECRET, settled: '2026-W51' }, wed), { act: 'none' });
  assert.deepEqual(nextStep({ secret: SECRET, retryWeek: '2026-W51', retryAt: wed + 1000 }, wed), { act: 'wait', until: wed + 1000, week: '2026-W51' });
  assert.deepEqual(nextStep({ secret: SECRET, retryWeek: '2026-W51', retryAt: wed - 1 }, wed), { act: 'send', week: '2026-W51' });
  const nextMon = Date.parse('2026-12-21T09:00:00Z');
  assert.deepEqual(nextStep({ secret: SECRET, settled: '2026-W51' }, nextMon), { act: 'send', week: '2026-W52' });
  assert.deepEqual(nextStep({ secret: SECRET, retryWeek: '2026-W51', retryAt: nextMon + 5000 }, nextMon), { act: 'send', week: '2026-W52' });
});

test('the disclosure, in every locale, names every field the contract sends, the endpoint, the User-Agent and the twice-in-a-week cost', () => {
  const fields = contractFields();
  for (const loc of fs.readdirSync(path.join(ROOT, 'src', 'i18n', 'locales')).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(read(path.join('src', 'i18n', 'locales', loc))) as Record<string, string>;
    const text = ['count', 'countHint', 'countFieldWeek', 'countFieldVersion', 'countFieldFramework', 'countFieldWeekName', 'countNot', 'countSecret']
      .map((k) => { assert.ok(d['settings.' + k], `${loc} settings.${k}`); return d['settings.' + k]; }).join('\n');
    for (const f of fields) assert.match(text, new RegExp('(^|[^a-z_])' + f + '([^a-z_]|$)'), `${loc} names ${f}`);
    assert.ok(text.includes('count.the-aios.com'), `${loc} names the endpoint`);
    assert.ok(text.includes(COUNT_USER_AGENT), `${loc} names the User-Agent`);
  }
  const en = JSON.parse(read('src/i18n/locales/en.json')) as Record<string, string>;
  assert.match(en['settings.countSecret'], /twice that week/);
  assert.match(en['settings.countHint'], /^Off by default\./);
  assert.ok(contract().includes('The App\'s and Glass\'s disclosure says so.'), 'the contract asks the disclosure for the cost');
});

test('the switch lives in Settings only; main holds the secret; off deletes it; nothing turns it on by itself', () => {
  const app = read('renderer/app.js');
  const main = read('src/main/main.ts');
  const svc = read('src/main/installCount.ts');
  const pre = read('src/preload/preload.ts');
  assert.equal([...app.matchAll(/glassShell\.countSet\(/g)].length, 1, 'one switch');
  const settings = /function openSettingsTab\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.ok(settings.includes('window.glassShell.countSet(cnToggle.checked)'), 'the switch is in the Settings tab');
  assert.ok(!/function openNextStepsTab\(\) \{[\s\S]*?\n\}/.exec(app)![0].includes('count'), 'Next steps says nothing about counting');
  assert.match(main, /ipcMain\.handle\('count:set', \(_e, on: unknown\) => installCount\.setEnabled\(on === true\)\);/);
  assert.match(main, /ipcMain\.handle\('count:status', \(\) => installCount\.status\(\)\);/);
  assert.match(pre, /countSet: \(on: boolean\): Promise<\{ on: boolean \}> => ipcRenderer\.invoke\('count:set', on === true\)/);
  // the secret is made in one place, the switch's on branch, and the state is written only by the switch and the check
  assert.equal([...svc.matchAll(/newInstallSecret\(/g)].length, 1);
  assert.match(svc, /if \(on\) \{\n\s+if \(!readState\(\)\) writeState\(\{ secret: newInstallSecret\(\) \}\);/);
  assert.match(svc, /fs\.rmSync\(stateFile\(\), \{ force: true \}\)/);
  assert.equal([...svc.matchAll(/writeState\(/g)].length - 1, 2, 'two writers: on, and the check after a ping');   // minus the definition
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
