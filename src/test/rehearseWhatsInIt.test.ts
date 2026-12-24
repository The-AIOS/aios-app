/** The update rehearsal's look at "What's in it?" (#341): it passes when the button opens the releases page, and only then. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = new Function('u', 'return import(u)') as (u: string) => Promise<{ RELEASES_URL: string; whatsInIt: (page: unknown, main: unknown, o: object) => Promise<{ ok: boolean; opened: string[] }> }>;

test('#341: the rehearsal passes when "What\'s in it?" opens the releases page, and fails when it opens nothing, something else, or a session', async () => {
  const { whatsInIt, RELEASES_URL } = await load(pathToFileURL(path.resolve('scripts/rehearse-whats-in-it.mjs')).href);
  assert.ok(fs.readFileSync('renderer/app.js', 'utf8').includes(`ex.addEventListener('click', () => void window.glassShell.openExternal('${RELEASES_URL}'));`), 'the page the button opens is the one expected');
  const run = async (click: (open: (u: string) => void, panes: Map<number, { name: string }>) => void) => {
    const real: string[] = [], shell = { openExternal: async (u: string) => { real.push(u); } }, first = shell.openExternal;
    const mainGlobal = {} as Record<string, unknown>, panes = new Map([[1, { name: 'Home' }]]);
    const main = async (x: string) => new Function('process', 'globalThis', `return eval(${JSON.stringify(x)})`)({ mainModule: { require: () => ({ shell }) } }, mainGlobal) as unknown;
    const page = async (x: string) => new Function('document', 'panes', `return eval(${JSON.stringify(x)})`)({ getElementById: () => ({ click: () => click((u) => void shell.openExternal(u), panes) }) }, panes) as unknown;
    const r = await whatsInIt(page, main, { tries: 2, wait: async () => undefined });
    assert.deepEqual(real, [], 'nothing reaches a browser');
    assert.equal(shell.openExternal, first, 'put back');
    return r.ok;
  };
  assert.equal(await run((open) => open(RELEASES_URL)), true);
  assert.equal(await run(() => undefined), false, 'it opens nothing');
  assert.equal(await run((open) => open('https://example.com')), false);
  assert.equal(await run((open) => { open(RELEASES_URL); open(RELEASES_URL); }), false, 'once');
  assert.equal(await run((open, panes) => { open(RELEASES_URL); panes.set(2, { name: 'explainer' }); }), false, 'a session is not the answer any more');
});
