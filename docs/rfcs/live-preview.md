# RFC: Live Preview — edit a note while it looks rendered

- **Status:** Direction approved 2026-11-22. Updated 2026-12-04: builds on what shipped in #159 and #177, and adds § 4.5.
  Built in this repo: Live Preview as the third mode and the default for new installs, with § 3.3's day-one constructs
  and § 3.4's parity with Source; notes that can't be held byte for byte open read-only (§ 4.2); the editing lease and
  the stale-rewrite net (§ 4.5); smoke gates for never losing text and for typing speed (median ≤ 8 ms and p95 ≤ 16 ms
  per keystroke in a ~250 KB note; the 20,000-character line, a stress case, gets a 12 ms median and the same p95).
- **Scope:** AIOS App (this repo), plus one framework change in The-AIOS/aios: agents wait while the operator types
  (§ 4.5). Glass is out of scope (notes open in VS Code's own editor there).
- **Code references:** `renderer/app.js` → `openViewer` (mode switch, `paint`, `save`/`saveNow`, `askConflict`,
  `onDiskMaybeChanged`, checkbox toggle), `buildCodeEditor` (Edit mode, `replaceText`), `mapCaret`, the find-in-file
  block (`findHost`); `src/core/saveMerge.ts` (`decideSave`, `merge3`); `src/main/main.ts` → `fs:saveMerged`,
  `fs:watchFile`, `fs:read`; `src/main/menu.ts` (accelerators); Settings → *Open files in* (`openNotesIn`).

## 1. Summary

A markdown file in the App opens in one of two modes today: **Rendered** (read-only HTML; task checkboxes are the only
thing you can change) and **Edit** (raw markdown in a syntax-highlighted text box). An operator reading a daily note who
wants to change a word has to notice the ✏️ button, switch into raw markdown, find their place again, and switch back.
Obsidian solved this with a third mode, **Live Preview**: the note looks rendered, and you can type anywhere.

This RFC adds that mode, as a **third option beside the two that exist**, and makes it the default for new installs.

The data-loss fix this RFC first asked for (a save overwriting a note an agent changed on disk) shipped on its own, as
#159 (App 0.15.2) and #177 (0.16.0). Live Preview builds on that open-file model rather than adding a second one
(§ 4.1). Two pieces of safety are still to build: files that can't be held byte-for-byte open read-only (§ 4.2), and
agents wait while the operator types (§ 4.5).

**This opens a deliberate gate.** `CLAUDE.md` says *"Viewers render; Obsidian edits (editing is a later, deliberate
gate)."* Edit mode already crossed it partway; this RFC crosses it on purpose, and the PR updates that line.

## 2. Why

- Operators of this App "never open an editor" (CLAUDE.md). Rendered-by-default means the note they live in, today's
  daily note, can't be typed into without a mode change most of them won't find.
- Edits come in both sizes and the same mode must serve both: a tick or a word fixed in passing, *and* writing a long
  section or draft.
- The daily note is written concurrently: the operator in the App, plus agents (`/close-session`, the live daily-note
  ledger, spawned workers). The more time a note spends open-and-editable, the more that concurrency matters.

## 3. What the operator gets

### 3.1 Three modes

