/**
 * #361: the App writes bus payloads beside the inbox it serves. The installed App: ~/.aios/bus-payloads, as always. A dev run
 * (its own inbox under its own user data): its own folder, never the operator's real ~/.aios/bus-payloads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { payloadDirFor, writeUniquePayload } from '../core/sendSpills';

test('#361: payloads go beside the inbox, never inside it', () => {
  const home = path.join(path.sep, 'Users', 'op');
  assert.equal(payloadDirFor(path.join(home, '.aios', 'spawn-inbox')), path.join(home, '.aios', 'bus-payloads'), 'the installed App: unchanged');
  const dev = path.join(home, 'Library', 'Application Support', 'AIOS', 'spawn-inbox');
  assert.equal(payloadDirFor(dev), path.join(home, 'Library', 'Application Support', 'AIOS', 'bus-payloads'), 'a dev run: beside its own inbox');
  assert.equal(payloadDirFor(path.join(home, '.aios', 'spawn-inbox') + path.sep), path.join(home, '.aios', 'bus-payloads'), 'a trailing separator changes nothing');
  for (const inbox of [path.join(home, '.aios', 'spawn-inbox'), dev]) {
    const out = payloadDirFor(inbox);
    assert.ok(!out.startsWith(inbox + path.sep), 'never inside the watched inbox');
  }
});

test('#361: a dev run with a scratch inbox leaves ~/.aios/bus-payloads untouched', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-361-home-'));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-361-userdata-'));
  const real = path.join(home, '.aios', 'bus-payloads');
  fs.mkdirSync(real, { recursive: true });
  fs.writeFileSync(path.join(real, 'operator.md'), 'a real payload');
  const dir = payloadDirFor(path.join(userData, 'spawn-inbox'));
  fs.mkdirSync(dir, { recursive: true });
  const written = writeUniquePayload(dir, 'worker', 'x'.repeat(4000));
  assert.ok(written && written.startsWith(dir + path.sep), 'written beside the dev inbox');
  assert.deepEqual(fs.readdirSync(real), ['operator.md'], 'the real payload folder is untouched');
});

test('#361 wiring: the App derives its payload folder from the inbox it serves, and names no other', () => {
  const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.match(bus, /function payloadDir\(\): string \{\n  return payloadDirFor\(inboxDir\(\)\);\n\}/);
  assert.doesNotMatch(bus, /'bus-payloads'/, 'no fixed path to the folder is left');
});
