import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

/* aios-app#280: with the window not in front every animation is paused, and an entrance paused at its first frame is an
   empty box. So a new row or nudge plays its entrance only in front of someone. */
const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp): string => { const m = re.exec(app); assert.ok(m, String(re)); return m[0]; };

class Node { cls = new Set<string>(); offsetWidth = 1; classList = { add: (c: string) => { this.cls.add(c); }, remove: (c: string) => { this.cls.delete(c); }, contains: (c: string) => this.cls.has(c), toggle: (c: string, on: boolean) => { if (on) this.cls.add(c); else this.cls.delete(c); } }; }
function page(): { document: { hidden: boolean; focused: boolean; body: Node; hasFocus(): boolean; querySelectorAll(s: string): Node[] }; nodes: Node[]; feedMark(n: Node, coll: string, key: string): void; markFocus(): void } {
  const nodes: Node[] = [];
  const document = { hidden: false, focused: true, body: new Node(), hasFocus() { return this.focused; }, querySelectorAll: (s: string) => (s === '.is-new' ? nodes.filter((n) => n.cls.has('is-new')) : []) };
  const fns = new Function('document', 'FEED', `${grab(/^const markFocus = \(\) => \{[\s\S]*?\n\};/m)}\n${grab(/^function feedMark\(node, coll, key\) \{[\s\S]*?\n\}/m)}\nreturn { feedMark, markFocus };`)(document, { seen: new Set(), primed: new Set(['nudge']) });
  return { document, nodes, ...fns };
}

test('in front, a new nudge plays its entrance, and again when it changes', () => {
  const p = page(); const n = new Node(); p.nodes.push(n); p.markFocus();
  p.feedMark(n, 'nudge', 'a');
  assert.equal(n.cls.has('is-new'), true);
  n.cls.clear(); p.feedMark(n, 'nudge', 'a');
  assert.equal(n.cls.has('is-new'), false, 'the same one is not new twice');
  p.feedMark(n, 'nudge', 'b');
  assert.equal(n.cls.has('is-new'), true);
});

test('behind another window or hidden, it is simply there, and does not play later', () => {
  for (const away of [{ focused: false, hidden: false }, { focused: true, hidden: true }]) {
    const p = page(); const n = new Node(); p.nodes.push(n);
    Object.assign(p.document, away); p.markFocus();
    n.cls.add('is-new');   // left over from an earlier entrance on the same, reused element
    p.feedMark(n, 'nudge', 'a');
    assert.equal(n.cls.has('is-new'), false, JSON.stringify(away));
    Object.assign(p.document, { focused: true, hidden: false }); p.markFocus(); p.feedMark(n, 'nudge', 'a');
    assert.equal(n.cls.has('is-new'), false, 'coming back does not replay it');
  }
});

test('an entrance under way when the window goes behind is cut short', () => {
  const p = page(); const n = new Node(); p.nodes.push(n); p.markFocus();
  p.feedMark(n, 'nudge', 'a');
  p.document.focused = false; p.markFocus();
  assert.equal(n.cls.has('is-new'), false);
});
