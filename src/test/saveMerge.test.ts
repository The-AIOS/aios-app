/**
 * #159: saving a note can erase what an agent just wrote to it. The viewer now saves against the disk as it is NOW
 * (src/core/saveMerge.ts, the fs:saveMerged handler in main, and save() in openViewer). Each behaviour check is paired with
 * a negative control: the same check against a deliberately broken version must fail, or the check proves nothing.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';
import { merge3, decideSave, decideSaveOnDisk, isStaleRewrite, type SaveDecision } from '../core/saveMerge';
import { holdable } from '../core/holdable';

const note = ['# 2026-11-13', '', '## Today', '- [ ] ship 0.15.2', '', '## Agents can handle', '- 🤖 ingest', ''].join('\n');

/** The incident: an agent appends a section while the operator edits another line. Both must survive the save. */
function agentLineSurvives(decide: (base: string, mine: string, disk: string | null) => SaveDecision): boolean {
  const mine = note.replace('- [ ] ship 0.15.2', '- [x] ship 0.15.2');
  const disk = note + '\n## Session — 18:42\n<!-- close-session -->\n';
  const d = decide(note, mine, disk);
  return 'write' in d && d.write.includes('## Session — 18:42') && d.write.includes('- [x] ship 0.15.2');
}

test('an agent\'s section survives the operator\'s save, and so does the operator\'s edit (the #159 incident)', () => {
  assert.ok(agentLineSurvives(decideSave), 'the real decision keeps both');
  const naive = (_b: string, m: string): SaveDecision => ({ write: m });   // the old behaviour: write my copy, whatever is on disk
  assert.equal(agentLineSurvives(naive), false, 'negative control: the old unconditional save fails this check');
});

test('unchanged disk: the editor\'s text is written as is', () => {
  assert.deepEqual(decideSave(note, note + 'x', note), { write: note + 'x' });
  assert.deepEqual(decideSave(note, 'gone?', null), { write: 'gone?' }, 'a missing file is written, as before');
});

test('only the disk changed: the disk is kept (nothing of mine to write over it)', () => {
  const disk = note + 'agent line\n';
  assert.deepEqual(decideSave(note, note, disk), { write: disk });
});

test('both changed the same line: a conflict, nothing to write', () => {
  const mine = note.replace('ship 0.15.2', 'ship 0.15.2 today');
  const disk = note.replace('ship 0.15.2', 'ship 0.15.2 tomorrow');
  assert.deepEqual(decideSave(note, mine, disk), { conflict: true });
  const deleted = note.replace('- [ ] ship 0.15.2\n', '');
  assert.deepEqual(decideSave(note, mine, deleted), { conflict: true }, 'an edit against a deletion of the same line also asks');
});

test('both made the identical change: applied once, no conflict', () => {
  const both = note.replace('- [ ]', '- [x]');
  assert.deepEqual(merge3(note, both, both), { ok: true, text: both });
  const mine = both.replace('# 2026-11-13', '# Friday');
  const r = merge3(note, mine, both + 'tail\n');
  assert.ok(r.ok && r.text === mine + 'tail\n', 'the shared change once, plus each side\'s own');
});

test('both inserted at the same point: both kept, the disk\'s lines first', () => {
  const mine = note + 'my new line';
  const disk = note + 'agent line\n';
  const r = merge3(note, mine, disk);
  assert.ok(r.ok, 'no question for two insertions');
  assert.ok(r.ok && r.text.indexOf('agent line') < r.text.indexOf('my new line') && r.text.includes('my new line'));
});

test('line endings: compared in LF, written back CRLF only when the note is CRLF throughout (review #6, second pass #4)', () => {
  const crlf = note.split('\n').join('\r\n');
  const editor = note.replace('# 2026-11-13', '# Friday');                   // the textarea speaks LF
  const d1 = decideSave(crlf, editor, crlf + 'appended\r\n');
  assert.ok('write' in d1 && d1.write === editor.split('\n').join('\r\n') + 'appended\r\n', 'a CRLF note stays CRLF, and an LF editor text is no conflict');
  const mixed = 'a\r\nb\nc\r\n';
  assert.deepEqual(decideSave(mixed, 'a\nB\nc\n', mixed), { write: 'a\nB\nc\n' }, 'a mixed note is saved in LF, as the editor always did');
  const d2 = decideSave(crlf, editor, note + 'x\n');                         // an agent rewrote it as LF
  assert.ok('write' in d2 && !d2.write.includes('\r'), 'the disk is LF now: so is what is written');
});

test('notes too different to diff cheaply ask instead of guessing', () => {
  const big = (k: string) => Array.from({ length: 2500 }, (_, i) => `${k}${i}`).join('\n');
  const base = big('a');
  assert.deepEqual(decideSave(base, big('b'), big('c')), { conflict: true });
});

/* The wiring: main decides before it writes, and the viewer's save goes through it. */
const main = fs.readFileSync('src/main/main.ts', 'utf8');
const app = fs.readFileSync('renderer/app.js', 'utf8');
const handlerOf = (src: string, ch: string) => src.slice(src.indexOf(`ipcMain.handle('${ch}'`), src.indexOf('\n});\n', src.indexOf(`ipcMain.handle('${ch}'`)));
const viewerSave = (src: string) => src.slice(src.indexOf('async function saveNow('), src.indexOf('\n  }\n', src.indexOf('async function saveNow(')));
const ask = (src: string) => src.slice(src.indexOf('async function askConflict('), src.indexOf('\n  }\n', src.indexOf('async function askConflict(')));

function guarded(name: string, src: string, check: (s: string) => boolean, breakIt: (s: string) => string): void {
  test(name, () => {
    assert.ok(check(src), `${name}: the check does not hold on the real source`);
    const broken = breakIt(src);
    assert.notEqual(broken, src, `${name}: the negative control changed nothing`);
    assert.equal(check(broken), false, `${name}: the check still passes on a broken copy — it proves nothing`);
  });
}

