/**
 * #473: after a tab is dragged, the keyboard is on a session: the dropped tab's, or, when the drag names no tab that can come
 * to the front or ends without a drop, the one that was in front.
 * Measured on a real App (appHarness.ts): the page's own drag, started by a press and a move of the mouse and carried on over
 * the DevTools protocol, then keys pressed, and the text looked for in every terminal.
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, sleep, waitFor, type Cdp } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

interface Box { x: number; y: number; w: number; h: number }
const boxOf = (page: Cdp, el: string): Promise<Box> => page.eval<Box>(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
const tabOf = (id: number | string): string => `panes.get(${JSON.stringify(id)}).tab`;
const PILL = `document.querySelector('.tgchip')`;

/** Press on `from`, drag, and let go over `at`; `drop` false ends it as Escape does. */
async function drag(page: Cdp, from: string, at: { x: number; y: number }, drop = true): Promise<void> {
  const a = await boxOf(page, from);
  const x = a.x + a.w / 3, y = a.y + a.h / 2;
  const mouse = (type: string, px: number, py: number): Promise<unknown> => page.send('Input.dispatchMouseEvent', { type, x: px, y: py, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const started = page.next<{ data: unknown }>('Input.dragIntercepted');
  await mouse('mousePressed', x, y);
  await mouse('mouseMoved', x + 6, y);
  await mouse('mouseMoved', x + 12, y);
  const { data } = await started;
  for (const type of ['dragEnter', 'dragOver', drop ? 'drop' : 'dragCancel']) await page.send('Input.dispatchDragEvent', { type, ...at, data });
  await mouse('mouseReleased', at.x, at.y);
  await waitFor('the drag to end', () => page.eval<boolean>(`dragTab === null && !document.querySelector('.dragging')`), 5_000);
}
/** The right-hand side of a tab: a drop there puts the dragged one after it. */
async function after(page: Cdp, id: number | string): Promise<{ x: number; y: number }> {
  const b = await boxOf(page, tabOf(id));
  return { x: b.x + b.w * 0.8, y: b.y + b.h / 2 };
}

/** Press the keys of `text`, wherever the keyboard is; the terminals that show it. */
async function reaches(page: Cdp, ids: number[], text: string): Promise<number[]> {
  for (const key of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
  }
  const where = (): Promise<number[]> => page.eval<number[]>(`${JSON.stringify(ids)}.filter((id) => { const b = panes.get(id).term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true); return s.includes('${text}'); })`);
  await waitFor(`"${text}" in a terminal`, async () => (await where()).length > 0, 4_000).catch(() => { /* in none: the caller says so */ });
  await sleep(100);
  return where();
}

test('after a tab is dragged, typing reaches a session: the dropped tab, or the one in front', { skip, timeout: 170_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!);
  try {
    const page = await app.page();
    await waitFor('the page and its first state', () => page.eval<boolean>('window.__workbenchOk === true && !!pulse.lastState').catch(() => false), 60_000);
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });   // the window is hidden: its page behaves as the one in use
    await page.send('Input.setInterceptDrags', { enabled: true });
    /* A tab not yet reopened is resumed by starting claude: here that is only written down, so nothing can start. */
    await page.eval('window.resumed = []; materializeRestore = async (id) => { resumed.push(id); return false; }; 0');
    const ids: number[] = [];
    for (const name of ['uno', 'dos', 'tres']) ids.push(await page.eval<number>(`createPane({ name: '${name}' })`));
    const [uno, dos, tres] = ids;
    const later = await page.eval<string>(`createRestoreTab({ name: 'later', sessionId: '00000000-0000-4000-8000-000000000000' })`);
    const front = (): Promise<number> => page.eval<number>(`active[zoneOf(panes.get(${uno}))]`);
    const order = (): Promise<(number | string)[]> => page.eval(`tabOrder[zoneOf(panes.get(${uno}))].filter((id) => ${JSON.stringify([...ids, later])}.includes(id))`);
    const inFront = async (id: number): Promise<void> => { await page.eval(`setActive(${id}); 0`); assert.equal(await front(), id); };

    await inFront(tres);
    assert.deepEqual(await reaches(page, ids, 'antes'), [tres], 'before any drag');

    await drag(page, tabOf(uno), await after(page, dos));
    assert.deepEqual(await order(), [dos, uno, tres, later], 'the tab moved');
    assert.equal(await front(), uno, 'the dropped tab is in front');
    assert.deepEqual(await reaches(page, ids, 'soltada'), [uno], 'typing reaches the dropped tab');

    // a tab not yet reopened: moved, not resumed
    await drag(page, tabOf(later), await after(page, dos));
    assert.deepEqual(await order(), [dos, later, uno, tres]);
    assert.equal(await front(), uno);
    assert.deepEqual(await reaches(page, ids, 'guardada'), [uno]);

    // the pill of a folded group, the tab in front in it: the group moves and stays folded
    await page.eval(`tabGroups.set('g', { name: 'G', color: 'blue', fold: {} }); panes.get(${dos}).group = 'g'; tgRepaint(); setActive(${dos}); tgToggle('g', zoneOf(panes.get(${dos}))); 0`);
    const folded = (): Promise<boolean> => page.eval<boolean>(`tgFoldedIn('g', zoneOf(panes.get(${dos})))`);
    assert.equal(await folded(), true);
    await drag(page, PILL, await after(page, tres));
    assert.deepEqual(await order(), [later, uno, tres, dos], 'the group moved');
    assert.equal(await front(), dos);
    assert.equal(await folded(), true, 'moving a folded group does not unfold it');
    assert.deepEqual(await reaches(page, ids, 'grupo'), [dos]);

    // let go without a drop: on itself, outside the strip, a pill
    const outside = { x: 600, y: 500 };
    await inFront(tres);
    const before = await order();
    const self = await boxOf(page, tabOf(uno));
    await drag(page, tabOf(uno), { x: self.x + self.w / 2, y: self.y + self.h / 2 });
    assert.deepEqual(await reaches(page, ids, 'misma'), [tres], 'let go on itself');
    await drag(page, tabOf(uno), outside, false);
    assert.deepEqual(await reaches(page, ids, 'fuera'), [tres], 'let go outside the strip');
    await drag(page, PILL, outside, false);
    assert.deepEqual(await reaches(page, ids, 'pastilla'), [tres], 'a pill let go outside the strip');
    assert.equal(await front(), tres);
    assert.deepEqual(await order(), before, 'nothing moved');

    assert.deepEqual(await page.eval('resumed'), [], 'no session was resumed');
    page.close();
  } finally { await app.stop(); }
});
