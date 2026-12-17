/**
 * #367: Join the community. One invite, kept in one constant, opened from the Help menu and once at the end of setup.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { COMMUNITY_URL } from '../core/community';

const ROOT = path.join(__dirname, '..', '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('the constant is the invite the README gives (the framework README carries the same line)', () => {
  const links = [...read('README.md').matchAll(/\]\((https:\/\/discord\.gg\/[A-Za-z0-9]+)\)/g)].map((m) => m[1]);
  assert.ok(links.length >= 1, 'the README links the community');
  for (const l of links) assert.equal(l, COMMUNITY_URL);
});

test('the invite is written in one place in the App\'s code', () => {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'test' && e.name !== 'vendor') walk(rel); continue; }
      if (!/\.(ts|js|html|json)$/.test(e.name)) continue;
      if (/discord\.(gg|com\/invite)\//.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) hits.push(rel);
    }
  };
  walk('src'); walk('renderer');
  assert.deepEqual(hits, [path.join('src', 'core', 'community.ts')]);
});

test('the Help menu and the Next steps button both open the constant, and the renderer names no URL', () => {
  assert.match(read('src/main/menu.ts'), /\{ label: t\('menu\.community'\), click: \(\) => open\(COMMUNITY_URL\) \}/);
  assert.match(read('src/main/main.ts'), /ipcMain\.handle\('shell:openCommunity', \(\) => \{ void shell\.openExternal\(COMMUNITY_URL\); return true; \}\);/);
  assert.match(read('src/preload/preload.ts'), /openCommunity: \(\): Promise<boolean> => ipcRenderer\.invoke\('shell:openCommunity'\)/);
  const app = read('renderer/app.js');
  const fn = /function openNextStepsTab\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(fn, /btn\(cActs, t\('nextSteps\.communityGo'\), \(\) => void window\.glassShell\.openCommunity\(\)\);/);
});

test('setup names it once, as the last section of Next steps, and nowhere else opens it by itself', () => {
  const app = read('renderer/app.js');
  const fn = /function openNextStepsTab\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  const sections = [...fn.matchAll(/section\('[^']*', t\('nextSteps\.([a-zA-Z]+)Title'\)/g)].map((m) => m[1]);
  assert.equal(sections[sections.length - 1], 'community', 'the last section');
  assert.equal(sections.filter((s) => s === 'community').length, 1, 'once');
  assert.equal([...app.matchAll(/openCommunity\(/g)].length, 1, 'one button, no automatic open');
});

test('every locale has the item, the section and the button', () => {
  for (const loc of fs.readdirSync(path.join(ROOT, 'src', 'i18n', 'locales')).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(read(path.join('src', 'i18n', 'locales', loc))) as Record<string, string>;
    for (const k of ['menu.community', 'nextSteps.communityTitle', 'nextSteps.communityBody', 'nextSteps.communityGo']) assert.ok(d[k], `${loc} ${k}`);
  }
});