| Mode | Looks like | Typing | Notes |
|---|---|---|---|
| **Reading** (today's *Rendered*) | Fully rendered | No | Unchanged. Its checkbox toggle already saves through § 4.1. Wikilinks still open notes. |
| **Live Preview** (new) | Rendered | Yes, everywhere | The line(s) the cursor/selection is on show their raw markdown; every other line shows formatted. |
| **Source** (today's *Edit*) | Raw markdown, syntax-coloured | Yes | Unchanged in behaviour. |

- The viewer header's two-button segment becomes **three buttons**: Reading · Live Preview · Source. All three are
  visible: the App's operators don't discover hidden modes. *(Builder's call: icons vs words, and the i18n strings —
  the existing `viewer.rendered` / `viewer.edit` keys may be relabelled; add `viewer.live`. All five locales: en, es,
  pt-br, el, fr.)*
- Settings → **Open files in** gains the third choice (`openNotesIn: 'live'`). Today the value is two-valued in three
  places, and all three must change or `'live'` silently reads back as Reading: the `ShellSettings` type,
  `shellSettings()` (`src/main/aios.ts`, coerces anything but `'source'` to `'rendered'`), and the renderer's
  `OPENNOTESIN !== 'source'` check in `openViewer`. The Settings select gains the option too.
- **No ⌘E.** Obsidian's toggle is taken here (`CmdOrCtrl+E` = Toggle Explorer). A shortcut is optional; if one is
  added it must pass `menu.test.ts`'s no-duplicate-accelerator test and the renderer chord table.
- Non-markdown files are unaffected: HTML/PDF/images keep their viewers; code files keep Source only.

### 3.2 Default

- **New installs** default to Live Preview.
- **Existing installs that never chose** keep Reading — nobody's view changes under them on an update.
- **Mechanism (author's call):** `seedClaudeDefaults()` (`src/main/aios.ts`), which already treats an install as new
  when `<framework>/.glass/shell.json` is missing, writes `openNotesIn: 'live'`. The read-side fallback for a *missing*
  key stays `'rendered'`, so "missing" keeps meaning "an install from before this shipped".
- **"New" is per machine (author's call).** `.glass/` is gitignored, so an operator's second machine or a re-clone
  counts as new and gets Live Preview. Acceptable: it's a default, and the setting is one click.
- The operator who requested this sets their own setting to Live Preview; no special-casing.

### 3.3 What renders in Live Preview — day one

Must render cleanly on day one:

- headings (ATX `#`…`######`), bold, italic, strikethrough
- bullet / numbered lists, nested; **task checkboxes** — clickable, toggling `[ ]`↔`[x]` in the text
- links and **`[[wikilinks]]`** (incl. `[[target|alias]]`, `[[target#heading]]`) — clickable, opening the note exactly
  as Reading does today (`glassShell.resolveNote`); clicking must not also place the cursor in a way that edits.
  In Live Preview a plain click on an `http(s)` link (inline, `<autolink>` or bare) opens it in the browser, and a link
  with any other scheme opens nothing; Reading ignores clicks on URL links. A click with a modifier key, or on the
  cursor's own line (where the markdown shows raw), is the editor's, as on any text; so to put the cursor inside a
  link's text, click elsewhere on its line first
- inline code and fenced code blocks. Live Preview highlights a block in JavaScript, TypeScript, JSX, TSX, JSON,
  Python, CSS, HTML, YAML or shell with CodeMirror's own language packages, and shows any other as plain monospace
  text: highlight.js, which the App ships, turns a block of text into coloured HTML and cannot decorate the text
  CodeMirror holds while it is edited. Reading shows code blocks uncoloured. Source colours the note's Markdown syntax
  with highlight.js, not the language inside a block.
- tables
- **frontmatter** — shown as property chips until the cursor enters it, then raw YAML. *Author's call:* Live Preview
  shows **every** top-level property as a chip (Reading caps at 8 and drops nested YAML); a nested value shows as raw
  text inside its chip. Hiding content you can edit is worse than a busier header. Reading's chips are unchanged.

Second wave (not day one): callouts (`> [!note]`), embedded images (`![[x.png]]`, `![](x.png)`), horizontal rules,
blockquote styling beyond plain, footnotes, HTML blocks, math, setext headings (text underlined with `===` or `---`,
shown as plain text with its underline until then).

**Rule for anything not yet handled: show it as plain markdown.** Never a half-rendered or flickering state. An
unsupported construct looks exactly like Source.

### 3.4 Everything Source mode has, Live Preview has

These are working features of today's Edit mode and must not regress in either editing mode:

- autosave 700 ms after typing stops, on blur, and on ⌘S
- the uncommitted-change bars (left), the overview ruler (right, clickable), the ‹ › change stepper and ⌥↑/⌥↓
- ⌘F find in the open file, which in an editing mode places a real selection at the match. In Live Preview this must
  go through **CodeMirror's own search** (`@codemirror/search` state, driven by the App's find bar): `findHost`/`runFind`
  walk DOM text nodes, and CodeMirror only renders the visible lines, so a DOM search would miss off-screen matches.
- undo/redo through the Edit menu. Today the menu is Electron's `{ role: 'editMenu' }` (`src/main/menu.ts`), whose Undo
  is the browser's native undo — which does **not** reach CodeMirror's own history. *Author's call:* replace only the
  Undo and Redo items with custom items that ask the renderer to undo/redo in the focused CodeMirror editor, and fall
  through to the native `webContents.undo()`/`redo()` when no CodeMirror editor has focus. Terminal, chat composer and
  ordinary inputs keep exactly today's behaviour; tested both ways.
- Tab inserts indentation (two spaces today) outside a table; editor zoom

**Lists and tables, as in Obsidian (Live Preview only; Edit mode is unchanged).**

- In a list item, a task or a quote, Enter continues it: the same bullet and indentation, the next number, an
  unchecked `- [ ] ` after a task. In a loose list it adds a blank line before the new item, and it drops the spaces
  just before the caret.
- Enter on an item holding only its marker removes the marker and leaves the caret on that blank line; an empty
  nested item moves out one level instead. On an empty quote line the first Enter continues the quote, leaving `>`
  above, and the second ends it.
- Backspace right after a marker removes it; on a later item of the same list the marker turns into indentation, so
  the line continues the item above. Each further Backspace steps any indentation left back until it is gone.
- In a table, which shows raw while the caret is in it, Enter adds an empty row (`|  |  |`, the header's columns and
  pipes) below the caret's row, or below the delimiter row from the header, with the caret in its first cell. Enter
  on an empty last row removes it and ends the table; in a list item it leaves the caret at the item's indentation,
  and a second Enter leaves that line holding only spaces, which Markdown reads as blank. Tab moves to the next cell's
  text and ⇧Tab to the previous cell's; Tab in the last cell adds a row. A table inside a quote or after a list marker
  takes the quote's or the list's keys instead.
- A selection is replaced as anywhere else (Enter writes a plain line break, Tab two spaces), except one with both
  ends in the same table: that text is kept, and Enter and Tab act from the selection's end, ⇧Tab from its start,
  whichever way it was dragged.
- Shift+Enter is always a plain line break; elsewhere Enter is a line break, Backspace deletes one character and Tab
  writes two spaces. Each key is one undo step, and on a read-only note none of them writes.

## 4. Safety — the anti-goals, in priority order

The operator ranked the first four as deal-breakers, **losing text worst**. § 4.5 serves the first.

### 4.1 Never lose text (top priority; shipped, and Live Preview reuses it)

**What shipped.** #159 (App 0.15.2) and #177 (0.16.0) built the open-file model this section asked for:

- **The base.** The viewer keeps the text the note descends from on disk (`base`) beside the text on screen.
- **Each save is decided against the disk as it is now** (`fs:saveMerged`, `src/core/saveMerge.ts`). Disk unchanged:
  write mine. Disk changed and mine didn't: keep the disk. Both changed, on different lines: write the merge of both.
  Both changed the same lines: write nothing and ask the operator to keep their changes or use the version on disk.
  The version not kept is saved beside the note first, as a new `(conflict …)` file. Quitting with a conflict open
  keeps the operator's text beside the note. Saves run one at a time, and each write is atomic.
- **The open file is watched on its own** (`fs:watchFile`, through its real folder). With nothing unsaved, the new
  text is shown in place, with the caret kept (`mapCaret`) and a reading view kept at its scroll. With unsaved edits,
  the screen is left alone and the next save merges.
- **Reading's checkbox toggle** saves through the same path.
- **Line endings** are compared and merged in LF; a note that is CRLF throughout is written back in CRLF.

**What Live Preview must do:** use that model and build no other. Its editor is one more implementation of what Edit
mode's editor already gives the viewer: its text (`value()`), and `replaceText()`, which takes a new text from disk
and keeps the caret and selection on their text (§ 4.3). It saves through the same `save()` chain, conflict question
included. Every case #159 and #177 test with Edit mode on screen is tested again with Live Preview on screen (§ 6).

### 4.2 Opening never changes the file

The editor holds the markdown text; Live Preview is decoration only. **No serialisation step** (no
markdown → AST → markdown round-trip). Open + close with no keystrokes = zero bytes written. Open + type one character
+ delete it = file byte-identical (or not written). Line endings (CRLF), trailing whitespace, frontmatter formatting,
list markers and table spacing are preserved exactly.

Live Preview holds the text in LF, as Edit mode's textarea does, and main writes a note that is CRLF throughout back
in CRLF (§ 4.1).

**Files that can't be held byte-for-byte are not edited.** *Author's call*, following from "losing text worst" and
"the file changing on its own": a note **mixing** CRLF and LF (or with a lone CR) would be saved in LF
(`saveMerge.ts`), and bytes that aren't valid UTF-8 would become U+FFFD on the first save. `fs:read` checks the bytes
it reads (`holdable.ts`: mixed or lone-CR line endings, or a decode that doesn't round-trip) and reports such a file
as read-only. It is **read-only in every mode**, checkbox toggle included: a note with a Reading view opens in
Reading, with the other mode buttons off and the reason as their tooltip; a file with no Reading view (a `.txt`, a
`.json`) opens in a locked editor. A one-line notice under the header says why; the header's *Reveal* button is
there as for every file. The check runs on open **and on every clean reload**, in both directions: an outside write
that makes the note unholdable locks it, and one that makes it holdable again unlocks it. A note with unsaved
changes whose disk turns unholdable is never merged into: its next save asks the conflict question (§ 4.1), "Use
the version on disk" ends in the read-only view, and "Keep my changes" first copies the disk's bytes, unchanged,
beside the note. The same check protects Edit mode.

### 4.3 No lag, no cursor jumps

- Benchmark: a large real daily note (today's is ~25 KB, ~200 lines with long lines and tables) and a synthetic
  10× version. Typing must stay instant; no frame where the cursor visibly jumps when syntax shows/hides on the line
  you enter or leave.
- Revealing raw markdown on the active line will shift that line's width/wrap — expected, and Obsidian does the same;
  it must not move the cursor's logical position or scroll the view.
- **An outside change keeps the caret on its text.** Edit mode does this with `mapCaret`. Live Preview applies the new
  text as the smallest change, so CodeMirror maps the caret and selection through it, and keeps that change out of
  the operator's undo history.

### 4.4 No half-rendering

See § 3.3's rule. Rendering is per-construct and all-or-nothing.

### 4.5 One writer at a time: agents wait while the operator types

*Added 2026-12-04.* § 4.1's merge is the net, not the plan. The plan is that an agent doesn't write a note while the
operator is typing in it, so the two never have to be reconciled. Live Preview makes typing sessions longer, and that
is what makes the race common.

- **"Typing in it" means the note has unsaved changes in the App**, not that it is open. With autosave 700 ms after
  the last keystroke, that is a burst of typing. Today's daily note stays open all day; a lock on *open* would block
  every `/close-session` until the operator closed it.
- **The App publishes an editing lease** while a note has unsaved changes: `~/.aios/editing/<id>.json` holding
  `{ "contract": 1, "path": "<real path>", "pid": <App pid>, "until": <epoch ms> }`. `<id>` is the first 16 hex
  characters of the SHA-256 of the real path; the framework is often reached through a symlink, so the real path is
  the only key both sides agree on. On macOS and Windows the path is normalised to Unicode NFC and then lowercased
  before it is hashed (their file systems ignore case, and a name may arrive in either Unicode form); on Linux it is
  hashed unchanged. The lease is written when the note turns dirty. Each edit while it stays dirty moves `until` to
  now + 3 s, at most once a second; no timer does, so a dirty note with no edit for 3 s (its save waiting on a
  question, or failed) lets agents through, and § 4.1's merge covers what they write. The file is removed when the
  note is saved, the tab closes or the App quits. A lease whose `pid` isn't running, or whose `until` has passed, is
  void, so a crash holds an agent back for 3 s at most. The App keeps `~/.aios/editing/README.md` stamped with the
  contract number, as it does for the spawn inbox. Tests point it elsewhere with `AIOS_EDITING_DIR`.
- **Agents honour it** (a framework PR, in The-AIOS/aios):
  - a Claude Code `PreToolUse` hook on `Edit`, `MultiEdit` and `Write` refuses a write to a leased note, and tells the
    agent: *"The operator is typing in this note. Wait a few seconds, read it again, then retry."*
  - the note-append helper that `/close-session` writes through waits while a lease is live, up to 10 s, then writes
    anyway, and § 4.1's merge takes it from there.
  - **A writer that reads, changes and writes back checks the lease before it reads**, and again just before it
    writes. A rewrite that read the note before the operator's save would otherwise put the old text back after it,
    and no editor can tell that from a deliberate deletion.
- **A net for writers that don't check.** With nothing unsaved, the viewer shows an outside change in place (§ 4.1).
  One shape gets the conflict question instead: the change lands within about 3 s of the App's own save, and it takes
  back any line that save added or changed (the line is missing, or appears fewer times than the save left it), even
  when it also changed that same line itself. That is the signature of a stale rewrite. The net also guards the
  next save, while the note has unsaved edits, in two cases: it comes within 3 s of the last save, or a change landed
  within those 3 s and the screen has not taken it in since. The window counts from when the change lands, typed in or
  not; the App's own save coming back from disk is not a change, and a change a clean reload shows in place has been
  taken in. If the disk is then a stale rewrite of the last save, that save asks the same question instead of merging
  (even when the rewrite also left bytes the editor can't hold, § 4.2). A change that lands after the 3 s is merged
  by § 4.1 like any other. A quick deliberate revert (`git checkout`, a sync restore) matches it too, and costs the
  operator a click, never text.
- **What it can't stop:** Obsidian, sync clients, `git pull`, or a shell command an agent runs. They write whenever
  they like, which is why § 4.1's merge stays.
- **The other direction needs no lock.** An agent's write takes milliseconds, and the viewer takes it in without
  moving the caret (§ 4.3).
- **The lease and the net ship before Live Preview becomes the default.**

## 5. How it's built (decided)

- **CodeMirror 6** (`@codemirror/state`, `view`, `commands`, `language`, `lang-markdown` + `@lezer/markdown` GFM
  extensions for tables/tasks/strikethrough). Live Preview = the standard technique: decorations that hide markup
  outside the active line(s), replace-widgets for checkboxes/links/frontmatter chips, line/mark styling for headings,
  code, tables. Source mode can stay on the existing `buildCodeEditor` (lowest risk) or move to the same CodeMirror
  instance with decorations off — **builder's call**, but § 3.4 and § 4 must hold in both.
- **One bundling step.** The renderer is plain `<script>` tags loading UMD builds from `node_modules`; CodeMirror 6
  ships ES modules only. Add an esbuild step that emits one IIFE file (e.g. `renderer/vendor/cm-live.js`) exposing
  what `app.js` needs on a global, wired into `compile` so `start`, `test`, `smoke` and `dist` all build it.
  `verify:package` must confirm the file is in the packaged app. No framework, no TypeScript migration of `app.js`.
- **Rendering parity with Reading.** Live Preview should look like Reading (same CSS for headings, lists, code,
  tables), so switching modes doesn't feel like a different app. The wikilink resolver and checkbox semantics are
  shared, not reimplemented.
- **Checkbox toggling** in Live Preview edits the document through the editor (an ordinary transaction), so it is
  undoable and goes through the same save path — unlike Reading's regex-over-the-file toggle.
- **Theme:** both the dark and light themes (light was recently fixed for contrast; don't regress it).

## 6. Tests

- **Round-trip (§ 4.2):** a fixture set of real-shaped vault notes (frontmatter, tables, nested tasks, CRLF, trailing
  spaces, wikilinks, code fences). Open in Live Preview, close, assert zero writes; type-and-revert, assert
  byte-identical. Include the `make-vault-fixture` vault.
- **Concurrency (§ 4.1):** the cases #159 and #177 test with Edit mode on screen run again with Live Preview on
  screen: with nothing unsaved, an outside write (rename-replace, like an agent) shows in place; non-overlapping edits
  merge on save; overlapping edits get the conflict question and *no write*.
- **The caret through an outside write (§ 4.3):** one write that ticks a line above the caret and appends at the end
  leaves the caret on its text; the next keystroke lands there; Undo then undoes the operator's last edit, not the
  write.
- **Soak (§ 4.1, § 4.3):** for at least 20 s the smoke types into a note in Live Preview, at the end and in the
  middle, while a writer appends and ticks lines. Afterwards no line is lost, duplicated or fused.
- **Unsafe files (§ 4.2):** mixed-EOL and invalid-UTF-8 fixtures open read-only and are never written.
- **Lease (§ 4.5):** dirty → the lease file is there with a live `until`; saved, closed or quit → gone; refreshed at
  most once a second; a dead `pid` or a passed `until` is void. The framework's hook and helper are tested in their
  repo, against a lease file the test writes itself. The net: an outside change of the stale-rewrite shape within
  3 s of a save gets the question; the same change after 3 s, or one that keeps the save's lines, shows in place.
- **Default (§ 3.2):** a **unit** test (first-run seeding is skipped under smoke): fresh settings → `live`; settings
  without the key → `rendered`; explicit values respected; `'live'` survives `shellSettings()`.
- **Undo (§ 3.4):** menu Undo/Redo reach CodeMirror's history when it has focus, and still work natively in a terminal
  and a plain input.
- **Parity (§ 3.4):** autosave timing, ⌘S, gutter after save, find in Live Preview, menu-undo noticed.
- **Accelerators:** `menu.test.ts` passes (relevant only if a shortcut is added).
- **Performance (§ 4.3):** a scripted typing run over the large fixture, reporting frame times; a budget the builder
  proposes and records in the PR.

## 7. Out of scope

- Glass (VS Code renders notes there).
- The second-wave constructs in § 3.3.
- Collaborative/real-time multi-user editing, Obsidian plugin compatibility, a WYSIWYG toolbar.
- Changing Reading mode (beyond relabelling).

## 8. Left to the builder

Icons vs words on the three buttons and their i18n; whether Source moves to CodeMirror; the performance budget;
whether a keyboard shortcut is added and which.

## 9. Ships with

- `CLAUDE.md`: replace "Viewers render; Obsidian edits (editing is a later, deliberate gate)" with the new state.
- What's new / CHANGELOG entry (the `check:whatsnew` gate), all five locales. (That script's error message says
  "three"; fix it in passing.)
- The framework half of § 4.5, as its own PR in The-AIOS/aios. The App's lease is harmless without it: nothing reads
  the file until that PR lands.
