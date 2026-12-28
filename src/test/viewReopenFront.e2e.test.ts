/**
 * #363: after a quit, Reopen brings back the tab that was in front: that session starts and is in front, every other session
 * stays a tab that starts when it is opened, and a plain terminal comes back behind. Measured on a real App (appHarness.ts):
 * launched on a saved list, the real dialog answered, and the sessions started looked for in what the stand-in `claude` wrote.
 *
 * The home is that of someone done with setup, all made up. A real claude is never the one found.
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, removeTemp, sleep, waitFor, type Cdp } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

const sid = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;
const NAMES = ['left', 'middle', 'right'];

function setupDone(home: string): void {
  const write = (rel: string, body: string, mode?: number): void => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body, { mode }); };
  write('.local/bin/claude', [
    '#!/bin/sh', 'echo "$@" >> "$HOME/started"',
    /* running, and in the registry as Claude Code writes it: the unattended launch waits for that before the next one */
    'for a in "$@"; do case "$a" in 00000000-*) mkdir -p "$HOME/.claude/sessions"; echo "{\\"pid\\":$$,\\"sessionId\\":\\"$a\\",\\"status\\":\\"idle\\"}" > "$HOME/.claude/sessions/$$.json"; exec sleep 100;; esac; done',
    ''].join('\n'), 0o755);
  for (const f of ['.profile', '.bash_profile', '.zprofile', '.zshrc']) write(f, 'export PATH="$HOME/.local/bin:$PATH"\n');
  write('.claude.json', JSON.stringify({ oauthAccount: { emailAddress: 'someone@example.com' } }));
  write('aios/CLAUDE.md', '# A framework for a test\n');
  write('aios/USER.md', '## Identity mappings\n\n| Session name | Greeting |\n|---|---|\n| `tester` | Hello |\n');
  write('aios/vault/00 - notes/context/declared/about_me.md', `# About me\n\n${'I am nobody, and this vault was written for a test. '.repeat(4)}\n`);
  /* already asked about the count, so no tab for it opens over the ones that come back */
  const version = (JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
  write('../ud/install-count.json', JSON.stringify({ asked: version, day: new Date().toISOString().slice(0, 10) }));
  NAMES.forEach((_, i) => write(`.claude/projects/-e2e/${sid(i + 1)}.jsonl`, JSON.stringify({ type: 'user', sessionId: sid(i + 1), message: { role: 'user', content: 'hi' } }) + '\n'));
}
const ready = (page: Cdp): Promise<unknown> => waitFor('the page to finish its script', () => page.eval<boolean>('window.__workbenchOk === true && typeof offerRestore === "function"').catch(() => false), 30_000);

interface Saved { active: string; others?: object[]; groups?: object[]; group?: string }
interface After { front: { main: string; term: string }; started: string[]; waiting: string[]; opened: string[] }

