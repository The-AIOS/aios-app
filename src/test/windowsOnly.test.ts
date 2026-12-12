/**
 * The two Windows-only fixes, and the property that matters most about both:
 * **they cannot change macOS or Linux.**
 *
 * The operator's constraint was explicit — *"be careful not to break things that are already
 * working for us and linux"* — so each of these is gated at the point of use rather than trusted
 * to a comment, and this file asserts the gate rather than the intent.
 *
 * Neither can be verified from macOS. A green run here is not evidence that either WORKS; it is
 * evidence that neither can reach a platform where the behaviour is already correct.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const main = fs.readFileSync('src/main/main.ts', 'utf8');
const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
const codeOf = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').map((l) => l.split('//')[0]).join('\n');

test('A · the alternate-screen default is Windows-only, and an operator can override it', () => {
  /* WHY IT EXISTS: a session runs in the alternate screen with mouse tracking `any`, so the
     terminal holds ZERO scrollback and the wheel is encoded as an SGR mouse report for Claude to
     act on. On macOS it arrives and Claude scrolls; on Windows it does not, in every terminal.
     Turning the alternate screen off moves the output into the normal buffer, where the
     terminal's own scrollback works — the path that already works on that machine. */
  const code = codeOf(main);
  assert.match(code, /process\.platform === 'win32' && !env\.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN/,
    'gated on win32 AND on the operator not having set it');

  /* A DEFAULT, NOT A HARDCODE. This is Claude's variable, not ours — the neighbouring lines force
     OUR variables and are right to, but an operator who wants the alternate screen must keep it
     by exporting their own value. Forcing it would also fail SILENTLY the day upstream renames
     the knob, which is the worse half of the risk. */
  const forced = code.split('\n')
    .filter((l) => l.includes('CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN') && !l.includes('!env.'));
  assert.deepEqual(forced.map((l) => l.trim()), ["env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN = '1';"],
    'the only assignment must be the one inside the guard');

  /* NOT LINUX. The mechanism is ConPTY; Linux has a real pty like macOS and shows no defect.
     Changing a platform nobody measured would trade a known-good behaviour for a guess. */
  assert.doesNotMatch(code, /platform !== 'darwin'[^\n]*ALTERNATE_SCREEN/,
    'do not widen this to "everything but macOS" — Linux was never measured');
});

