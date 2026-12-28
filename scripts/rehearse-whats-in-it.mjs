/**
 * The rehearsal's look at "What's in it?" (scripts/rehearse-update.mjs): a real click has to open the releases page, and nothing
 * else. The link is recorded in the App's main process instead of reaching a browser, so a rehearsal leaves no window open.
 */
export const RELEASES_URL = 'https://github.com/The-AIOS/aios-app/releases';
const PANES = '[...panes.values()].map((p) => p.name)';
const RECORD = `(() => { const s = process.mainModule.require('electron').shell; globalThis.rehearsal = { opened: [], open: s.openExternal };
  s.openExternal = async (u) => { globalThis.rehearsal.opened.push(String(u)); }; return s.openExternal !== globalThis.rehearsal.open; })()`;
const RESTORE = `process.mainModule.require('electron').shell.openExternal = globalThis.rehearsal.open; true`;

/** `page` and `main` each evaluate an expression, in the App's window and in its main process. */
export async function whatsInIt(page, main, { tries = 20, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const before = await page(PANES);
  if (await main(RECORD) !== true) return { ok: false, opened: [], why: 'the link could not be recorded, so the button was not pressed' };
  let opened = [];
  try {
    await page(`document.getElementById('updExplain').click(); true`);
    for (let i = 0; i < tries && !opened.length; i++) { await wait(250); opened = await main('globalThis.rehearsal.opened'); }
    await wait(1000);   // anything it opens besides the page
    opened = await main('globalThis.rehearsal.opened');
  } finally { await main(RESTORE); }
  const after = await page(PANES);
  return { ok: opened.length === 1 && opened[0] === RELEASES_URL && JSON.stringify(after) === JSON.stringify(before), opened, before, after };
}
