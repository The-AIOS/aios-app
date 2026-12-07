/**
 * The terminal renderer an install opens with (#306), run for real out of renderer/app.js.
 *
 * saveLayout() stores termRenderer with EVERY layout change, so installs that moved a divider
 * before the default flipped to 'dom' saved 'webgl' without anyone choosing it, and the old read
 * (`layoutState.termRenderer === 'webgl' ? 'webgl' : 'dom'`) kept them on it. These tests load a
 * saved `shellLayout` through the shipped read, setTermRenderer() and saveLayout(), not a copy,
 * and a control runs the old read on the same fixture to show the harness tells them apart.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp, what: string) => {
  const m = re.exec(app);
  assert.ok(m, `could not find ${what} in renderer/app.js — did it get renamed?`);
  return m![0];
};
const READ = [
  grab(/^function readTermRenderer\(saved\) \{[\s\S]*?\n\}/m, 'readTermRenderer'),
  grab(/^let termRenderer = .*$/m, 'the termRenderer read'),
  grab(/^let termRendererChosen = .*$/m, 'the termRendererChosen read'),
].join('\n');
const SET = grab(/^function setTermRenderer\(v\) \{[\s\S]*?\n\}/m, 'setTermRenderer');
const SAVE = grab(/^function saveLayout\(\) \{[\s\S]*?\n\}/m, 'saveLayout');

type Session = { renderer: () => string; set: (v: string) => void; save: () => void; stored: () => any };

/** One App launch against a localStorage holding `saved` as shellLayout. `read` swaps the load
 *  line for the control. */
function launch(saved: object | null, read = READ): Session {
  const store = new Map<string, string>();
  if (saved) store.set('shellLayout', JSON.stringify(saved));
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  const body = `
    const layoutState = (() => { try { return JSON.parse(localStorage.getItem('shellLayout') || '{}'); } catch { return {}; } })();
    const preset = 'Facing', split = 0.5, xw = 240, pw = 320, th = 200, xOn = false, lastPanelPreset = 'Facing', pOn = false;
    const termPos = 'below', edZoom = 1, zones = { main: { frac: 0.6 }, term: { frac: 0.4 } };
    const liveTerms = () => [], attachRenderer = () => {};
    ${read}
    ${SET}
    ${SAVE}
    return { renderer: () => termRenderer, set: setTermRenderer, save: saveLayout };`;
  const s = new Function('localStorage', body)(localStorage);
  return { ...s, stored: () => JSON.parse(store.get('shellLayout') || '{}') };
}

test('a saved "webgl" with no choice mark (the old default) opens in Compatibility', () => {
  assert.equal(launch({ preset: 'Facing', termRenderer: 'webgl' }).renderer(), 'dom');
});

test('control: the old read keeps that same install on GPU, so the test above can fail', () => {
  const OLD = "let termRenderer = layoutState.termRenderer === 'webgl' ? 'webgl' : 'dom';\nlet termRendererChosen = false;";
  assert.equal(launch({ preset: 'Facing', termRenderer: 'webgl' }, OLD).renderer(), 'webgl');
});

test('a layout change after that load saves "dom", still without the mark', () => {
  const s = launch({ termRenderer: 'webgl' });
  s.save();
  assert.equal(s.stored().termRenderer, 'dom');
  assert.notEqual(s.stored().termRendererChosen, true);
});

test('choosing GPU in Settings marks it, and it survives the next launch', () => {
  const s = launch({ termRenderer: 'webgl' });
  s.set('webgl');
  assert.equal(s.stored().termRendererChosen, true);
  assert.equal(launch(s.stored()).renderer(), 'webgl');
});

test('a chosen GPU stays chosen through later layout changes', () => {
  const s = launch({ termRenderer: 'webgl', termRendererChosen: true });
  assert.equal(s.renderer(), 'webgl');
  s.save();
  assert.deepEqual([s.stored().termRenderer, s.stored().termRendererChosen], ['webgl', true]);
});

test('choosing Compatibility is a choice too; no saved layout opens in Compatibility', () => {
  const s = launch(null);
  assert.equal(s.renderer(), 'dom');
  s.set('dom');
  assert.deepEqual([s.stored().termRenderer, s.stored().termRendererChosen], ['dom', true]);
});

test('only setTermRenderer sets the mark', () => {
  assert.equal(app.match(/termRendererChosen = true/g)?.length, 1);
  assert.match(SET, /termRendererChosen = true;/);
});

test('Settings lists Compatibility first and recommends it, in every locale', () => {
  assert.match(app, /\[\[t\('renderer\.dom'\), 'dom'\], \[t\('renderer\.gpu'\), 'webgl'\]\]/);
  for (const l of ['en', 'es', 'pt-br', 'el', 'fr']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8'));
    const rec = { en: 'recommended', es: 'recomendado', 'pt-br': 'recomendado', el: 'προτείνεται', fr: 'recommandé' }[l]!;
    assert.ok(j['renderer.dom'].includes(`(${rec})`), `${l}: renderer.dom does not recommend Compatibility`);
    assert.ok(!j['renderer.gpu'].includes('('), `${l}: renderer.gpu still carries a recommendation`);
  }
});
