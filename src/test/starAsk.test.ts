/* #200: What's New asks once for a star, through the framework's shared check (aios-star-check --surface app). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { parseStarAnswer, starAskFor, parseStarResult, starArgs } from '../core/starAsk';

const APP = 'The-AIOS/aios-app', FW = 'The-AIOS/aios', GLASS = 'The-AIOS/aios-glass';
const json = (o: unknown) => JSON.stringify(o) + '\n';

test('starred, declined and unknown show nothing; unstarred asks with the App repo first; link offers the links', () => {
  for (const verdict of ['starred', 'declined', 'unknown']) {
    assert.deepEqual(starAskFor(parseStarAnswer(json({ verdict, repos: [], reason: 'x' }))), { kind: 'none' }, verdict);
    assert.deepEqual(starAskFor(parseStarAnswer(json({ verdict, repos: [APP, FW], reason: 'x' }))), { kind: 'none' }, `${verdict}, even naming repos`);
  }
  assert.deepEqual(starAskFor(parseStarAnswer(json({ verdict: 'unstarred', repos: [APP, FW, GLASS], reason: 'not starred, never asked' }))),
    { kind: 'ask', repos: [APP, FW, GLASS] }, 'named in the order the check gives, the App repo first');
  assert.deepEqual(starAskFor(parseStarAnswer(json({ verdict: 'link', repos: [APP, FW], urls: [`https://github.com/${APP}`, `https://github.com/${FW}`], reason: 'gh not installed' }))),
    { kind: 'link', repos: [APP, FW], urls: [`https://github.com/${APP}`, `https://github.com/${FW}`] });
});

test('no answer is no ask: an older framework without --surface, no output, or output that is not the check\'s', () => {
  for (const out of [
    '',   // the old script prints "unknown argument '--surface'" on stderr only, and exits 0
    null, undefined,
    "verdict='unstarred'\nrepos='The-AIOS/aios'\n",   // key=value, not --json
    '{"verdict":"unstarred"',                           // cut off
    json({ verdict: 'maybe', repos: [APP] }),
    json({ verdict: 'unstarred', repos: 'The-AIOS/aios-app' }),
  ]) assert.deepEqual(starAskFor(parseStarAnswer(out as string)), { kind: 'none' }, String(out));
  assert.deepEqual(starAskFor(parseStarAnswer(json({ verdict: 'unstarred', repos: [], reason: '' }))), { kind: 'none' }, 'nothing named, nothing asked');
});

test('only The-AIOS repos and their own pages are ever acted on', () => {
  assert.equal(parseStarAnswer(json({ verdict: 'unstarred', repos: [APP, 'someone/else'] })), null);
  assert.equal(parseStarAnswer(json({ verdict: 'unstarred', repos: ['The-AIOS/aios-app;rm -rf ~'] })), null);
  assert.equal(parseStarAnswer(json({ verdict: 'link', repos: [APP], urls: ['https://evil.example/aios-app'] })), null);
  assert.equal(parseStarAnswer(json({ verdict: 'link', repos: [APP, FW], urls: [`https://github.com/${FW}`, `https://github.com/${APP}`] })), null, 'each link is its own repo, in order');
  assert.equal(parseStarAnswer(json({ verdict: 'link', repos: [APP] })), null, 'a link verdict without its links');
  assert.deepEqual(parseStarAnswer('noise before\n' + json({ verdict: 'starred', repos: [] })), { verdict: 'starred', repos: [], urls: [] }, 'the last line is the verdict');
});

test('what --star printed, per repo: all starred, two of three, and a repo it never mentioned counts as failed', () => {
  assert.deepEqual(parseStarResult(`starred=${APP}\nstarred=${FW}\nsummary=2 starred, 0 failed\n`, [APP, FW]), { starred: [APP, FW], failed: [] });
  assert.deepEqual(parseStarResult(`starred=${APP}\nfailed=${GLASS}:404\nstarred=${FW}\nsummary=2 starred, 1 failed\n`, [APP, FW, GLASS]),
    { starred: [APP, FW], failed: [GLASS] });
  assert.deepEqual(parseStarResult(`starred=${APP}\n`, [APP, FW]), { starred: [APP], failed: [FW] });
  assert.deepEqual(parseStarResult('failed=all:no-gh\n', [APP]), { starred: [], failed: [APP] });
  assert.deepEqual(parseStarResult(`starred=someone/else\n`, [APP]), { starred: [], failed: [APP] }, 'only what was asked');
});

test('the script\'s flags per platform: bash long options, the .ps1 twin\'s parameters on Windows', () => {
  assert.deepEqual(starArgs({ check: true }, 'darwin'), ['--json', '--surface', 'app']);
  assert.deepEqual(starArgs({ check: true }, 'win32'), ['-Json', '-Surface', 'app']);
  assert.deepEqual(starArgs({ star: APP }, 'linux'), ['--star', APP]);
  assert.deepEqual(starArgs({ star: APP }, 'win32'), ['-Star', APP]);
  assert.deepEqual(starArgs({ decline: true }, 'darwin'), ['--decline']);
  assert.deepEqual(starArgs({ decline: true }, 'win32'), ['-Decline']);
  assert.deepEqual(starArgs({ shown: true }, 'darwin'), ['--shown']);
  assert.deepEqual(starArgs({ shown: true }, 'win32'), ['-Shown']);
});

/* ── The card in What's New, run from renderer/app.js with a stubbed check ── */
function appFn(src: string, name: string): string {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, name);
  let depth = 0, i = src.indexOf('{', at);
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
  return src.slice(at, i + 1);
}
type Node = { cls: string; text: string; hidden: boolean; disabled: boolean; kids: Node[]; on: Record<string, () => unknown>; removed: boolean;
  append: (...k: Node[]) => void; appendChild: (k: Node) => Node; addEventListener: (e: string, f: () => unknown) => void; remove: () => void;
  textContent: string };
