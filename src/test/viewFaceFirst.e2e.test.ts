/**
 * #220: "Give your AIOS a face", and then the avatar, is the first card of the sidebar until the operator puts it elsewhere.
 * Measured on a real App (appHarness.ts) with a made-up framework: what is on screen, top to bottom.
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, waitFor, type App, type Cdp } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

const FACE = 'pBoard-nova', NOTES = 'pBoard-notes', ADD = 'pAddCard';

function board(home: string, name: string, json: object): void {
  const dir = path.join(home, '.aios', 'boards', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ valid_for: 86_400, ...json }));
  fs.writeFileSync(path.join(dir, 'index.html'), `<p>${name}</p>`);   // last: from here on it is a board
}

/** Every order the cards were ever painted in, from the first one: a card that jumps leaves two. */
const WATCH = `(() => { window.__orders = []; const see = () => { const o = [...document.querySelectorAll('#panel > .pcard')].map((c) => c.id).join(' ');
  if (window.__orders.at(-1) !== o) window.__orders.push(o); requestAnimationFrame(see); }; see(); return 0; })()`;

async function open(app: App): Promise<Cdp> {
  const page = await app.page();
  await waitFor('the page and its first state', () => page.eval<boolean>('window.__workbenchOk === true && !!pulse.lastState').catch(() => false), 60_000);
  await page.eval('refreshBoards().then(() => 0)');
  await waitFor('the face card and the add button', () => page.eval<boolean>(`!!document.getElementById('${FACE}') && !!document.getElementById('${ADD}')`), 20_000);
  return page;
}

/** What is on screen in the panel, top to bottom. */
const shown = (page: Cdp): Promise<string[]> => page.eval<string[]>(`[...document.querySelectorAll('#panel > .pcard, #panel > .paddcard')].filter((c) => c.offsetHeight > 0)
  .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((c) => c.id)`);

test('the face is the first card, before and after it is made, until the operator moves it', { skip, timeout: 170_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  let app = launchApp(bin!, { before: (home) => {
    const root = path.join(home, 'aios');
    for (const [file, text] of Object.entries({
      'CLAUDE.md': '# A framework for a test\n', 'vault/00 - notes/_index.md': '# Notes\n',
      'USER.md': '# User\n\n## Identity\n\n| Name | Role | Greeting style |\n|---|---|---|\n| `nova` | Main session | Brief |\n',
      'skills/aios/avatar/SKILL.md': '', 'plugins/aios/commands/card.md': '',
    })) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); }
    board(home, 'notes', { title: 'Notes' });
  } });
  try {
    let page = await open(app);
    let cards = await shown(page);
    assert.equal(cards[0], FACE, `the offer is first: ${cards.join(' ')}`);
    assert.ok(cards.indexOf(NOTES) > cards.indexOf('pDaily'), 'an ordinary board still comes after the App\'s cards');
    assert.equal(cards.at(-1), ADD, 'Add your own card is last');
    const gap = await page.eval<number>(`document.getElementById('${FACE}').getBoundingClientRect().top - document.getElementById('pStart').getBoundingClientRect().bottom`);
    assert.ok(gap >= 0 && gap < 60, `right below Launch and Resume, ${gap}px`);

    // the avatar is made: it takes the same place, and nothing else moves
    await page.eval(WATCH);
    board(app.home, 'nova', { title: 'nova', kind: 'avatar' });
    await page.eval('refreshBoards().then(() => 0)');
    await waitFor('the avatar itself', () => page.eval<boolean>(`!!document.querySelector('#${FACE} iframe')`), 20_000);
    assert.deepEqual(await shown(page), cards);
    assert.equal(await page.eval<number>('new Promise((r) => setTimeout(() => r(window.__orders.length), 200))'), 1, 'no jump');
    // a pass with nothing new leaves the card, its page and the keyboard alone
    // the Set up view gives its own button the focus once, when it first shows its steps: on a slow computer that comes this late
    await waitFor('the Set up view and its steps', () => page.eval<boolean>(`!!document.querySelector('.onboarding .step.active, .onboarding .onboarding-done')`), 20_000);
    await page.eval(`(() => { const c = document.getElementById('${FACE}'); window.__loads = 0; c.querySelector('iframe').addEventListener('load', () => window.__loads++); c.querySelector('.ptitle').focus(); return 0; })()`);
    await page.eval('new Promise((r) => setTimeout(r, 500)).then(() => { window.__loads = 0; return refreshBoards(); }).then(() => new Promise((r) => setTimeout(() => r(0), 300)))');
    assert.deepEqual(await page.eval<unknown[]>(`[window.__loads, document.activeElement === document.querySelector('#${FACE} .ptitle')]`), [0, true]);
    page.close();
    await app.stop(true);

    // a restart with no order of the operator's own
    app = launchApp(bin!, { root: app.root });
    page = await open(app);
    assert.equal(await page.eval<string | null>(`localStorage.getItem('pulseOrder')`), null);
    assert.equal((await shown(page))[0], FACE, 'first after a restart');

    // moved down one, by the arrows: it stays there, here and after a restart
    await page.eval(`(() => { moveCard(document.getElementById('${FACE}'), 1); return 0; })()`);
    cards = await shown(page);
    assert.equal(cards[1], FACE);
    await page.eval('refreshBoards().then(() => 0)');
    assert.deepEqual(await shown(page), cards);
    page.close();
    await app.stop(true);
    app = launchApp(bin!, { root: app.root });
    page = await open(app);
    assert.deepEqual(await shown(page), cards, 'the operator\'s place wins');

    // an order from before the face: it goes first, and the rest keeps its order
    await page.eval(`(() => { localStorage.setItem('pulseOrder', JSON.stringify(JSON.parse(localStorage.getItem('pulseOrder')).filter((k) => k !== '${FACE}').reverse())); return 0; })()`);
    page.close();
    await app.stop(true);
    app = launchApp(bin!, { root: app.root });
    page = await open(app);
    assert.deepEqual(await shown(page), [FACE, ...cards.filter((c) => c !== FACE && c !== ADD).reverse(), ADD]);
    page.close();
  } finally { await app.stop(); }
});