guarded('main reads the disk and decides BEFORE writing; a conflict writes nothing', main,
  (s) => { const h = handlerOf(s, 'fs:saveMerged'); const read = h.indexOf('readFileSync(abs'), dec = h.indexOf('decideSaveOnDisk(base, mine, bytes'), conf = h.indexOf("if ('conflict' in d) return"), write = h.indexOf('writeFileSync(tmp'); return read > 0 && read < dec && dec < conf && conf < write; },
  (s) => s.replace("if ('conflict' in d) return { ok: false, conflict: true, stale: 'stale' in d, disk, copy: keepOnConflict === true ? writeConflictCopy(abs, mine) : null };", ''));

guarded('only the smoke holds a save in flight, and only before the disk is read: from the read to the write nothing waits', main,
  (s) => { const h = handlerOf(s, 'fs:saveMerged'); const hold = h.indexOf('if (SMOKE && smokeSaveHold) await smokeSaveHold('), read = h.indexOf('readFileSync(abs'); return hold > 0 && hold < read && (h.match(/\bawait\b/g) ?? []).length === 1; },
  (s) => s.replace('if (SMOKE && smokeSaveHold) await smokeSaveHold(', 'if (smokeSaveHold) await smokeSaveHold('));

guarded('the viewer saves through fs:saveMerged with its base, never with a plain write to the note', app,
  (s) => { const v = viewerSave(s); return /fsSaveMerged\(file\.path, base, content, prefer(, undefined, recent)?\)/.test(v) && !/fsWrite\(/.test(v) && !/fsWrite\(/.test(ask(s)); },
  (s) => s.replace('window.glassShell.fsSaveMerged(file.path, base, content, prefer, undefined, recent)', 'window.glassShell.fsWrite(file.path, content)'));

guarded('a conflict copy is a NEW file: created exclusively, never over an existing one, and never deleted by the App (second pass #1)', main,
  (s) => { const h = s.slice(s.indexOf('function writeConflictCopy('), s.indexOf('\n}\n', s.indexOf('function writeConflictCopy('))); return /writeFileSync\(target, content, \{ flag: 'wx' \}\)/.test(h) && /code !== 'EEXIST'/.test(h) && !/unlinkSync|rmSync|removeSideCopy/.test(s.slice(s.indexOf("ipcMain.handle('fs:saveMerged'"), s.indexOf("ipcMain.handle('fs:writeConflictCopy'") + 2000)); },
  (s) => s.replace("fs.writeFileSync(target, content, { flag: 'wx' })", 'fs.writeFileSync(target, content)'));

guarded('"keep mine": main copies the disk\'s version beside the note in the same step, before writing, and a failed copy writes nothing (third pass #5)', main,
  (s) => { const h = handlerOf(s, 'fs:saveMerged'); const cp = h.indexOf('copy = writeConflictCopy(abs, bytes);'), stop = h.indexOf('if (!copy) return { ok: false };'), write = h.indexOf('writeFileSync(tmp'); return cp > 0 && cp < stop && stop < write; },
  (s) => s.replace("    if (!copy) return { ok: false };   // no copy, no decision: nothing is overwritten\n", ''));

guarded('"use the disk": the operator\'s text is copied beside the note before the screen takes the disk\'s version', app,
  (s) => { const a = ask(s); const cp = a.indexOf('fsWriteConflictCopy(file.path, shownNow())'), gate = a.indexOf('if (!copy) {'), take = a.indexOf('showDiskRead(f)'); return cp > 0 && cp < gate && gate < take; },
  (s) => s.replace("      if (!copy) { toast(t('viewer.saveFailed', { name })); return; }   // nothing decided; the tab stays unsaved and is saved on close\n", ''));

guarded('the conflict question never answers itself: another dialog taking over means "ask again later", and it waits for open dialogs (third pass #3)', app,
  (s) => { const c = s.slice(s.indexOf('function choiceModal('), s.indexOf('function choiceModal(') + 700); const a = ask(s); return /claimModal\(wrap, \(\) => done\(null\)\);/.test(c) && /while \(pick === null\)/.test(a) && /while \(document\.querySelector\('\.modal-wrap'\)\)/.test(a); },
  (s) => s.replace('const safe = choices[choices.length - 1].key;\n    claimModal(wrap, () => done(null));', 'const safe = choices[choices.length - 1].key;\n    claimModal(wrap, () => done(safe));'));

test('"keep mine" on a note too big to diff writes mine instead of asking forever (third pass #1)', () => {
  const big = (k: string) => Array.from({ length: 2500 }, (_, i) => `${k}${i}`).join('\n');
  assert.deepEqual(decideSave(big('a'), big('b'), big('c')), { conflict: true }, 'without a choice: ask');
  assert.deepEqual(decideSave(big('a'), big('b'), big('c'), 'mine'), { write: big('b') }, 'with "keep mine": mine (the disk is in the copy)');
});

guarded('every mode paints from the text on screen, so switching Rendered/Edit never drops an unsaved edit (review #1, #3)', app,
  (s) => /buildCodeEditor\(toEditor\(file\.content\)/.test(s) && /onInput: \(v\) => \{ file\.content = v;/.test(s),
  (s) => s.replace('onInput: (v) => { file.content = v;', 'onInput: (v) => {'));

const flushOf = (src: string) => src.slice(src.indexOf('paneObj.flushSave = (quitting) => {'), src.indexOf('\n  };\n', src.indexOf('paneObj.flushSave = (quitting) => {')));
guarded('closing the tab or quitting saves an unsaved note, timer or not, and a quit sends it outside the queue (third pass #2, #4)', app,
  (s) => { const f = flushOf(s); return /if \(!saveTimer && !paneObj\.dirty\) return;/.test(f) && /else void window\.glassShell\.fsSaveMerged\(file\.path, base, shownNow\(\)(, undefined, true(, staleRecent\(lastSave, Date\.now\(\)\))?)?\)/.test(f)
    && /if \(p\.flushSave\) p\.flushSave\(\);/.test(s.slice(s.indexOf('function closePane('), s.indexOf('function closePane(') + 400)) && /p\.flushSave\(true\)/.test(s); },
  (s) => s.replace('if (!saveTimer && !paneObj.dirty) return;', 'if (!saveTimer) return;'));

const POST_READ_GATE = "if (!f || typeof f.content !== 'string' || paneObj.dirty || paneObj.asking || !editable) return;";
guarded('an open note that changed on disk reloads only when nothing is unsaved and no question is open', app,
  (s) => { const b = s.slice(s.indexOf('paneObj.onDiskMaybeChanged = async () => {')); const gate = b.indexOf(POST_READ_GATE); return gate > b.indexOf('await window.glassShell.fsRead(') && gate < b.indexOf('showDiskRead(f)') && /p\.onDiskMaybeChanged\(\)/.test(s); },
  (s) => s.replace(POST_READ_GATE, "if (!f || typeof f.content !== 'string' || !editable) return;"));

test('a checkbox ticked in Rendered mode is counted on the text on screen and saves through the same path', () => {
  const box = app.slice(app.indexOf('// live task checkboxes'), app.indexOf('wrap.appendChild(md);', app.indexOf('// live task checkboxes')));
  assert.match(box, /const updated = file\.content\.replace\(/);
  assert.match(box, /file\.content = updated; setDirty\(true\); paint\(\);\s*void save\(updated\);/);
  assert.doesNotMatch(box, /fsWrite\(/);
});

test('"Keep my changes": mine win on the clashing lines, the agent\'s other changes stay (review #4)', () => {
  const mine = note.replace('ship 0.15.2', 'ship 0.15.2 MINE');
  const disk = note.replace('ship 0.15.2', 'ship 0.15.2 THEIRS') + 'agent appended\n';
  assert.deepEqual(decideSave(note, mine, disk), { conflict: true }, 'without a choice, it asks');
  const d = decideSave(note, mine, disk, 'mine');
  assert.ok('write' in d && d.write.includes('ship 0.15.2 MINE') && !d.write.includes('THEIRS') && d.write.includes('agent appended'));
  assert.ok(!agentLineSurvives((b, m) => ({ write: m })), 'negative control: a plain overwrite drops the agent\'s lines');
});

test('both inserted at one point and one holds the other: the shared lines are written once (review #7, second pass #7)', () => {
  assert.deepEqual(merge3('x\n', 'x\nfoo\nbar\n', 'x\nfoo\n'), { ok: true, text: 'x\nfoo\nbar\n' }, 'typed below the agent\'s line');
  assert.deepEqual(merge3('a\nz\n', 'a\nmine\nfoo\nz\n', 'a\nfoo\nz\n'), { ok: true, text: 'a\nmine\nfoo\nz\n' }, 'typed ABOVE the agent\'s line');
  assert.deepEqual(merge3('x\n', 'x\nfoo\n', 'x\nfoo\nbar\n'), { ok: true, text: 'x\nfoo\nbar\n' });
  assert.deepEqual(merge3('x\n', 'x\nmine\n', 'x\nagent\n'), { ok: true, text: 'x\nagent\nmine\n' }, 'unrelated insertions: both, the disk\'s first');
});

/* The caret, when an agent's write is merged into the open note (review #5): mapCaret, run from the real source. */
const caretFn = (src: string) => new Function(src.slice(src.indexOf('function mapCaret('), src.indexOf('\nfunction buildCodeEditor(')) + '\nreturn mapCaret;')() as (o: string, n: string, p: number) => number;
guarded('the caret stays on the operator\'s line when an agent changes text above AND below it in one write', app,
  (s) => {
    const mapCaret = caretFn(s);
    const old = '- [ ] task a\n- [ ] task b\nmy line here\nend\n';
    const neu = '- [x] task a done\n- [ ] task b\nmy line here\nend\n## Session\nagent wrote\n';
    const pos = old.indexOf('my line here') + 7;   // after "my line"
    const to = mapCaret(old, neu, pos);
    return neu.slice(to - 7, to) === 'my line' && mapCaret(old, neu, 3) === 3 && mapCaret('a\nb\n', 'a\nb\nc\n', 3) === 3;
  },
  (s) => s.replace("  else {\n    const hit = N.indexOf(O[line], pre);\n    to = hit >= 0 && hit < N.length - suf ? hit : pre;\n  }", '  else to = line + (N.length - O.length);'));

guarded('quitting into a conflict keeps the operator\'s text beside the note: nobody is there to answer (fourth review)', main + '\n' + app,
  (s) => /if \('conflict' in d\) return \{ ok: false, conflict: true, stale: 'stale' in d, disk, copy: keepOnConflict === true \? writeConflictCopy\(abs, mine\) : null \};/.test(s)
    && /fsSaveMerged\(file\.path, base, shownNow\(\), undefined, true, staleRecent\(lastSave, Date\.now\(\)\)\)/.test(s),
  (s) => s.replace('fsSaveMerged(file.path, base, shownNow(), undefined, true, staleRecent(lastSave, Date.now()))', 'fsSaveMerged(file.path, base, shownNow())'));


/* The stale-rewrite net (live-preview § 4.5): a writer that read the note before the save and wrote it back right after. */
test('a rewrite from before the save, with its own change elsewhere, is stale', () => {
  assert.equal(isStaleRewrite('a\nb\n', 'a\nb\nmine\n', 'a\nB\n'), true);
});
test('a pure revert of the save is stale', () => {
  assert.equal(isStaleRewrite('a\n', 'a\nmine\n', 'a\n'), true);
});
test('a change that keeps the save\'s lines is not stale', () => {
  assert.equal(isStaleRewrite('a\nb\n', 'a\nb\nmine\n', 'a\nB\nmine\n'), false);
});
test('a rewrite of the very line the save changed is stale too: once the save landed, the ordinary question never asks', () => {
  const before = 'A\nB\nC', saved = 'A\nB!\nC', disk = 'A\nB?\nC';
  assert.equal(isStaleRewrite(before, saved, disk), true);
  assert.equal(isStaleRewrite(before + '\n', saved + '\n', disk + '\n'), true, 'with a final newline');
  assert.equal(isStaleRewrite('a\n', 'a2\n', 'a3\n'), true);
  /* Why the net must catch it: with the saved text as base, the ordinary decision takes the rewrite as a plain edit. */
  assert.deepEqual(decideSave(saved, saved, disk), { write: disk }, 'without the net the saved line is silently replaced');
});
test('the save\'s own echo is never stale, nor is a later write that keeps the save\'s line', () => {
  assert.equal(isStaleRewrite('A\nB\nC\n', 'A\nB!\nC\n', 'A\nB!\nC\n'), false);
  assert.equal(isStaleRewrite('A\nB\nC\n', 'A\nB!\nC\n', 'A\nB!\nC\nagent\n'), false);
});
test('"keep my changes" after a same-line stale rewrite keeps the operator\'s line', () => {
  const d = decideSave('A\nB\nC\n', 'A\nB!\nC\n', 'A\nB?\nC\n', 'mine');   // the viewer asks from the pre-save text, prefer mine
  assert.deepEqual(d, { write: 'A\nB!\nC\n' });
});
test('a same-line stale rewrite under unsaved edits asks instead of merging the writer\'s line over the save', () => {
  const recent = { before: 'A\nB\nC\n', after: 'A\nB!\nC\n' };
  const mine = 'TOP\nA\nB!\nC\n', disk = 'A\nB?\nC\n';
  assert.deepEqual(decideSave(recent.after, mine, disk, undefined, recent), { conflict: true, stale: true });
  assert.deepEqual(decideSave(recent.after, mine, disk), { write: 'TOP\nA\nB?\nC\n' }, 'negative control: without recent the save\'s line is lost');
  assert.deepEqual(decideSave(recent.before, mine, disk, 'mine'), { write: mine }, '"keep mine" from the pre-save base keeps both of the operator\'s edits');
});
test('CRLF on disk compares in LF', () => {
  assert.equal(isStaleRewrite('a\nb\n', 'a\nb\nmine\n', 'a\r\nB\r\n'), true);
});
test('a blank or repeated line the save added is not hidden by lines the disk already has (set membership missed it)', () => {
  assert.equal(isStaleRewrite('- [ ] x\n\nnotes\n', '- [ ] x\n\nnotes\n- [ ] x\n', '- [ ] x\n\nNOTES\n'), true);
});
test('"keep my changes" after the net merges both: mine and the writer\'s own change', () => {
  const d = decideSave('a\nb\n', 'a\nb\nmine\n', 'a\nB\n', 'mine');
  assert.ok('write' in d && d.write.includes('mine') && d.write.includes('B'), JSON.stringify(d));
});
test('with the disk the save merged onto as ancestor, "keep mine" keeps the agent\'s line once, mine and the rewrite\'s own', () => {
  const base = 'a\n', X = 'x\n', D0 = base + X, saved = base + X + 'M\n';   // the save merged an agent's X; the agent then rewrites from D0 and appends Y
  const stale = D0 + 'Y\n';
  assert.equal(isStaleRewrite(D0, saved, stale), true);
  const d = decideSave(D0, saved, stale, 'mine');
  assert.ok('write' in d);
  const w = (d as { write: string }).write;
  assert.equal(w.split('\n').filter((l) => l === 'x').length, 1, w);
  assert.ok(w.includes('M') && w.includes('Y'), w);
  const wrong = decideSave(base, saved, stale, 'mine') as { write: string };
  assert.equal(wrong.write.split('\n').filter((l) => l === 'x').length, 2, 'negative control: the editor base as ancestor duplicates the line');
});

/* The net's wiring, scoped to onDiskMaybeChanged's own body. */
const diskBody = (s: string): string => { const i = s.indexOf('paneObj.onDiskMaybeChanged = async'); return s.slice(i, s.indexOf('\n  };', i)); };
guarded('stale-rewrite wiring: the window is checked before the IPC, then dirty/asking are re-checked after the await, then staleBody is asked', app,
  (s) => {
    const b = diskBody(s);
    const win = b.indexOf('Date.now() - ls.at <= STALE_WINDOW_MS'), ipc = b.indexOf('fsIsStaleRewrite('), re = b.indexOf('if (paneObj.dirty || paneObj.asking || lastSave !== ls)'), ask = b.indexOf("askConflict('viewer.conflict.staleBody')"), reload = b.indexOf('showDiskRead(f)');
    return win > 0 && win < ipc && ipc < re && re < ask && ask < reload && /lastSave = null;/.test(b);
  },
  (s) => s.replace('if (paneObj.dirty || paneObj.asking || lastSave !== ls) return;', ''));
guarded('stale-rewrite wiring: lastSave records the disk the save merged onto, captured from the result', app,
  (s) => /lastSave = \{ at: Date\.now\(\), before: typedSince && r\.merged \? before : typeof r\.disk === 'string' \? r\.disk : before,/.test(s) && s.indexOf('const before = base;') < s.indexOf('fsSaveMerged(file.path, base, content, prefer, undefined, recent)'),
  (s) => s.replace(": typeof r.disk === 'string' ? r.disk : before", ': before'));
guarded('fs:saveMerged returns the disk it merged onto', main, (s) => /return \{ ok: true, content: d\.write, merged: d\.write !== mine, copy, disk \}/.test(s),
  (s) => s.replace('copy, disk };', 'copy };'));
guarded('"Use the version on disk" clears lastSave; askConflict takes the body key', app,
  (s) => /lastSave = null; setDirty\(false\);\n\s+showDiskRead\(f\);/.test(s) && /async function askConflict\(bodyKey = 'viewer\.conflict\.body'\)/.test(s) && s.includes('t(bodyKey)'),
  (s) => s.replace('lastSave = null; setDirty(false);', 'setDirty(false);'));
test('every locale has viewer.conflict.staleBody', () => {
  for (const l of ['en', 'es', 'pt-br', 'el', 'fr']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8'));
    assert.ok(typeof j['viewer.conflict.staleBody'] === 'string' && j['viewer.conflict.staleBody'].length > 20, l);
  }
});

/* The net also guards a save made right after the last one (the note has unsaved edits). */
const recentSave = { before: 'a\nb\n', after: 'a\nb\nmine\n' };
test('a stale rewrite under unsaved edits is a conflict, not a merge', () => {
  assert.deepEqual(decideSave('a\nb\nmine\n', 'a\nb\nmine\nmore\n', 'a\nB\n', undefined, recentSave), { conflict: true, stale: true });
});
test('without recent it merges as before', () => {
  assert.deepEqual(decideSave('a\nb\nmine\n', 'a\nb\nmine\nmore\n', 'a\nB\n'), { write: 'a\nB\nmore\n' });
});
test('an ordinary write under unsaved edits still merges', () => {
  const d = decideSave('a\nb\nmine\n', 'a\nb\nmine\nmore\n', 'a\nb\nmine\nagent\n', undefined, recentSave);
  assert.ok('write' in d && d.write.includes('agent') && d.write.includes('mine') && d.write.includes('more'), JSON.stringify(d));
});
test('recent is ignored when the disk still equals the base, and when prefer is given', () => {
  assert.deepEqual(decideSave('a\nb\nmine\n', 'a\nb\nmine\nmore\n', 'a\nb\nmine\n', undefined, recentSave), { write: 'a\nb\nmine\nmore\n' });
  const d = decideSave('a\nb\n', 'a\nb\nmine\nmore\n', 'a\nB\n', 'mine', recentSave);
  assert.ok('write' in d, 'prefer wins over the net');
});
test('keep mine after a stale conflict keeps everything', () => {
  const d = decideSave('a\nb\n', 'a\nb\nmine\nmore\n', 'a\nB\n', 'mine');
  assert.ok('write' in d && d.write.includes('B') && d.write.includes('mine') && d.write.includes('more'), JSON.stringify(d));
});
guarded('stale-under-edits wiring: saveNow sends recent only inside 3000 ms and never with prefer; stale is handled from the captured lastSave', app,
  (s) => {
    const b = viewerSave(s);
    const cap = b.indexOf('const ls = lastSave;'), rec = b.indexOf('recent'), ipc = b.indexOf('fsSaveMerged(file.path, base, content, prefer, undefined, recent)'), st = b.indexOf('r.stale');
    return cap > 0 && cap < rec && rec < ipc && ipc < st && /const recent = prefer \? undefined : staleRecent\(ls, Date\.now\(\)\);/.test(b)
      && /base = ls\.before; lastSave = null; setDirty\(true\); void askConflict\('viewer\.conflict\.staleBody'\)/.test(b);
  },
  (s) => s.replace('const recent = prefer ? undefined : staleRecent(ls, Date.now());', 'const recent = staleRecent(ls, Date.now());'));
guarded('stale-under-edits wiring: flushSave passes recent when quitting', app,
  (s) => /fsSaveMerged\(file\.path, base, shownNow\(\), undefined, true, staleRecent\(lastSave, Date\.now\(\)\)\)/.test(s),
  (s) => s.replace(', undefined, true, staleRecent(lastSave, Date.now()))', ', undefined, true)'));
guarded('main and preload pass recent through; a stale conflict says so', main,
  (s) => { const h = handlerOf(s, 'fs:saveMerged'); return /keepOnConflict\?: unknown, recent\?: unknown/.test(h) && /decideSaveOnDisk\(base, mine, bytes, keepMine \? 'mine' : undefined, rec\)/.test(h) && /stale: 'stale' in d/.test(h); },
  (s) => s.replace("keepMine ? 'mine' : undefined, rec)", "keepMine ? 'mine' : undefined)"));
guarded('preload forwards recent', fs.readFileSync('src/preload/preload.ts', 'utf8'),
  (s) => /fsSaveMerged: \(p: string, base: string, mine: string, prefer\?: 'mine', keepOnConflict\?: boolean, recent\?:[^)]*\)/.test(s) && s.includes("prefer, keepOnConflict, recent)"),
  (s) => s.replace("prefer, keepOnConflict, recent)", "prefer, keepOnConflict)"));

/* The window counts from when the change lands: a change seen while the note is dirty marks lastSave, and staleRecent honours it. */
const staleRecentFn = (src: string) => new Function(src.slice(src.indexOf('const STALE_WINDOW_MS'), src.indexOf('const SEEN_AFTER_MS')) + '\nreturn staleRecent;')() as (ls: unknown, now: number) => unknown;
test('staleRecent: fresh or marked saves carry recent, an old unmarked one does not', () => {
  const f = staleRecentFn(app);
  const ls = { at: 1000, before: 'a\n', after: 'a\nb\n' };
  assert.deepEqual(f(ls, 3000), { before: 'a\n', after: 'a\nb\n' });
  assert.equal(f(ls, 4500), undefined, 'unmarked at 3500 ms');
  assert.deepEqual(f({ ...ls, landed: true }, 4500), { before: 'a\n', after: 'a\nb\n' }, 'marked at 3500 ms');
  assert.equal(f(null, 1), undefined);
});
guarded('staleRecent is the one place the window is applied, and a negative control drops the mark', app,
  (s) => /ls\.landed \|\| now - ls\.at <= STALE_WINDOW_MS/.test(s) && !/<= 3000 \? \{ before/.test(s),
  (s) => s.replace('ls.landed || ', ''));
const dirtyEarly = (s: string): string => { const b = diskBody(s); return b.slice(0, b.indexOf('const f = await')); };
const EARLY_GATE = 'if (!marked && (paneObj.dirty || paneObj.asking || !editable)) return;';
guarded('outside the window, a change under unsaved edits or an open question returns at once, with no IPC', app,
  (s) => { const e = dirtyEarly(s); return e.includes(EARLY_GATE) && /const marked = lastSave && Date\.now\(\) - lastSave\.at <= STALE_WINDOW_MS \? lastSave : null;/.test(e) && !/glassShell/.test(e); },
  (s) => s.replace(EARLY_GATE, ''));
/* The window counts from landing on the clean path too: typing during either read returns early, so the mark is set first,
   and the read's verdict comes before any return. The negative control is the shape that missed it: a mark set only when the
   note was already dirty on entry. */
const markFirst = (s: string): string => s.replace('    if (marked) marked.landed = true;\n    ' + EARLY_GATE, '    if (paneObj.dirty || paneObj.asking || !editable) { if (marked) marked.landed = true; return; }')
  .replace("    if (marked && f && typeof f.content === 'string') marked.landed = f.content !== base && f.content !== marked.after;\n", '');
guarded('onDiskMaybeChanged marks lastSave before the dirty check and before any await, and the read decides it before any return', app,
  (s) => { const b = diskBody(s); const mark = b.indexOf('marked.landed = true;'), gate = b.indexOf(EARLY_GATE), read = b.indexOf('await window.glassShell.fsRead('), verdict = b.indexOf('marked.landed = f.content !== base && f.content !== marked.after;'); return mark > 0 && mark < gate && gate < read && read < verdict && verdict < b.indexOf(POST_READ_GATE); },
  markFirst);
/* Run the real onDiskMaybeChanged with the operator typing during one of its reads; the save must end up marked. */
async function typedDuringRead(src: string, during: 'read' | 'stale'): Promise<unknown> {
  const make = new Function('paneObj', 'window', 'file', 'STALE_WINDOW_MS', 'editable', 'showDiskRead', 'setDirty', 'askConflict', 'init',
    `let lastSave = init; let base = file.content;\n${diskBody(src)}\n  };\nreturn { run: paneObj.onDiskMaybeChanged, last: () => lastSave };`);
  const paneObj: { dirty: boolean; asking: boolean } = { dirty: false, asking: false };
  const glassShell = {
    fsRead: async () => { if (during === 'read') paneObj.dirty = true; return { content: 'a\nB\n', editable: true }; },
    fsIsStaleRewrite: async () => { if (during === 'stale') paneObj.dirty = true; return false; },
  };
  const none = () => { throw new Error('the screen is the operator\'s: nothing may be shown or asked'); };
  const h = make(paneObj, { glassShell }, { content: 'a\nb\nmine\n' }, 3000, true, none, none, none, { at: Date.now(), before: 'a\nb\n', after: 'a\nb\nmine\n' });
  await h.run();
  return (h.last() as { landed?: boolean } | null)?.landed;
}
test('typing during either read of a clean reload still marks the last save, so the next save carries the net', async () => {
  assert.equal(await typedDuringRead(app, 'read'), true, 'typed during the disk read');
  assert.equal(await typedDuringRead(app, 'stale'), true, 'typed during the stale-rewrite check');
  const broken = markFirst(app);
  assert.notEqual(broken, app, 'the negative control changed nothing');
  assert.equal(await typedDuringRead(broken, 'read'), undefined, 'negative control: marking only on the dirty branch misses it');
  assert.equal(await typedDuringRead(broken, 'stale'), undefined, 'negative control: marking only on the dirty branch misses it');
});
guarded('saveNow without a window check on recent is caught, and the stale branch uses the captured ls', app,
  (s) => { const b = viewerSave(s); return /staleRecent\(ls, Date\.now\(\)\)/.test(b) && /r\.conflict && r\.stale && ls\) \{ base = ls\.before;/.test(b) && !/base = lastSave\.before/.test(b); },
  (s) => s.replace('base = ls.before; lastSave = null; setDirty(true); void askConflict(\'viewer.conflict.staleBody\')', 'base = lastSave.before; lastSave = null; setDirty(true); void askConflict(\'viewer.conflict.staleBody\')'));
guarded('typed-since save that merged an outside write records the sent base as lastSave.before', app,
  (s) => /typedSince && r\.merged \? before :/.test(viewerSave(s)),
  (s) => s.replace('typedSince && r.merged ? before : ', ''));
test('keep mine after a typed-since merge keeps the merged outside write', () => {
  const d = decideSave('a\nb\n', 'a\nb\nmine\nmore\n', 'a\nB\nX\n', 'mine');
  assert.ok('write' in d && d.write.includes('X') && d.write.includes('mine') && d.write.includes('more'), JSON.stringify(d));
});
test('merge3 doubles a line when the rewrite changed the line after the insertion too (comment is accurate)', () => {
  const r = merge3('a\nb\nc\nd\n', 'a\nb\nmine\nc\nd\n', 'a\nb\nmine\nC\nd\n');
  assert.ok(r.ok && r.text.split('mine').length === 3, JSON.stringify(r));
});

/* A dirty note whose disk turns unholdable (bytes that are not UTF-8, mixed line endings) asks instead of merging over it. */
const NOT_UTF8 = Buffer.concat([Buffer.from('# Note\n\nline\n', 'utf8'), Buffer.from([0xff, 0xfe, 0x41]), Buffer.from(' agent\n', 'utf8')]);
test('a disk with bytes that are not UTF-8 is a conflict, not a merge that writes U+FFFD over them', () => {
  const base = '# Note\n\nline\n', mine = '# Note\n\nline mine\n';
  assert.deepEqual(decideSaveOnDisk(base, mine, NOT_UTF8).decision, { conflict: true });
  const naive = decideSave(base, mine, NOT_UTF8.toString('utf8'));
  assert.ok('write' in naive && naive.write.includes('\uFFFD'), 'negative control: merging the decoded text writes U+FFFD');
  const kept = decideSaveOnDisk(base, mine, NOT_UTF8, 'mine').decision;
  assert.ok('write' in kept && kept.write.includes('line mine'), '"keep my changes" is the operator\'s choice, and it writes');
  assert.deepEqual(decideSaveOnDisk(base, mine, Buffer.from('a\r\nb\n')).decision, { conflict: true }, 'mixed line endings ask too');
  const fine = Buffer.from(base + 'agent\n');
  assert.deepEqual(decideSaveOnDisk(base, mine, fine), { decision: decideSave(base, mine, base + 'agent\n'), disk: base + 'agent\n' }, 'a holdable disk decides as before');
  assert.deepEqual(decideSaveOnDisk(base, mine, null), { decision: { write: mine }, disk: null });
  assert.equal(decideSaveOnDisk(base, mine, Buffer.from('\uFEFF' + base)).disk, '\uFEFF' + base, 'a BOM stays in the text, as fs:read keeps it');
});

/* The handler itself, run from main's source on real files (its own module needs Electron). */
function saveMergedFrom(src: string): (...a: unknown[]) => Promise<Record<string, unknown>> {
  const from = (needle: string, end: string) => { const i = src.indexOf(needle); return src.slice(i, src.indexOf(end, i) + end.length); };
  const code = from('function writeConflictCopy(', '\n}\n') + from("ipcMain.handle('fs:saveMerged'", '\n});\n');
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  let handler: ((...a: unknown[]) => Promise<Record<string, unknown>>) | null = null;
  const ipcMain = { handle: (_ch: string, f: typeof handler) => { handler = f; } };
  new Function('ipcMain', 'fs', 'path', 'resolveIn', 'SMOKE', 'smokeSaveHold', 'decideSaveOnDisk', 'holdable', js)(ipcMain, fs, path, (p: string) => p, false, null, decideSaveOnDisk, holdable);
  return (...a) => handler!(null, ...a);
}
function unheldNote(): { dir: string; abs: string; base: string; mine: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unheld-'));
  const abs = path.join(dir, 'note.md');
  fs.writeFileSync(abs, NOT_UTF8);   // the editor read '# Note\n\nline\n'; an outside writer then appended bytes that are not UTF-8
  return { dir, abs, base: '# Note\n\nline\n', mine: '# Note\n\nline mine\n' };
}
const others = (dir: string) => fs.readdirSync(dir).filter((f) => f !== 'note.md');
test('fs:saveMerged: an unholdable disk under unsaved edits is asked about and left byte for byte', async () => {
  const save = saveMergedFrom(main);
  const n = unheldNote();
  const r = await save(n.abs, n.base, n.mine);
  assert.equal(r.ok, false); assert.equal(r.conflict, true); assert.equal(r.stale, false);
  assert.ok(fs.readFileSync(n.abs).equals(NOT_UTF8), 'the note is left as it was, byte for byte');
  assert.deepEqual(others(n.dir), [], 'nothing is written beside it before the operator answers');
  const q = unheldNote();
  const quit = await save(q.abs, q.base, q.mine, undefined, true);
  assert.ok(fs.readFileSync(q.abs).equals(NOT_UTF8), 'quitting: the note stays as it is');
  assert.equal(fs.readFileSync(String(quit.copy), 'utf8'), q.mine, 'quitting: the operator\'s text is kept beside it');
});
test('fs:saveMerged: "keep my changes" on an unholdable disk copies the disk byte for byte, then writes', async () => {
  const run = async (src: string) => {
    const n = unheldNote();
    const r = await save(src)(n.abs, n.base, n.mine, 'mine');
    return { r, n, copy: fs.readFileSync(String(r.copy)) };
  };
  const save = (src: string) => saveMergedFrom(src);
  const { r, n, copy } = await run(main);
  assert.equal(r.ok, true);
  assert.ok(copy.equals(NOT_UTF8), 'the copy holds the disk\'s exact bytes');
  assert.ok(fs.readFileSync(n.abs, 'utf8').includes('line mine'));
  const broken = main.replace('copy = writeConflictCopy(abs, bytes);', 'copy = writeConflictCopy(abs, disk as string);');
  assert.notEqual(broken, main, 'the negative control changed nothing');
  assert.equal((await run(broken)).copy.equals(NOT_UTF8), false, 'negative control: a copy from the decoded text loses the bytes');
});

/* A stale rewrite that is also unholdable is still flagged stale: the renderer asks from the text before the save, so "Keep my
   changes" keeps the line the rewrite took back. */
test('a stale rewrite with mixed line endings is still stale, and "keep my changes" keeps the saved line', () => {
  const before = 'A\nB\nC\n', saved = 'A\nB!\nC\n', mine = 'TOP\nA\nB!\nC\n', recent = { before, after: saved };
  const mixed = Buffer.from('A\r\nB\nC\n');
  assert.deepEqual(decideSaveOnDisk(saved, mine, mixed, undefined, recent).decision, { conflict: true, stale: true });
  assert.deepEqual(decideSaveOnDisk(saved, mine, Buffer.from('A\nB\nC\n'), undefined, recent).decision, { conflict: true, stale: true }, 'as the holdable rewrite is');
  assert.deepEqual(decideSaveOnDisk(saved, mine, mixed, undefined).decision, { conflict: true }, 'without recent: the plain question');
  assert.deepEqual(decideSaveOnDisk(saved, mine, Buffer.from('A\r\nB!\nC\nagent\n'), undefined, recent).decision, { conflict: true }, 'unholdable but keeping the saved line: the plain question');
  assert.deepEqual(decideSaveOnDisk(before, mine, mixed, 'mine').decision, { write: mine }, '"keep my changes" from the pre-save base keeps B!');
  assert.deepEqual(decideSaveOnDisk(saved, mine, mixed, 'mine').decision, { write: 'TOP\nA\nB\nC\n' }, 'negative control: from the post-save base it loses B!');
});
test('fs:saveMerged end to end: a stale, unholdable rewrite asks as stale, and "keep my changes" writes the saved line back', async () => {
  const save = saveMergedFrom(main);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-unheld-'));
  const abs = path.join(dir, 'note.md');
  const before = 'A\nB\nC\n', saved = 'A\nB!\nC\n', mine = 'TOP\nA\nB!\nC\n';
  const rewrite = Buffer.from('A\r\nB\nC\n');
  fs.writeFileSync(abs, rewrite);   // the writer read the note before the save and wrote it back, with mixed endings
  const asked = await save(abs, saved, mine, undefined, undefined, { before, after: saved });
  assert.equal(asked.conflict, true); assert.equal(asked.stale, true, 'the renderer gets the stale question, so it asks from the pre-save base');
  assert.ok(fs.readFileSync(abs).equals(rewrite), 'nothing written before the answer');
  const kept = await save(abs, before, mine, 'mine');   // the renderer's "keep my changes": base = ls.before
  assert.equal(kept.ok, true);
  assert.equal(fs.readFileSync(abs, 'utf8'), mine, 'the note holds the saved line and the typing');
  assert.ok(fs.readFileSync(String(kept.copy)).equals(rewrite), 'the rewrite is kept beside it, byte for byte');
});

/* The mark is the RFC's 3 s bound for dirty saves: only a change that lands within 3 s of the save, and that the screen has
   not taken in, lets a later save carry the net. Run from the real source: onDiskMaybeChanged, staleRecent and the
   decision, with a clock the test sets and a showDiskRead that takes the disk in as the real one does. */
function watched(src: string, base: string, lastSave: { at: number; before: string; after: string }) {
  const clock = { now: lastSave.at };
  const pane = { dirty: false, asking: false };
  let disk = base;
  const asked: unknown[] = [];
  const glassShell = { fsRead: async () => ({ content: disk, editable: true }), fsIsStaleRewrite: async (b: string, a: string, d: string) => isStaleRewrite(b, a, d) };
  const window = src.slice(src.indexOf('const STALE_WINDOW_MS'), src.indexOf('const SEEN_AFTER_MS'));
  const h = new Function('Date', 'paneObj', 'window', 'file', 'editable', 'setDirty', 'askConflict', 'init',
    `${window}\nlet lastSave = init.lastSave; let base = init.base;\nfunction showDiskRead(f) { base = file.content = f.content; }\n${diskBody(src)}\n  };\n`
    + 'return { run: paneObj.onDiskMaybeChanged, recent: () => staleRecent(lastSave, Date.now()), base: () => base };')(
    { now: () => clock.now }, pane, { glassShell }, { content: base }, true, (on: boolean) => { pane.dirty = on; }, (k: unknown) => { asked.push(k); },
    { base, lastSave: { ...lastSave } });
  /** The disk changes at `t` (an agent, or the save's own write coming back) and the watcher calls the viewer. */
  const write = async (t: number, text: string) => { clock.now = t; disk = text; await h.run(); };
  /** The operator's next save at `t`: what it decides against the disk now. */
  const save = (t: number, mine: string) => { clock.now = t; return decideSave(h.base(), mine, disk, undefined, h.recent()); };
  return { pane, write, save, asked, base: h.base };
}
const S0 = '# d\n', S1 = '# d\n- [ ] call\n', S2 = '# d\n- [x] call\n';
const saved = () => ({ at: 1000, before: S0, after: S1 });
test('a change taken in by a clean reload no longer lets a later dirty save carry the net', async () => {
  const w = watched(app, S1, saved());
  await w.write(1300, S1);   // the save's own write coming back
  await w.write(10_000, S2);   // later, an agent ticks the box; nothing unsaved, so the screen takes it in
  assert.equal(w.base(), S2);
  w.pane.dirty = true;   // the operator types
  await w.write(20_000, S2 + '## Session\n');   // a writer that ignores the lease appends
  assert.deepEqual(w.save(21_000, S2 + 'typing\n'), { write: S2 + '## Session\ntyping\n' }, 'both kept, no question');
  assert.deepEqual(w.asked, []);
});
test('the save\'s own write coming back is no change, whether the note is clean or being typed in', async () => {
  for (const typing of [false, true]) {
    const w = watched(app, S1, saved());
    if (typing) w.pane.dirty = true;   // typing again before the save's write came back
    await w.write(1300, S1);
    w.pane.dirty = true;
    await w.write(20_000, S2);   // long after the window, an agent ticks the saved line
    assert.deepEqual(w.save(21_000, S1 + 'typing\n'), { write: S2 + 'typing\n' }, `typing=${typing}: merged as any later change is`);
  }
});
test('a stale rewrite that lands inside the window while the note is being typed in still makes the later save ask', async () => {
  const w = watched(app, S1, saved());
  w.pane.dirty = true;
  await w.write(1300, S1);   // the save's own write coming back
  await w.write(2500, S0);   // a writer puts back its copy from before the save, inside the window
  assert.deepEqual(w.save(30_000, S1 + 'typing\n'), { conflict: true, stale: true }, 'the save, long after the window, still asks');
  const late = watched(app, S1, saved());
  late.pane.dirty = true;
  await late.write(1300, S1);
  await late.write(5000, S0);   // the same rewrite after the window: § 4.5's merge takes it, as the RFC says
  assert.ok('write' in late.save(30_000, S1 + 'typing\n'));
});