function node(cls = '', text = ''): Node {
  const n: Node = {
    cls, text, hidden: false, disabled: false, kids: [], on: {}, removed: false,
    append: (...k) => { n.kids.push(...k); }, appendChild: (k) => { n.kids.push(k); return k; },
    addEventListener: (e, f) => { n.on[e] = f; }, remove: () => { n.removed = true; },
    get textContent() { return n.text; }, set textContent(v: string) { n.text = v; },
  };
  return n;
}
const texts = (n: Node): string[] => [n.text, ...n.kids.filter((k) => !k.removed).flatMap(texts)].filter(Boolean);
const button = (n: Node, label: string): Node => {
  const all = (x: Node): Node[] => [x, ...x.kids.flatMap(all)];
  const b = all(n).find((x) => x.cls === 'wnlink' && x.text === label && !x.removed);
  assert.ok(b, `button ${label}`);
  return b!;
};

async function card(ask: unknown, starResult: unknown = null, hidden = false) {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const calls: string[] = [];
  const shell = {
    starCheck: async () => { calls.push('check'); return ask; },
    starStar: async () => { calls.push('star'); return starResult; },
    starDecline: async () => { calls.push('decline'); return true; },
    starShown: async () => { calls.push('shown'); return true; },
    starOpen: async () => { calls.push('open'); return true; },
  };
  const listeners: Record<string, (() => void)[]> = {};
  const doc = { hidden, addEventListener: (e: string, f: () => void) => { (listeners[e] ||= []).push(f); }, removeEventListener: () => {} };
  const t = (k: string, v?: Record<string, string>) => k + (v ? ' ' + JSON.stringify(v) : '');
  const make = new Function('window', 'document', 'el', 't',
    `${appFn(app, 'starAskCard')}\n${appFn(app, 'starResultLine')}\nreturn starAskCard;`)(
    { glassShell: shell }, doc, (tag: string, cls: string, text?: string) => node(cls, text ?? ''), t) as () => Node;
  const c = make();
  const settle = () => new Promise((r) => setTimeout(r, 0));
  await settle(); await settle();
  return { c, calls, settle, doc, listeners };
}

test('the card: starred, declined, unknown and no answer render nothing, and nothing is recorded', async () => {
  for (const ask of [{ kind: 'none' }, null, undefined, { kind: 'ask', repos: [] }]) {
    const { c, calls } = await card(ask);
    assert.equal(c.hidden, true, JSON.stringify(ask));
    assert.deepEqual(calls, ['check']);
  }
});

