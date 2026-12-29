/**
 * #382: an Enter proves nothing by itself, and every key counts, whichever way it goes in: the person's text is still in the box
 * after each of these, and still stops a send from Chat view and a message from another session.
 * Measured on a real App (appHarness.ts), with a stand-in for Claude Code (claudeStandIn.ts).
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, sleep, waitFor } from './appHarness';
import { inPage, openStandIn, putStandIn } from './claudeStandIn';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;


test('the person\'s text stays theirs after an Enter that did not send it, and after any key', { skip, timeout: 170_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { before: putStandIn });
  try {
    const { page, box, took, type, say, until, lets, redraw, stops: check } = await openStandIn(app);
    /* Every case is tried, and all that went wrong is told at once. */
    const wrong: string[] = [];
    const stops = (text: string, what: string, on = check): Promise<unknown> => on(text, what).catch((e: Error) => wrong.push(e.message));
    await say('first');
    await until('run the tests');
    await lets('control: a suggestion stops nothing');
    await type('hola mundo\\'); await type('\r');
    await stops('hola mundo and more', 'a backslash and Enter');
    await type('\x07'); await waitFor('the editor', async () => (await box()).text === '?'); await type('\r');
    await stops('the edited text', 'an editor closed with Enter');
    await type('\x15'); await type('/rewind'); await type('\r'); await waitFor('the question', async () => (await box()).text === '?'); await type('\r');
    await stops('an old message', 'an old message chosen with Enter');
    await type('\x13'); await say('a quick one');
    await stops('an old message', 'a draft set aside, back after the next message');
    await type('\x15'); await say('second');
    await until('run the tests');
    await lets('control: and a suggestion after it');
    if (process.platform === 'darwin') {   // through the terminal's own key handler
      await type('my draft');
      await page.eval('panes.get(T).term.focus(); 0');
      for (const t of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type: t, key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 4 });
      await waitFor('the cursor at the start', () => page.eval<boolean>('panes.get(T).term.buffer.active.cursorX === 2'));
      await stops('my draft', 'the cursor moved to the start with Cmd and the left arrow');
      await type('\x15'); await say('third');
      await until('run the tests');
      await lets('control: again');
      await page.eval('panes.get(T).composing = false; 0');
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '@', code: 'KeyL', text: '@', windowsVirtualKeyCode: 76, modifiers: 1 });
      if (!await page.eval<boolean>('panes.get(T).composing')) wrong.push('a character made with Option is not noted as a key');
      await stops('@', 'a character made with Option');
      await type('\x15'); await say('fourth');
      await until('run the tests');
      await lets('control: once more');
    }
    /* The window's page ends and comes back on the same terminals, the way the App recovers one (viewRecovers.e2e.test.ts). */
    await type('left here'); await type('\x01');
    await until('left here');
    page.crash();
    await sleep(1000);
    const back = await app.page();
    await waitFor('the session in the page that came back', () => back.eval<boolean>(`(() => { const e = [...panes].find(([, p]) => p.kind === 'term' && p.sessionId); if (!e) return false; window.T = e[0]; return true; })()`).catch(() => false), 40_000);
    redraw();
    await stops('left here', 'in a page that came back, a draft with the cursor at its start', inPage(back).stops);
    assert.deepEqual(wrong, []);
    assert.deepEqual(took().slice(0, 3), ['first', 'a quick one', 'second'], 'nothing was glued to anything');
  } finally { await app.stop(); }
});
