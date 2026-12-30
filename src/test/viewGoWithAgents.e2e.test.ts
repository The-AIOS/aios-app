/**
 * #221: Go with agents is one row whatever the number of tasks, and opens a list: only what is checked there starts.
 * Measured on a real App (appHarness.ts), with real clicks and keys, on a made-up daily note. The page's createPane is
 * replaced, so no session starts; the marks land in the note for real.
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, sleep, waitFor } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

const LINES = Array.from({ length: 24 }, (_, i) => (i % 6 === 5
  ? `- 🤖 Ingest talk ${i + 1} _(→ command: \`/aios:ingest https://example.com/${i + 1}\`)_`
  : `- 🤖 Task ${i + 1}: check every figure in the report against its source, and write down each one that does not match _(→ agent: [[editor-${i + 1}]])_`));

test('24 tasks are one row; its list starts only what is checked, once', { skip, timeout: 170_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let note = '';
  const app = launchApp(bin!, { before: (home) => {
    const root = path.join(home, 'aios');
    note = path.join(root, 'vault', '01 - calendar', day.slice(0, 7), `${day}.md`);
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.mkdirSync(path.join(root, 'vault', '00 - notes'), { recursive: true });
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# A framework for a test\n');
    fs.writeFileSync(note, `# ${day}\n\n## Agents can handle\n\n${LINES.join('\n')}\n`);
  } });
  try {
    const page = await app.page();
    await waitFor('the row', () => page.eval<boolean>(`window.__workbenchOk === true && !!document.querySelector('#pAgents .pbtn')`).catch(() => false), 60_000);
    await page.eval(`window.STARTED = []; ensureRunnable = async () => true; ensurePersonalized = async () => true;
      createPane = async (o) => { STARTED.push([o.name, !!o.background]); return STARTED.length; }; 0`);
    const started = (): Promise<[string, boolean][]> => page.eval('STARTED');
    const at = (sel: string): Promise<{ x: number; y: number }> => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const click = async (sel: string, times = 1): Promise<void> => {
      const p = await at(sel);
      for (let n = 1; n <= times; n++) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: n });
    };
    const key = async (k: string, code: number, more: Record<string, unknown> = {}): Promise<void> => {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k === ' ' ? 'Space' : k, windowsVirtualKeyCode: code, ...(k === 'Enter' ? { text: '\r' } : k === ' ' ? { text: ' ' } : {}), ...more });
      if (!more.autoRepeat) await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, windowsVirtualKeyCode: code });
    };
    const isOpen = (): Promise<boolean> => page.eval(`!!document.querySelector('.modal-wrap .mfull')`);
    const opened = (): Promise<unknown> => waitFor('the list', isOpen);
    const closed = (): Promise<unknown> => waitFor('the list to close', async () => !(await isOpen()));
    const go = (): Promise<{ text: string; disabled: boolean }> => page.eval(`(() => { const b = document.querySelector('.mgo'); return { text: b.textContent, disabled: b.disabled }; })()`);

    const card = await page.eval<{ rows: number; says: string; badge: string; height: number; cut: boolean }>(`(() => { const c = document.getElementById('pAgents'); return { rows: c.querySelectorAll('button.pbtn').length, says: c.querySelector('.pbval').textContent, badge: railAgents.querySelector('.ribadge').textContent, height: c.offsetHeight, cut: c.querySelector('.pblabel').scrollWidth > c.querySelector('.pblabel').clientWidth }; })()`);
    assert.deepEqual([card.rows, card.says, card.badge, card.cut], [1, '24', '24', false]);
    assert.ok(card.height < 110, `one row, ${card.height} px high`);

    await click('#pAgents .pbtn', 2);
    await opened(); await sleep(300);
    assert.ok(await isOpen(), 'a double click on the row leaves the list open');
    assert.deepEqual(await go(), { text: 'Start (24)', disabled: false });
    const fits = await page.eval<{ rows: number; checked: number; inside: boolean; scrolls: boolean; wide: boolean }>(`(() => { const m = document.querySelector('.mfull'), r = m.getBoundingClientRect(), l = m.querySelector('.plist');
      return { rows: l.querySelectorAll('[role=option]').length, checked: l.querySelectorAll('[aria-selected=true]').length, inside: r.top >= 0 && r.bottom <= innerHeight, scrolls: l.scrollHeight > l.clientHeight, wide: l.scrollWidth <= l.clientWidth }; })()`);
    assert.deepEqual(fits, { rows: 24, checked: 24, inside: true, scrolls: true, wide: true });

    await key('Escape', 27); await closed();
    await page.eval(`document.querySelector('#pAgents .pbtn').focus(); Promise.all([pickSuggestion(), pickSuggestion()]); 0`); await opened(); await sleep(300);   // asked for twice before it was up: a slow computer, or the shortcut again
    await key('Escape', 27); await closed();
    assert.equal(await page.eval<boolean>(`document.activeElement === document.querySelector('#pAgents .pbtn')`), true, 'the focus is back on the row');
    await page.eval(`document.querySelector('#pAgents .pbtn').focus(); void pickSuggestion(); document.getElementById('railAgents').focus(); 0`); await opened();   // the focus moves before the list is up, as when Setup's check ends just then
    await key('Escape', 27); await closed();
    assert.equal(await page.eval<boolean>(`document.activeElement === document.querySelector('#pAgents .pbtn')`), true, 'the focus is back where the list was asked for, whatever took it in between');
    await key('Enter', 13, { autoRepeat: false }); await opened(); await key('Enter', 13, { autoRepeat: true }); await sleep(200);
    assert.ok(await isOpen(), 'an Enter still held down does not confirm the list');
    await click('.mbtns .vbtn:not(.mgo)'); await closed();
    assert.deepEqual(await started(), [], 'Esc and Cancel start nothing');

    await click('#railAgents'); await opened();
    await click('.mfull .malt');
    assert.deepEqual(await go(), { text: 'Start', disabled: true });
    await key('Enter', 13); await click('.mgo'); await sleep(200);
    assert.deepEqual([await isOpen(), await started()], [true, []], 'none checked: nothing to start');
    await key(' ', 32); await key('ArrowDown', 40); await key('ArrowDown', 40); await key(' ', 32);
    assert.equal((await go()).text, 'Start (2)');
    assert.equal(await page.eval<string>(`document.getElementById(document.getElementById('checkInput').getAttribute('aria-activedescendant')).querySelector('.plabel').textContent.slice(0, 6)`), 'Task 3');
    await click('.mgo', 2); await closed();
    await waitFor('the row to say 22', () => page.eval<boolean>(`document.querySelector('#pAgents .pbval').textContent === '22'`));
    assert.deepEqual(await started(), [['editor-1', true], ['editor-3', true]]);
    const marked = fs.readFileSync(note, 'utf8').split('\n').filter((l) => l.includes('🚀'));
    assert.deepEqual(marked.map((l) => /Task \d+/.exec(l)?.[0]), ['Task 1', 'Task 3']);
    page.close();
  } finally { await app.stop(); }
});
