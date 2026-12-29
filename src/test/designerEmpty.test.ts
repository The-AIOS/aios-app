import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { catalogPlace } from '../core/designer';

/* aios-app#422: the Designer's list of the operator's own agents, skills and commands. */

test('a unit under custom/ is the operator\'s own, on Windows too, and its path has forward slashes', () => {
  const win = 'C:\\Users\\someone\\aios';
  assert.deepEqual(catalogPlace(win, win + '\\agents\\custom\\mine.md', '\\'), { path: 'agents/custom/mine.md', custom: true });
  assert.deepEqual(catalogPlace(win, win + '\\skills\\custom\\mine\\SKILL.md', '\\'), { path: 'skills/custom/mine/SKILL.md', custom: true });
  assert.deepEqual(catalogPlace(win, win + '\\agents\\aios\\sales\\scout.md', '\\'), { path: 'agents/aios/sales/scout.md', custom: false });
  assert.deepEqual(catalogPlace('/w/aios', '/w/aios/agents/custom/mine.md', '/'), { path: 'agents/custom/mine.md', custom: true });
  assert.deepEqual(catalogPlace('/w/aios', '/w/aios/agents/customers/a.md', '/'), { path: 'agents/customers/a.md', custom: false }, 'a whole folder name, not a part of one');
  assert.deepEqual(catalogPlace('/w/custom/aios', '/w/custom/aios/agents/aios/a.md', '/'), { path: 'agents/aios/a.md', custom: false }, 'only inside the framework');
});

/* The page itself, run from renderer/app.js over the few DOM parts it uses. */
const app = fs.readFileSync('renderer/app.js', 'utf8');
const src = /\nfunction openDesignerTab\(\) \{[\s\S]*?\n\}\n/.exec(app)?.[0] ?? '';
class N {
  children: N[] = []; style: Record<string, string> = {}; dataset: Record<string, string> = {}; className = ''; textContent = ''; value = ''; placeholder = ''; rows = 0;
  disabled = false; hidden = false; isConnected = true; focused = false; on: Record<string, () => unknown> = {};
  classList = { toggle: () => { /* looks */ } };
  append(...k: N[]) { this.children.push(...k); } appendChild(k: N) { this.children.push(k); return k; }
  addEventListener(e: string, f: () => unknown) { this.on[e] = f; }
  querySelector() { return new N(); } focus() { this.focused = true; }
}
type Unit = { name: string; description: string; path: string; custom: boolean };
async function page(catalog: () => { found: boolean; list: Unit[]; untagged?: string[] }) {
  assert.ok(src, 'openDesignerTab moved?');
  const all: N[] = []; const roots: Array<() => void> = []; const went: string[] = [];
  const el = (_t: string, cls = '', text = ''): N => { const n = new N(); n.className = cls; n.textContent = text; all.push(n); return n; };
  const t = (k: string, v?: Record<string, string>): string => k + (v ? ' ' + Object.values(v).join() : '');
  new Function('el', 't', 'document', 'window', 'openToolTab', 'fieldRow', 'openVaultSetting', 'listModal', 'toast', `const UNTAGGED_SHOWN = 5; ${src} openDesignerTab();`)(
    el, t, { createElement: () => el('x') }, { glassShell: { designerCatalog: async () => catalog() }, addEventListener: (_e: string, f: () => void) => roots.push(f), removeEventListener: () => { /* stub */ } },
    (_k: string, _n: string, build: (b: N) => void) => build(new N()), () => new N(), () => { went.push('vault'); }, async () => { went.push('picker'); return null; }, (m: string) => { went.push('toast ' + m); });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const by = (cls: string): N => { const n = all.find((x) => x.className === cls); assert.ok(n, cls); return n; };
  const click = async (n: N) => { await n.on.click(); await settle(); };
  const mode = (m: string) => { const n = all.find((x) => x.dataset.mode === m); assert.ok(n); return n; };
  return { untagged: by('dzabout dzuntagged'), none: by('dznone'), pick: by('vbtn dzpick'), hint: by('dzgohint'), home: by('dzhome'), went, click, mode, roots, settle };
}
const MINE: Unit = { name: 'mine', description: '', path: 'agents/custom/mine.md', custom: true };
const BUNDLED: Unit = { name: 'scout', description: '', path: 'agents/aios/sales/scout.md', custom: false };