/** Launch on `saved`, press Reopen, and say what came back. */
async function reopen(saved: Saved, unattended = false): Promise<After> {
  assert.ok(bin, `strict mode, but ${why}`);
  const first = launchApp(bin!, { maxLifeMs: 60_000, before: setupDone });
  const root = first.root;
  let app = first;
  try {
    const p1 = await first.page();
    await ready(p1);
    const { group, ...rest } = saved;
    const list = { v: 1, at: 1, ...rest, sessions: NAMES.map((name, i) => ({ sessionId: sid(i + 1), name, manual: false, cwd: '', ...(group ? { group } : {}) })) };
    await p1.eval(`restoreQuitting = true; localStorage.setItem(RESTORE_KEY, ${JSON.stringify(JSON.stringify(list))}); localStorage.setItem(UNATTENDED_KEY, '${unattended ? 'summary' : 'off'}'); 0`);   // and nothing this page does writes over it
    await sleep(1_000);
    p1.close();
    await first.stop(true);
    app = launchApp(bin!, { root, maxLifeMs: 110_000 });
    const page = await app.page();
    await ready(page);
    assert.deepEqual(await page.eval('window.glassShell.readiness().then((r) => [r.ready, r.personalized])'), [true, true], 'the made-up home is one that is done with setup');
    if (!unattended) {
      await waitFor('the offer', () => page.eval<boolean>(`!!document.querySelector('.modal-wrap .mgo')`), 20_000);
      /* what opens each tab not yet reopened, for the message of a failure */
      await page.eval(`window.opened = []; { const real = materializeRestore; materializeRestore = (id) => { opened.push(panes.get(id).name + ' < ' + new Error().stack.split('\\n').slice(2, 6).map((l) => l.trim().split(' ')[1]).join(' < ')); return real(id); }; } document.querySelector('.modal-wrap .mgo').click(); 0`);
    }
    const started = (): string[] => { try { return fs.readFileSync(path.join(app.home, 'started'), 'utf8').trim().split('\n').filter((l) => l.includes('--resume')).map((l) => NAMES[NAMES.findIndex((_, i) => l.includes(sid(i + 1)))]); } catch { return []; } };
    await waitFor('a session to start', () => started().length >= (unattended ? NAMES.length : 1), 60_000);
    /* unattended, the one to show comes forward once the last session is up */
    if (unattended) await waitFor('the session that was in front to come forward', () => page.eval<boolean>(`(panes.get(active.term) || {}).sessionId === '${saved.active}' && [...panes.values()].every((p) => p.kind !== 'restore')`), 30_000);
    await sleep(3_000);   // long enough for another one to start after it, and to come forward
    const after = await page.eval<Omit<After, 'started'>>(`(() => { const n = (z) => { const p = panes.get(active[z]); return p ? p.name || p.path || p.kind : ''; }; return { front: { main: n('main'), term: n('term') }, waiting: [...panes.values()].filter((p) => p.kind === 'restore').map((p) => p.name), opened: window.opened || [] }; })()`);
    page.close();
    return { ...after, started: started() };
  } finally {
    await app.stop(true);
    const reg = path.join(root, 'home', '.claude', 'sessions');   // the stand-ins this launch started: they outlive the App's terminals
    try { for (const f of fs.readdirSync(reg)) { try { process.kill(parseInt(f, 10)); } catch { /* ended */ } } } catch { /* none started */ }
    removeTemp(root);
  }
}

const TERM = { kind: 'term', name: 'terminal', cwd: '' }, PAGE = { kind: 'browser', url: 'http://127.0.0.1:9/', name: 'a page' };
const cases: Array<[string, Saved, Partial<After>]> = [
  ['a session in front, a plain terminal behind: only that session starts, and it is in front',
    { active: sid(2), others: [TERM] }, { front: { main: 'Home', term: 'middle' }, started: ['middle'], waiting: ['left', 'right'] }],
  ['the same with the tabs in a group',
    { active: sid(2), others: [{ ...TERM, group: 'g' }], group: 'g', groups: [{ id: 'g', name: 'G', color: 'blue', fold: {} }] },
    { front: { main: 'Home', term: 'middle' }, started: ['middle'], waiting: ['left', 'right'] }],
  ['the plain terminal in front: it stays in front of the session that starts',
    { active: '', others: [{ ...TERM, front: true }] }, { front: { main: 'Home', term: 'terminal' }, started: ['left'], waiting: ['middle', 'right'] }],
  ['a session in front of its half and a browser tab in front of the other, with a plain terminal behind',
    { active: sid(3), others: [{ ...PAGE, front: true }, TERM] }, { front: { main: 'a page', term: 'right' }, started: ['right'], waiting: ['left', 'middle'] }],
];
for (const [name, saved, want] of cases) test(name, { skip, timeout: 170_000 }, async () => {
  const { opened, ...after } = await reopen(saved);
  assert.deepEqual(after, want, `opened by: ${opened.join(' | ')}`);
});

test('unattended: every session starts by itself, and the one that was in front ends in front', { skip, timeout: 170_000 }, async () => {
  const after = await reopen({ active: sid(2), others: [TERM] }, true);
  assert.deepEqual({ ...after, started: [...after.started].sort(), opened: [] }, { front: { main: 'Home', term: 'middle' }, started: ['left', 'middle', 'right'], waiting: [], opened: [] });
  assert.equal(after.started[0], 'middle', 'the one that was in front starts first');
});
