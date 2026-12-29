/**
 * #382: a suggestion that is not grey, with the cursor anywhere, stops neither a send from Chat view nor a message from another
 * session; text that may be the person's still stops both.
 * Measured on a real App (appHarness.ts). A stand-in plays Claude Code (claudeStandIn.ts).
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure. The rules themselves run on every system in suggestionBox.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, sleep, waitFor } from './appHarness';
import { openStandIn, putStandIn } from './claudeStandIn';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;


test('a suggestion that is not grey stops nothing, and the person\'s text still does', { skip, timeout: 170_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { before: putStandIn });
  try {
    const { page, box, took, type, say, until, lets, stops } = await openStandIn(app);
    await say('first');
    await until('run the tests');
    await lets('a suggestion after a turn seen whole to stop nothing');
    // the two ways in, for real
    await page.eval(`(() => { chatSkinSetView(T, 'chat'); return 0; })()`);
    await waitFor('Chat view', () => page.eval<boolean>(`!!panes.get(T).chatSkin && panes.get(T).view === 'chat'`), 15_000);
    await page.eval(`(() => { const p = panes.get(T); p.chatSkin.input.value = 'from chat view'; chatSkinSendNow(T, p); return 0; })()`);
    await waitFor('the send from Chat view', () => took().includes('from chat view'), 15_000);
    await until('run the tests');
    await lets('the next suggestion too');
    app.request('m.json', { action: 'send', name: 'uno', from: 'dos', prompt: 'from another session' });
    await waitFor('the message from another session', () => took().includes('from another session'), 40_000);
    await until('run the tests');
    await lets('and the one after');

    await type(' ');
    assert.deepEqual(await box(240_000), { text: '', send: true, bus: true }, 'control: a space leaves the box blank, and blank is empty');
    await type('mine');
    await stops('mine', 'typed by the person');
    await type('\r');
    await until('run the tests');
    await lets('after their own Enter and a turn, a suggestion again');
    await say('stop me');
    await stops('stop me', 'a stopped turn puts its text back');
    await type('\x15');
    await say('phone after');
    await until('run the tests');
    await lets('control: the turn before the one from the phone');
    await stops('from the phone', 'a turn from the phone, stopped, puts its text back');
    assert.deepEqual(took(), ['first', 'from chat view', 'from another session', 'mine', 'stop me', 'phone after'], 'each arrived once, and nothing was glued to anything');
  } finally { await app.stop(); }
});

/* The page is held up in the very task that sends the Enter and looks at the box, so that look always comes before Claude Code has
   drawn anything, on any computer. */
test('a page held up after the Enter, or late with everything, still knows the next suggestion, and still keeps the person\'s text', { skip, timeout: 170_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { before: putStandIn });
  try {
    const { page, box, took, type, say, until, lets, stops } = await openStandIn(app);
    const heldUp = async (text: string, ms: number): Promise<void> => {
      await page.eval(`window.glassShell.ptyWrite(T, ${JSON.stringify(text)}); 0`);
      await until(text);
      await page.eval(`(() => { const p = panes.get(T); window.glassShell.ptyWrite(T, '\\r'); boxLook(T, p); const e = Date.now() + ${ms}; while (Date.now() < e); return 0; })()`);
      await waitFor(`"${text}" to leave the box`, async () => took().includes(text) && (await box()).text !== text, 15_000, 50);
    };
    await say('first');
    await until('run the tests');
    await lets('control: a suggestion stops nothing');
    for (const ms of [1300, 1700, 2200]) {
      await heldUp(`held up for ${ms}`, ms);
      await until('run the tests');
      await lets(`the suggestion after a page held up for ${ms} ms`);
    }
    /* A busy computer: every timer in the page is late, and with it what the terminal shows. */
    await page.eval('window.lag = 0; { const st = window.setTimeout; window.setTimeout = (f, ms, ...a) => st(f, (ms || 0) + window.lag, ...a); } 0');
    for (const ms of [100, 200]) {
      await page.eval(`window.lag = ${ms}; 0`);
      await say(`late by ${ms}`);
      await until('run the tests');
      await lets(`the suggestion after a turn with every timer ${ms} ms late`);
    }
    await page.eval('window.lag = 0; 0');
    await heldUp('stop me', 1700);
    await stops('stop me', 'a stopped turn puts its text back');
    /* With the cursor inside it: right behind the text, or right before it, another rule answers. */
    for (const ms of [0, 1700]) {
      await type('\x15'); await type('my draft'); await until('my draft'); await type('\x01'); await type('\x06'); await type('\x13');
      await heldUp('a quick one', ms);
      await until('my draft');
      assert.equal(await page.eval('panes.get(T).term.buffer.active.cursorX'), 3, 'the cursor is inside the draft');
      await stops('my draft', `a draft set aside, back after the next message, the page held up for ${ms} ms`);
      await sleep(2000);
      await stops('my draft', 'and after that turn has ended');
    }
  } finally { await app.stop(); }
});