test('no custom unit: the page says so in place and offers to create one right there', async () => {
  const p = await page(() => ({ found: true, list: [BUNDLED] }));
  assert.equal(p.none.style.display, 'none', 'creating: nothing to say');
  await p.click(p.mode('update'));
  const [why, go] = p.none.children;
  assert.deepEqual([p.none.style.display, p.pick.style.display, p.hint.textContent], ['', 'none', '']);
  assert.match(why.textContent, /^designer\.noneOfYours/);
  assert.match(go.textContent, /^designer\.create /);
  await p.click(go);
  assert.deepEqual([p.none.style.display, p.pick.style.display, p.home.style.display], ['none', 'none', ''], 'now creating');
  assert.deepEqual(p.went, [], 'no notice that goes away');
});

test('no AIOS folder: the page says that instead, offers to choose it, and follows once it is there', async () => {
  let now: { found: boolean; list: Unit[] } = { found: false, list: [] };
  const p = await page(() => now);
  await p.click(p.mode('update'));
  const [why, go] = p.none.children;
  assert.deepEqual([p.none.style.display, p.pick.style.display, why.textContent, go.textContent], ['', 'none', 'designer.noFolder', 'nextSteps.phoneGo']);
  await p.click(go);
  assert.deepEqual(p.went, ['vault']);
  now = { found: true, list: [MINE] };
  p.roots.forEach((f) => f()); await p.settle();
  assert.deepEqual([p.none.style.display, p.pick.style.display], ['none', '']);
});

test('with a custom unit the list opens as before', async () => {
  const p = await page(() => ({ found: true, list: [BUNDLED, MINE] }));
  await p.click(p.mode('update'));
  assert.deepEqual([p.none.style.display, p.pick.style.display], ['none', '']);
  await p.click(p.pick);
  assert.deepEqual(p.went, ['picker']);
});

/* aios-app#488: an agent file with no `agent` tag. */
test('an agent file left out of the list is named, with what it lacks, whether or not there are others', async () => {
  let now: { found: boolean; list: Unit[]; untagged?: string[] } = { found: true, list: [BUNDLED], untagged: ['taster.md'] };
  const p = await page(() => now);
  assert.equal(p.untagged.style.display, 'none', 'creating: nothing to say');
  await p.click(p.mode('update'));
  const [why, go] = p.none.children;
  assert.deepEqual([p.untagged.style.display, p.untagged.textContent], ['', 'designer.untagged taster.md']);
  assert.deepEqual([why.style.display, p.none.style.display, go.textContent.split(' ')[0]], ['none', '', 'designer.create'], 'it does not also say there is none; creating one is still offered');

  now = { found: true, list: [BUNDLED, MINE], untagged: ['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'f.md', 'g.md'] };
  await p.click(p.mode('update'));
  assert.deepEqual([p.untagged.style.display, p.pick.style.display, p.none.style.display], ['', '', 'none'], 'beside the button that opens the list');
  assert.equal(p.untagged.textContent, 'designer.untagged a.md, b.md, c.md, d.md, e.md (+2)');

  now = { found: true, list: [BUNDLED] };   // the file is gone: the words of before
  await p.click(p.mode('update'));
  assert.deepEqual([p.untagged.style.display, why.style.display, why.textContent.split(' ')[0]], ['none', '', 'designer.noneOfYours']);
});

test('the words name the files and the tag in every language', () => {
  for (const loc of ['en', 'es', 'pt-br', 'fr', 'el']) {
    const w = JSON.parse(fs.readFileSync(`src/i18n/locales/${loc}.json`, 'utf8'))['designer.untagged'];
    assert.match(w, /\{files\}.*agent.*---.*tags: \[agent\]\.$/, loc);
  }
});
