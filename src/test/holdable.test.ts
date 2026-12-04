/**
 * A note the editor cannot hold byte for byte opens read-only (RFC live-preview § 4.2): saving it would change lines the
 * operator never touched. The decision is `holdable` (src/core/holdable.ts); `fs:read` reports it and the viewer obeys it.
 * The viewer needs Electron, so its wiring is read from the source, each check paired with a negative control.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { holdable } from '../core/holdable';

const bytes = (s: string) => Buffer.from(s, 'utf8');

test('CRLF throughout, LF throughout, no line break, a BOM: holdable', () => {
  for (const s of ['a\r\nb\r\n', 'a\nb\n', 'no line break', '﻿a\nb\n', '']) {
    assert.deepEqual(holdable(bytes(s)), { ok: true }, JSON.stringify(s));
  }
});

test('mixed CRLF and LF is not holdable', () => {
  assert.deepEqual(holdable(bytes('a\r\nb\n')), { ok: false, reason: 'lineEndings' });
  assert.deepEqual(holdable(bytes('a\nb\r\n')), { ok: false, reason: 'lineEndings' });
});

test('a lone CR is not holdable', () => {
  assert.deepEqual(holdable(bytes('a\rb\n')), { ok: false, reason: 'lineEndings' });
  assert.deepEqual(holdable(bytes('a\r\nb\r')), { ok: false, reason: 'lineEndings' });
});

test('bytes that don\'t survive UTF-8 are not holdable', () => {
  assert.deepEqual(holdable(Uint8Array.from([0x61, 0xff, 0x62])), { ok: false, reason: 'encoding' });
  assert.deepEqual(holdable(bytes('é ✓ 🙂')), { ok: true }, 'valid multi-byte text is fine');
});

/** The body of openViewer, so the checks below cannot be satisfied by some other function's code. */
function viewerSource(app: string): string {
  const start = app.indexOf('async function openViewer(');
  assert.ok(start >= 0, 'openViewer exists');
  const end = app.indexOf('\n/* Vault-note sanitizer.', start);
  assert.ok(end > start, 'openViewer ends where the sanitizer begins');
  return app.slice(start, end);
}
const bodyOf = (src: string, head: string, len = 900): string => {
  const i = src.indexOf(head);
  assert.ok(i >= 0, `${head} exists`);
  return src.slice(i, i + len);
};
const guardsReadOnly = (s: string) => /file\.editable === false/.test(s);

test('wiring: fs:read reports holdable, and the viewer keeps a read-only note in Reading and never writes it', () => {
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const pre = fs.readFileSync('src/preload/preload.ts', 'utf8');
  const v = viewerSource(app);

  const read = bodyOf(main, "ipcMain.handle('fs:read'", 1800);
  assert.match(read, /holdable\(/, 'fs:read asks holdable');
  assert.equal((read.match(/readFileSync\(/g) || []).length, 1, 'the file is read once');
  assert.match(read, /editable/);
  assert.match(pre, /editable\?: boolean; reason\?: 'lineEndings' \| 'encoding'/);

  const initial = bodyOf(v, 'let mode =', 200);
  const readOnlyOpensReading = (x: string) => /renderable && \(OPENNOTESIN !== 'source' \|\| file\.editable === false\)/.test(x);
  assert.ok(readOnlyOpensReading(initial), 'opens in Reading whatever the setting says, only when there is a Reading view');
  assert.equal(readOnlyOpensReading(initial.replace('renderable && ', '')), false, 'negative control: without renderable a .json would be rendered as markdown');
  assert.match(bodyOf(v, 'function applyReadOnly(', 700), /if \(ro && renderable\) mode = 'rendered'/);
  const checkbox = bodyOf(v, "box.addEventListener('click'", 300);
  assert.ok(guardsReadOnly(bodyOf(v, 'box.disabled =', 120)), 'checkboxes stay disabled');
  assert.ok(guardsReadOnly(checkbox), 'the checkbox handler checks file.editable');
  assert.ok(guardsReadOnly(bodyOf(v, 'async function saveNow(', 200)), 'saveNow checks file.editable');
  assert.ok(guardsReadOnly(bodyOf(v, 'paneObj.flushSave =', 250)), 'flushSave (the quit path) checks file.editable');
  assert.ok(guardsReadOnly(bodyOf(v, 'const setDirty =', 160)), 'a read-only note never becomes dirty, so never takes the lease');
  assert.match(v, /viewer\.readOnlyEncoding/); assert.match(v, /viewer\.readOnlyLineEndings/);

  // negative controls: the same checks against copies with the guard taken out must fail
  const without = (src: string, head: string) => src.replace(bodyOf(src, head, 250), bodyOf(src, head, 250).replace(/file\.editable === false/g, 'false'));
  assert.equal(guardsReadOnly(bodyOf(without(v, 'async function saveNow('), 'async function saveNow(', 200)), false, 'saveNow control');
  assert.equal(guardsReadOnly(bodyOf(without(v, 'paneObj.flushSave ='), 'paneObj.flushSave =', 250)), false, 'flushSave control');
});

test('wiring: a clean reload applies the fresh read\'s editable flag through the one read-only function', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const v = viewerSource(app);
  const reload = bodyOf(v, 'paneObj.onDiskMaybeChanged =', 2600);
  const calls = (s: string) => /applyReadOnly\(f\)/.test(s);
  assert.ok(calls(reload), 'the reload calls applyReadOnly with the fresh read');
  assert.ok(/applyReadOnly\(file\)/.test(v), 'so does the first paint');
  assert.equal((v.match(/function applyReadOnly\(/g) || []).length, 1, 'one function holds the presentation');
  assert.equal(calls(reload.replace(/applyReadOnly\(f\)/g, 'noop(f)')), false, 'negative control');
});

test('wiring: a read-only file with no Reading view stays in a locked editor, and a change of editability repaints', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const v = viewerSource(app);
  const ed = app.slice(app.indexOf('function buildCodeEditor('), app.indexOf('function buildCodeEditor(') + 9000);
  const passes = (x: string) => /readOnly: file\.editable === false/.test(x);
  assert.ok(passes(bodyOf(v, 'buildCodeEditor(toEditor(file.content)', 1800)), 'paint\'s source branch passes the option');
  assert.equal(passes(bodyOf(v, 'buildCodeEditor(toEditor(file.content)', 1800).replace('file.editable === false', 'false')), false, 'negative control');
  const locks = (x: string) => /if \(hooks\.readOnly\) ta\.readOnly = true/.test(x);
  assert.ok(locks(ed), 'buildCodeEditor sets readOnly on the textarea');
  assert.equal(locks(ed.replace('hooks.readOnly', 'hooks.nope')), false, 'negative control');
  for (const path of ['const onEdited = () => { if (hooks.readOnly) return;', 'if (hooks.readOnly) return;   // no Tab insert, no', 'if (!hooks.readOnly) hooks.onBlur']) {
    assert.ok(ed.includes(path), `no input, key or blur path reaches save: ${path}`);
  }
  const reload = bodyOf(v, 'paneObj.onDiskMaybeChanged =', 2800);
  const repaints = (x: string) => /editorRef && \(f\.editable !== false\) === wasEditable\) \{ editorRef\.replaceText/.test(x);
  assert.ok(repaints(reload), 'replaceText only when editability is unchanged; otherwise paint()');
  assert.equal(repaints(reload.replace('=== wasEditable', '|| true')), false, 'negative control');
});
