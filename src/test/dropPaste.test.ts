/**
 * #292: what a drop types into a session, run for real out of renderer/app.js.
 *
 * Two narrowings. A drag that carries only text/plain (a selection from a browser or another app) is not a path: the
 * drop zone refuses it and droppedPaths never reads it. And a dropped path reaches the pty as a paste, through the
 * terminal's own term.paste(), which xterm wraps in ESC[200~ … ESC[201~ when the program has turned bracketed paste on.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp, what: string): string => {
  const m = re.exec(app);
  assert.ok(m, `could not find ${what} in renderer/app.js — did it get renamed?`);
  return m![0];
};
const FN = {
  dropPathsInto: grab(/^function dropPathsInto\(id, p, paths\) \{[\s\S]*?\n\}/m, 'dropPathsInto'),
  droppedPaths: grab(/^function droppedPaths\(ev\) \{[\s\S]*?\n\}/m, 'droppedPaths'),
  attachDropZone: grab(/^function attachDropZone\(elm, onPath, opts = \{\}\) \{[\s\S]*?\n\}/m, 'attachDropZone'),
  fileUrlToPath: grab(/^function fileUrlToPath\(u\) \{[\s\S]*?\n\}/m, 'fileUrlToPath'),
};

type DT = { types: string[]; data?: Record<string, string>; files?: { name: string }[] };
const dataTransfer = (d: DT) => ({ types: d.types, files: d.files ?? [], getData: (k: string) => d.data?.[k] ?? '', dropEffect: '' });

/** droppedPaths with a pathForFile that resolves only the names given. */
function droppedPaths(resolve: (f: { name: string }) => string) {
  return new Function('window', 'IS_WIN', `${FN.fileUrlToPath}\n${FN.droppedPaths}\nreturn droppedPaths;`)(
    { glassShell: { pathForFile: resolve } }, false) as (ev: unknown) => string[];
}

/** A drop zone on a fake element: returns a dragover that reports whether the zone accepted. */
function dropZone() {
  const on: Record<string, (ev: unknown) => void> = {};
  const elm = { addEventListener: (k: string, f: (ev: unknown) => void) => { on[k] = f; }, classList: { add() {}, remove() {} } };
  new Function('clearDragging', 'droppedPaths', 'draggedIsDir', `${FN.attachDropZone}\nreturn attachDropZone;`)(
    () => {}, () => [], () => false)(elm, () => {});
  return (types: string[]) => { let took = false; on.dragover({ dataTransfer: dataTransfer({ types }), preventDefault: () => { took = true; } }); return took; };
}

test('the drop zone refuses a text/plain-only drag, and takes a file drag that also carries text/plain', () => {
  const over = dropZone();
  assert.equal(over(['text/plain']), false, 'a text selection from a browser is not a path');
  assert.equal(over(['Files', 'text/plain']), true, 'a Finder or Explorer drag');
  assert.equal(over(['application/x-aios-path', 'text/plain']), true, "one of the App's own rows");
  assert.equal(over(['text/uri-list']), true, 'a URI list, as before');
  assert.equal(over(['application/x-aios-tab', 'text/plain']), false, 'a tab being reordered, as before');
});

test('droppedPaths reads text/plain only beside a file', () => {
  const none = droppedPaths(() => '');
  const ev = (d: DT) => ({ dataTransfer: dataTransfer(d) });
  assert.deepEqual([...none(ev({ types: ['text/plain'], data: { 'text/plain': 'rm -rf ~' } }))], [], 'bare text: nothing');
  assert.deepEqual([...none(ev({ types: ['Files', 'text/plain'], files: [{ name: 'a b.txt' }], data: { 'text/plain': 'file:///Users/op/a%20b.txt' } }))],
    ['/Users/op/a b.txt'], 'a file whose path the OS did not give: its file URL');
  const real = droppedPaths((f) => `/Users/op/${f.name}`);
  assert.deepEqual([...real(ev({ types: ['Files', 'text/plain'], files: [{ name: 'c.txt' }], data: { 'text/plain': 'file:///elsewhere' } }))],
    ['/Users/op/c.txt'], 'the File list first, as before');
});

test('a dropped path goes through the terminal\'s paste, not straight to the pty', () => {
  const typed: string[] = []; const pasted: string[] = []; const drafts: string[] = [];
  const drop = new Function('chatSkinInsertPaths', 'noteOperatorKeys', 'window', 'xQuote', 'untypable', `${FN.dropPathsInto}\nreturn dropPathsInto;`)(
    () => {}, (_p: unknown, k: string) => drafts.push(k), { glassShell: { ptyWrite: (_id: string, s: string) => typed.push(s) } },
    (x: string) => `'${x}'`, (...xs: string[]) => xs.some((x) => /[\u0000-\u001f\u007f-\u009f]/.test(x))) as (id: string, p: unknown, paths: string[]) => void;
  drop('a', { view: 'term', term: { paste: (s: string) => pasted.push(s) } }, ['/tmp/a b', '/tmp/c']);
  assert.deepEqual(pasted, ["'/tmp/a b' '/tmp/c' "], 'pasted, so xterm brackets it when the program asked for it');
  assert.deepEqual(typed, [], 'never written to the pty as keys');
  assert.deepEqual(drafts, ['drop'], 'still a draft (#81)');
  drop('a', { view: 'term', term: { paste: (s: string) => pasted.push(s) } }, ['/tmp/a\nb']);
  assert.equal(pasted.length, 1, 'a control character is still refused (0.18.0)');
});
