/**
 * #473: after a tab is dragged, the keyboard is on a session: the dropped tab's, or, when the drag names no tab that can come
 * to the front or ends without a drop, the one that was in front.
 * A tab dropped on a group's pill joins that group (#279), and a row of the Running list gives the keyboard back too (#475).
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

interface Point { x: number; y: number }
const tabOf = (id: number | string): string => `panes.get(${JSON.stringify(id)}).tab`;
const PILL = `document.querySelector('.tgchip')`;
const OUTSIDE: Point = { x: 600, y: 500 };

/** Scroll to `el` and give the point `part` of the way across it, once that point really is on it: a press on anything else
 *  would start no drag. If it never is, the error says what is there and how big the page is. */
async function on(page: Cdp, el: string, part: number): Promise<Point> {
  let at: (Point & { hit: string; size: string }) | undefined;
  await waitFor(`${el} to be in view`, async () => {
    at = await page.eval(`(() => { const e = ${el}; e.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'instant' }); const r = e.getBoundingClientRect(); const x = r.left + r.width * ${part}, y = r.top + r.height / 2; const o = document.elementFromPoint(x, y); return { x, y, hit: e.contains(o) ? '' : o ? o.outerHTML.slice(0, 160) : 'nothing', size: innerWidth + 'x' + innerHeight }; })()`);
    return at!.hit === '';
  }, 5_000).catch(() => { /* said below */ });
  assert.equal(at!.hit, '', `${el} is not what is at ${Math.round(at!.x)},${Math.round(at!.y)} on a page of ${at!.size}`);
  return { x: at!.x, y: at!.y };
}

/** Press on `from`, drag, and let go: on the right-hand side of the tab `to` (a drop there puts the dragged one after it), or
 *  over a point, which ends the drag without a drop, as Escape does. */