test('B · resolveTier finds an interpreter, and refuses by NAME when it cannot', () => {
  /* MEASURED on Windows: a request carrying a tier retired as `spawnSync bash ENOENT`, while the
     same request without the field was fulfilled. The resolver is fine; the App's Node process
     simply has no shell. `ENOENT` reads like the hook is broken and sends the operator to the
     wrong file — so the refusal has to name the missing interpreter. */
  const resolver = fs.readFileSync('src/main/resolveBash.ts', 'utf8');
  assert.match(resolver, /function resolveBash\(\): string \| null \{/, 'the resolver must exist');
  const fn = resolver.slice(resolver.indexOf('function resolveBash()'));
  const body = fn.slice(0, fn.indexOf('\n}'));

  /* MAIN LOOKS, CORE CHOOSES — asserted as the seam rather than as the steps.
     The first version of this test pinned each ordering step inside main and fired the moment the
     decision moved into src/core/bashResolve.ts, which was the right move: the spec demands the
     ordering be exercisable off-Windows ("a green CI on Linux is not evidence here"), and a
     decision that reads the filesystem itself can only be tested on the platform it happens to
     run on. The ORDER is now asserted properly, with every Windows branch, in
     src/test/bashResolve.test.ts. What belongs here is that main gathers and delegates. */
  /* #289: the synchronous lookup and the picker's asynchronous one share the gathering (pickFrom). */
  const pick = resolver.slice(resolver.indexOf('function pickFrom('));
  const pickBody = pick.slice(0, pick.indexOf('\n}'));
  const asyncFn = resolver.slice(resolver.indexOf('export function resolveBashAsync('));
  const asyncBody = asyncFn.slice(0, asyncFn.indexOf('\n}'));
  assert.match(body, /return pickFrom\(pathHit\);/, 'the sync lookup delegates');
  assert.match(asyncBody, /pickFrom\(/, 'and so does the async one');
  assert.match(pickBody, /pickBash\(process\.platform, \{/, 'the decision must come from the pure core');
  assert.match(pickBody, /shell: process\.env\.SHELL/, 'main supplies $SHELL');
  assert.match(body, /execFileSync\(windowsWhere\(process\.env\), \['bash'\]/, "main supplies Windows' own PATH lookup, by its full path");
  assert.match(asyncBody, /execFile\(windowsWhere\(process\.env\), \['bash'\]/, 'the async one asks the same, without waiting on it');
  assert.match(pickBody, /exists: \(f\) =>/, 'and injects existence, so the ordering is testable off-Windows');

  /* AND THE LOOKUP MUST NOT RUN OFF-WINDOWS. `where` does not exist on macOS or Linux, so
     probing PATH there would cost a failed subprocess on every tier-carrying request. */
  assert.match(body, /if \(process\.platform === 'win32'\) \{[\s\S]{0,200}execFileSync\(windowsWhere\(/,
    'the PATH probe is Windows-only — `where` is not a command elsewhere');
  assert.match(asyncBody, /if \(process\.platform !== 'win32'\) return Promise\.resolve\(pickFrom\(undefined\)\);[\s\S]{0,160}execFile\(windowsWhere\(/,
    'the async PATH probe is Windows-only too');

  /* NEVER DEFAULT A MODEL. A loud dead letter beats a silent wrong model — that is the whole
     value of the four contract branches, and defaulting on failure would spend it. */
  assert.doesNotMatch(body, /return 'sh'|claude-|--model/, 'no model, no shell substitute, on failure');
  const call = bus.slice(bus.indexOf('const bash = resolveBash();'));
  const guard = call.slice(0, call.indexOf('try {'));
  assert.match(guard, /no bash interpreter found/, 'the refusal names what is missing');
  assert.match(guard, /\$SHELL/, 'and says where it looked, so the operator can fix it');

  /* THE FOUR CONTRACT BRANCHES SURVIVE — they are the value in that function, not the interpreter.
     Empty-at-exit-0 is a real answer (inherit the default) and must never become --model "". */
  /* Since #230 the answers are read in core/tierResolve (pure; workerModel.test.ts runs every branch):
     empty at exit 0 asks the script what the launcher starts, and without that answer passes NO flag. */
  const core = fs.readFileSync('src/core/tierResolve.ts', 'utf8');
  assert.match(bus, /return resolveTierWith\(tier, \(args\) =>/, 'main hands the script\'s answers to the core');
  assert.match(core, /if \(launch\.status !== 0\) \{\s*\n\s*return \{ note:/, 'no answer to the second question passes NO flag');
  assert.match(bus, /is missing — run \/aios:update/, 'an absent hook still refuses and says how to get it');
  assert.match(core, /rejected \(exit \$\{plain\.status\}\)/, 'a non-zero exit still quotes the script');

  /* The interpreter is used, not merely computed — the shape of a fix that looks done and is not. */
  assert.match(bus, /execFileSync\(bash, \[hook, \.\.\.args\]/, 'the resolved interpreter must be the one invoked');
  assert.doesNotMatch(codeOf(bus), /execFileSync\('bash', \[hook/, 'the bare word must be gone from the call');
});

test('a session on Windows is told the terminal draws Unicode, so the chat view can read its prompt', () => {
  /* node-pty ignores `name` on Windows, so without this an app opened from the Start menu gives Claude
     Code no TERM, its prompt reads `>`, and every chat-view check that looks for `❯` fails. */
  const code = codeOf(main);
  assert.match(code, /process\.platform === 'win32' && !env\.TERM\)/, 'gated on win32 AND on no TERM already set');
  assert.match(code, /env\.TERM = 'xterm-256color';/);
  assert.equal(code.split('\n').filter((l) => /env\.TERM = /.test(l)).length, 1, 'set in one place only');
  const inTermEnv = code.slice(code.indexOf('function termEnv('), code.indexOf('function defaultShell('));
  assert.ok(inTermEnv.includes("env.TERM = 'xterm-256color'"), 'in termEnv, the chokepoint every app terminal goes through');
});
