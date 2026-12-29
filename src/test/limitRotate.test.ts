/**
 * #357: rotate on the limit message. The rule and its tests are in @the-aios/surface-core/limitRotate; main follows the in-App sessions' transcripts,
 * switches with the framework's own command, and resumes through the bus.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.join(__dirname, '..', '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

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

/* The same number is in AIOS Glass (src/test/limitRotate.test.ts): whoever changes one of these texts changes it in both, and then this. */
test('one session and none have words of their own, the same as in AIOS Glass (#465)', () => {
  const all: string[] = [];
  for (const loc of ['en', 'es', 'pt-br', 'fr', 'el']) {
    const d = JSON.parse(read(path.join('src', 'i18n', 'locales', `${loc}.json`))) as Record<string, string>;
    for (const say of ['limit.switchedResumed', 'limit.changedResumed']) {
      for (const form of ['', '1', '0']) all.push(d[say + form]);
      assert.match(d[say + '1'], /\b1\b/, loc); assert.doesNotMatch(d[say + '1'] + d[say + '0'], /\{n\}/, loc);
      assert.match(d[say + '0'], /continue/, `${loc}: none, and what to do`);
    }
  }
  assert.equal(createHash('sha256').update(all.join('\n')).digest('hex').slice(0, 16), '7d982887f632998c');
});