async function drag(page: Cdp, from: string, to: string | Point): Promise<void> {
  const { x, y } = await on(page, from, 1 / 3);
  const mouse = (type: string, px: number, py: number): Promise<unknown> => page.send('Input.dispatchMouseEvent', { type, x: px, y: py, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const started = page.next<{ data: unknown }>('Input.dragIntercepted');
  await mouse('mousePressed', x, y);
  await mouse('mouseMoved', x + 6, y);
  await mouse('mouseMoved', x + 12, y);
  const { data } = await started;
  const at = typeof to === 'string' ? await on(page, to, 0.8) : to;
  for (const type of ['dragEnter', 'dragOver', typeof to === 'string' ? 'drop' : 'dragCancel']) await page.send('Input.dispatchDragEvent', { type, ...at, data });
  await mouse('mouseReleased', at.x, at.y);
  await waitFor('the drag to end', () => page.eval<boolean>(`dragTab === null && dragRow === null && !document.querySelector('.dragging, .rowdragging')`), 5_000);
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
    /* The same page on every computer: the App's window follows the screen, and on a small one the strip hides some tabs. */
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
    await waitFor('the page at its size', () => page.eval<boolean>('innerWidth === 1360 && innerHeight === 860'), 5_000);
    /* A tab not yet reopened is resumed by starting claude: here that is only written down, so nothing can start. */
    await page.eval('window.resumed = []; materializeRestore = async (id) => { resumed.push(id); return false; }; 0');
    const ids: number[] = [];
    for (const name of ['uno', 'dos', 'tres']) ids.push(await page.eval<number>(`createPane({ name: '${name}' })`));
    const [uno, dos, tres] = ids;
    const later = await page.eval<string>(`createRestoreTab({ name: 'later', sessionId: '00000000-0000-4000-8000-000000000000' })`);
    const front = (): Promise<number> => page.eval<number>(`active[zoneOf(panes.get(${uno}))]`);
    const order = (): Promise<(number | string)[]> => page.eval(`tabOrder[zoneOf(panes.get(${uno}))].filter((id) => ${JSON.stringify([...ids, later])}.includes(id))`);
    const inFront = async (id: number): Promise<void> => { await page.eval(`setActive(${id}); 0`); assert.equal(await front(), id); };

    /* Each tab gets its status dot a second or two after it opens, and grows by it: in the middle of a drag that would move the
       tab the drop is aimed at. */
    await waitFor('the status dot of each tab', () => page.eval<boolean>(`${JSON.stringify(ids)}.every((id) => panes.get(id).tab.querySelector('.tdot').offsetWidth > 0)`), 15_000);

    await inFront(tres);
    assert.deepEqual(await reaches(page, ids, 'antes'), [tres], 'before any drag');

    await drag(page, tabOf(uno), tabOf(dos));
    assert.deepEqual(await order(), [dos, uno, tres, later], 'the tab moved');
    assert.equal(await front(), uno, 'the dropped tab is in front');
    assert.deepEqual(await reaches(page, ids, 'soltada'), [uno], 'typing reaches the dropped tab');

    // a tab not yet reopened: moved, not resumed
    await drag(page, tabOf(later), tabOf(dos));
    assert.deepEqual(await order(), [dos, later, uno, tres]);
    assert.equal(await front(), uno);
    assert.deepEqual(await reaches(page, ids, 'guardada'), [uno]);

    // the pill of a folded group, the tab in front in it: the group moves and stays folded
    await page.eval(`tabGroups.set('g', { name: 'G', color: 'blue', fold: {} }); panes.get(${dos}).group = 'g'; tgRepaint(); setActive(${dos}); tgToggle('g', zoneOf(panes.get(${dos}))); 0`);
    const folded = (): Promise<boolean> => page.eval<boolean>(`tgFoldedIn('g', zoneOf(panes.get(${dos})))`);
    assert.equal(await folded(), true);
    await drag(page, PILL, tabOf(tres));
    assert.deepEqual(await order(), [later, uno, tres, dos], 'the group moved');
    assert.equal(await front(), dos);
    assert.equal(await folded(), true, 'moving a folded group does not unfold it');
    assert.deepEqual(await reaches(page, ids, 'grupo'), [dos]);

    // let go without a drop: on itself, outside the strip, a pill
    await inFront(tres);
    const before = await order();
    await drag(page, tabOf(uno), tabOf(uno));
    assert.deepEqual(await reaches(page, ids, 'misma'), [tres], 'let go on itself');
    await drag(page, tabOf(uno), OUTSIDE);
    assert.deepEqual(await reaches(page, ids, 'fuera'), [tres], 'let go outside the strip');
    await drag(page, PILL, OUTSIDE);
    assert.deepEqual(await reaches(page, ids, 'pastilla'), [tres], 'a pill let go outside the strip');
    assert.equal(await front(), tres);
    assert.deepEqual(await order(), before, 'nothing moved');

    // a tab dropped on the pill: a folded group takes it and stays folded, an open one brings it to the front
    const groups = (): Promise<string[]> => page.eval(`${JSON.stringify(ids)}.map((id) => tgOf(id) || '')`);
    assert.equal(await folded(), true);
    await drag(page, tabOf(uno), PILL);
    assert.deepEqual(await order(), [later, tres, dos, uno], 'at the end of the group');
    assert.deepEqual(await groups(), ['g', 'g', ''], 'it joined');
    assert.equal(await folded(), true, 'and the group is still folded');
    assert.deepEqual(await reaches(page, ids, 'plegado'), [tres]);
    await page.eval(`tgToggle('g', zoneOf(panes.get(${dos}))); 0`);
    await drag(page, tabOf(tres), PILL);
    assert.deepEqual(await order(), [later, dos, uno, tres]);
    assert.deepEqual(await groups(), ['g', 'g', 'g']);
    assert.deepEqual(await reaches(page, ids, 'abierto'), [tres], 'the dropped tab is in front');

    // a row of the Running list: dropped on another row, and let go outside
    const rowOf = (name: string): string => `[...document.querySelectorAll('#pRun .prow2')].find((r) => r.textContent.includes('${name}'))`;
    await waitFor('the rows of the three terminals', () => page.eval<boolean>(`['uno', 'dos', 'tres'].every((n) => { const r = ${rowOf('').replace("''", 'n')}; return !!r && r.draggable; })`), 15_000);
    await inFront(uno);
    await drag(page, rowOf('tres'), rowOf('dos'));
    assert.equal((await order()).pop(), uno, 'the row moved, so uno is last now');
    assert.equal(await front(), uno, 'the dragged one does not come to the front');
    assert.deepEqual(await reaches(page, ids, 'fila'), [uno], 'after a drop on a row');
    await drag(page, rowOf('dos'), OUTSIDE);
    assert.deepEqual(await reaches(page, ids, 'suelta'), [uno], 'after a row let go outside');

    assert.deepEqual(await page.eval('resumed'), [], 'no session was resumed');
    page.close();
  } finally { await app.stop(); }
});