test('the card: unstarred asks, naming the repos in order; Yes stars them and says what the check confirmed', async () => {
  const { c, calls, settle } = await card({ kind: 'ask', repos: [APP, FW, GLASS] }, { starred: [APP, FW], failed: [GLASS] });
  assert.equal(c.hidden, false);
  assert.ok(texts(c).includes('star.ask'));
  assert.ok(texts(c).includes(`${APP} · ${FW} · ${GLASS}`), 'the App repo first, as given');
  await button(c, 'star.yes').on.click();
  await settle();
  assert.deepEqual(calls, ['check', 'star']);
  assert.ok(texts(c).includes(`star.partly {"starred":"${APP}, ${FW}","failed":"${GLASS}"}`), 'two of three: says which failed');
});

test('the card: all starred, none starred, and no result from main each say so', async () => {
  for (const [r, line] of [
    [{ starred: [APP], failed: [] }, `star.done {"repos":"${APP}"}`],
    [{ starred: [], failed: [APP] }, `star.failed {"repos":"${APP}"}`],
    [null, `star.failed {"repos":"${APP}"}`],
  ] as const) {
    const { c, settle } = await card({ kind: 'ask', repos: [APP] }, r);
    await button(c, 'star.yes').on.click();
    await settle();
    assert.ok(texts(c).includes(line), line);
  }
});

test('the card: No records the decline through the check', async () => {
  const { c, calls } = await card({ kind: 'ask', repos: [APP, FW] });
  await button(c, 'star.no').on.click();
  assert.deepEqual(calls, ['check', 'decline']);
  assert.ok(texts(c).includes('star.declined'));
});

test('the card: link records --shown when it is shown, and its button opens the App repo', async () => {
  const { c, calls } = await card({ kind: 'link', repos: [APP, FW], urls: [`https://github.com/${APP}`, `https://github.com/${FW}`] });
  assert.equal(c.hidden, false);
  assert.deepEqual(calls, ['check', 'shown']);
  await button(c, 'star.open').on.click();
  assert.deepEqual(calls, ['check', 'shown', 'open']);
});

test('the card asks the check only while someone is looking at What\'s New', async () => {
  const { calls, doc, listeners, settle } = await card({ kind: 'ask', repos: [APP] }, null, true);
  assert.deepEqual(calls, [], 'hidden: not asked yet');
  doc.hidden = false;
  listeners.visibilitychange.forEach((f) => f());
  await settle();
  assert.deepEqual(calls, ['check']);
});

test('the wiring: What\'s New adds the card; main runs the framework\'s own script with its tracker; IPC and bridge exist', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.match(appFn(app, 'openWhatsNewTab'), /wrap\.appendChild\(starAskCard\(\)\);\s*wrap\.appendChild\(foot\);/);
  const main = fs.readFileSync('src/main/starAsk.ts', 'utf8');
  assert.match(main, /'hooks', 'pipeline', process\.platform === 'win32' \? 'aios-star-check\.ps1' : 'aios-star-check'/);
  assert.match(main, /AIOS_TRACKER: path\.join\(root, '\.aios-update'\)/, 'the decline lives in this framework\'s tracker');
  assert.match(main, /if \(last\.kind !== 'ask'\) return null;/, 'stars only what the last verdict named');
  assert.match(main, /if \(last\.kind !== 'link' \|\| !last\.urls\[0\]\) return false;/, 'opens only the last link verdict\'s page');
  const m = fs.readFileSync('src/main/main.ts', 'utf8');
  for (const ch of ['check', 'star', 'decline', 'shown', 'open']) assert.match(m, new RegExp(`ipcMain\\.handle\\('star:${ch}'`), ch);
  const pre = fs.readFileSync('src/preload/preload.ts', 'utf8');
  for (const fn of ['starCheck', 'starStar', 'starDecline', 'starShown', 'starOpen']) assert.match(pre, new RegExp(`${fn}: \\(\\)`), fn);
  for (const l of ['en', 'es', 'pt-br', 'el', 'fr']) {
    const loc = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8'));
    for (const k of ['star.ask', 'star.yes', 'star.open', 'star.no', 'star.opened', 'star.declined', 'star.done', 'star.failed', 'star.partly']) assert.ok(loc[k], `${l} ${k}`);
    assert.match(loc['star.partly'], /\{starred\}[\s\S]*\{failed\}/, l);
  }
  assert.equal(JSON.parse(fs.readFileSync('src/i18n/locales/en.json', 'utf8'))['star.ask'],
    'The AIOS App is free and open source. If it has been useful, a star helps other people find it.', 'the wording from aios#351');
});
