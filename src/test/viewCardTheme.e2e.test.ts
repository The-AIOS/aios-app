/**
 * #470: a card of the operator's own (a board) follows the theme picked in the App, live, and the computer's only on "system".
 * Measured on a real App (appHarness.ts), from the pixels of the card: its page has no scripts and cannot be asked. Both
 * themes are picked, so one of them always differs from the computer's.
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, waitFor, type Cdp } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

/* The two ways a card's page has of following a theme: the system's own colors, and colors of its own per scheme. The top
   half is the page's background, the bottom half its text color. */
const HALVES = '<div style="height:50vh"></div><div style="height:50vh;background:currentColor"></div>';
const CARDS: Record<string, string> = {
  'system-colors': `<style>:root{color-scheme:light dark}body{margin:0}</style>${HALVES}`,
  'own-colors': `<style>body{margin:0;background:#fff;color:#222}@media(prefers-color-scheme:dark){body{background:#222;color:#eee}}</style>${HALVES}`,
};

/** 'light' when the card reads dark on light, 'dark' the other way round, else the two brightnesses. */
async function look(page: Cdp, name: string): Promise<string> {
  const box = await page.eval<{ x: number; y: number; width: number; height: number } | null>(`(() => {
    const f = [...document.querySelectorAll('#panel iframe.boardview')].find((e) => e.title === '${name}'); if (!f) return null;
    f.scrollIntoView({ block: 'center' }); const r = f.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height };
  })()`);
  if (!box) return 'no card';
  const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } }) as { data: string };
  const [back, text] = await page.eval<number[]>(`(async () => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob('${shot.data}'), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d'); g.drawImage(bmp, 0, 0);
    return [0.25, 0.75].map((h) => g.getImageData(Math.round(bmp.width / 2), Math.round(bmp.height * h), 1, 1).data[1]);
  })()`);
  return back > 200 && text < 60 ? 'light' : back < 60 && text > 200 ? 'dark' : `background ${back}, text ${text}`;
}

test('a card follows the theme picked in the App, live, and the computer on "system"', { skip, timeout: 120_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { before: (home) => {
    for (const [name, html] of Object.entries(CARDS)) {
      const dir = path.join(home, '.aios', 'boards', name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`);
    }
  } });
  try {
    const page = await app.page();
    await waitFor('the page and its cards', () => page.eval<boolean>(`window.__workbenchOk === true && document.querySelectorAll('#panel iframe.boardview').length === 2`).catch(() => false), 60_000);
    /** Pick a theme the way Settings does, and wait for each card to look like it. */
    const pick = async (pref: string, want: string): Promise<void> => {
      await page.eval(`window.glassShell.setSetting('theme', '${pref}').then(() => { THEME_PREF = '${pref}'; THEME = resolveTheme(THEME_PREF); applyTheme(THEME); return 0; })`);
      for (const name of Object.keys(CARDS)) {
        let last = '';
        await waitFor(`${name} to be ${want}`, async () => (last = await look(page, name)) === want, 10_000).catch((e: Error) => { throw new Error(`theme "${pref}": ${e.message}; it was ${last}`); });
      }
    };
    await pick('light', 'light');
    await pick('dark', 'dark');
    await pick('light', 'light');
    await pick('system', await page.eval<string>(`matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'`));
    page.close();
  } finally { await app.stop(); }
});
