import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { attachCommand, parseProcRows, tmuxHost, tmuxTarget } from '../core/liveHolder';

/* aios-app#299: a session that already runs outside the App is gone to, never started a second time. */

const table = (server: string): string => `
    1     0 /sbin/init
  900     1 ${server}
  910   900 /bin/bash -lc _claude_with_respawn demo
  920   910 claude --remote-control --name demo
  930     1 /usr/bin/gnome-terminal
  940   930 claude --name other
`;
test('the tmux a session runs in is found from its process, with the server it was started on', () => {
  const at = (server: string, pid = 920) => tmuxHost(pid, parseProcRows(table(server)));
  assert.deepEqual(at('tmux new-session -d -s demo claude'), { under: [920, 910], socket: [] });
  assert.deepEqual(at('/usr/bin/tmux -L work new-session -d')?.socket, ['-L', 'work']);
  assert.deepEqual(at('tmux -2uLwork new-session')?.socket, ['-L', 'work']);
  assert.deepEqual(at('tmux -f /x/tmux.conf -S /tmp/s new -d')?.socket, ['-S', '/tmp/s']);
  assert.deepEqual(at('tmux new-session -s x -L not-a-socket')?.socket, [], 'only the flags before tmux\'s command');
  assert.equal(at('tmux new-session', 940), null, 'another terminal');
  assert.equal(at('/usr/bin/tmuxinator start'), null);
  assert.equal(at('tmux new-session', 7), null, 'no such process');
  assert.equal(tmuxHost(5, [{ pid: 5, ppid: 6, args: 'a' }, { pid: 6, ppid: 5, args: 'b' }]), null, 'a loop ends');
});

test('the pane is named by ids alone, and the line leaves the session running when the tab goes', () => {
  const host = { under: [920, 910], socket: ['-S', "/tmp/it's"] };
  assert.equal(tmuxTarget('11 $0:@0.%0\n910 $3:@2.%5\n', host), '$3:@2.%5');
  assert.equal(tmuxTarget('11 $0:@0.%0\n', host), '');
  assert.equal(tmuxTarget("910 $3:@2.%5'; rm x\n", host), '', 'anything but ids is no answer');
  assert.equal(attachCommand('$3:@2.%5', []), "exec env -u TMUX tmux attach-session -t '$3:@2.%5'");
  assert.equal(attachCommand('$3:@2.%5', host.socket), "exec env -u TMUX tmux -S '/tmp/it'\\''s' attach-session -t '$3:@2.%5'");
});

const app = fs.readFileSync('renderer/app.js', 'utf8');
const fn = (re: RegExp): string => { const m = re.exec(app); assert.ok(m, String(re)); return m[0]; };
type Holder = { name: string; pid: number; inApp: boolean; pane?: number; attach?: string };
async function reopen(h: Holder | null, opts: { panes?: Array<[number, Record<string, unknown>]>; bus?: boolean; background?: boolean } = {}) {
  const panes = new Map(opts.panes ?? []); const did: string[] = [];
  /* The real gate at the top of createPane; what follows it (the terminal itself) is a stand-in. */
  const create = fn(/async function createPane\(\{[\s\S]*?\n\}/);
  const gate = create.slice(0, create.indexOf('  /* #199: a session that started protected')) + "\n  did.push('start ' + cmd); panes.set(99, { kind: 'term', name }); return 99;\n}";
  const run = new Function('panes', 'did', 'window', 't', `const ensureRunnable = async () => { did.push('gate'); return true; }, ensurePersonalized = async () => true, persistSessions = () => {};
    const setActive = (id) => did.push('front ' + id), markActivity = (id) => did.push('mark ' + id), toast = (m) => did.push(m);
    ${fn(/const byName = \(name, id\) => \{[\s\S]*?\n\};/)}\n${fn(/async function goToHolder\([\s\S]*?\n\}/)}\n${gate}\nreturn createPane;`)(
    panes, did, { glassShell: { sessionHolder: async (cmd: string) => (/--resume /.test(cmd) ? h : null) } }, (k: string, v: { name: string; pid?: string }) => `${k} ${v.name}${v.pid ? ' ' + v.pid : ''}`) as (o: object) => Promise<number | null>;
  const id = await run({ name: 'demo', cmd: "claude --resume 'abc12345'", bus: opts.bus === true, background: opts.background === true });
  return { id, did, panes };
}
test('a session that runs already is never started again, whatever asked for it', async () => {
  const out: Holder = { name: 'demo', pid: 920, inApp: false };
  assert.deepEqual((await reopen(null)).did, ['gate', "start claude --resume 'abc12345'"], 'nobody holds it: it starts, through the setup gates');
  assert.deepEqual((await reopen(out)).did, ['session.heldOutside demo 920']);
  const tmux = await reopen({ ...out, attach: 'attach-line' });
  assert.deepEqual([tmux.did, tmux.id, tmux.panes.get(99)?.attached], [['start attach-line', 'session.openedTmux demo'], 99, 920]);
  assert.deepEqual((await reopen({ ...out, attach: 'attach-line' }, { panes: [[4, { kind: 'term', name: 'demo', attached: 920 }]] })).did, ['front 4'], 'the tab that already shows it');
  assert.deepEqual((await reopen({ ...out, attach: 'attach-line' }, { bus: true })).did, ['session.heldOutside demo 920'], 'a bus request is not typed into a tmux');
  assert.deepEqual((await reopen({ ...out, inApp: true, pane: 4 }, { panes: [[4, { kind: 'term', name: 'x' }]] })).did, ['front 4'], 'its own tab');
  assert.deepEqual((await reopen({ ...out, inApp: true, pane: 4 }, { panes: [[4, { kind: 'term', name: 'x' }]], background: true })).did, ['mark 4']);
  assert.deepEqual((await reopen({ ...out, inApp: true })).did, ['restore.alreadyRunning demo']);
});

test('every place that reopens a session goes through that gate', () => {
  const starts = [...app.matchAll(/^.*--resume.*$/gm)].map((m) => m[0]).filter((l) => /\$\{CLAUDE\}|CLAUDE \+/.test(l));
  assert.equal(starts.length, 2, 'one command for the running list and a restored tab (#462), and Claude\'s own picker: ' + starts.join('\n'));
  assert.equal(app.match(/\bresumeCmd\(/g)?.length, 3, 'its definition and those two');
  assert.match(app, /void resumeCmd\(a\.id\)\.then\(\(cmd\) => createPane\(\{ name: a\.name, cmd,/);
  assert.match(fn(/async function materializeRestore\(id\) \{[\s\S]*?\n\}/), /if \(held\) \{ closePane\(id\); await goToHolder\(held, ph\.name, \{ background: ph\.behind === true \}\); return true; \}/);
  assert.match(fs.readFileSync('src/main/commandBus.ts', 'utf8'), /const held = aios\.listRunningAgents\(\)\.find\(\(a\) => a\.sessionId === sid\);[\s\S]{0,60}\n\s+if \(held\) \{\n\s+markUndelivered\(/, 'the bus answers its sender');
  assert.match(fn(/function sessionsSnapshot\(\) \{[\s\S]*?\n\}/), /!p\.isSession && !p\.attached\)/, 'a tmux tab is not saved as an empty terminal');
});

/* aios-app#491: the primary session, found by its name, runs outside the App. */
test('Launch and a command for the primary session go to the tmux it runs in; nothing is started under its name', async () => {
  const run = (held: Holder | null, open: Array<[number, Record<string, unknown>]> = []) => {
    const panes = new Map(open), did: string[] = [];
    const create = fn(/async function createPane\(\{[\s\S]*?\n\}/), named = create.indexOf('  /* Issue 95: never start');
    /* createPane's two looks at who runs already, the real ones; the protected reopen between them and the terminal after them are left out. */
    const gate = create.slice(0, create.indexOf('  /* #199: a session that started protected')) + create.slice(named, create.indexOf("  const el = document.createElement('div');")) + "\n  did.push('start ' + cmd); panes.set(99, { kind: 'term', name }); return 99;\n}";
    const page = new Function('panes', 'did', 'window', 't', `const ensureRunnable = async () => true, ensurePersonalized = async () => true, persistSessions = () => {}, untypable = () => false, pulseTab = () => {}, markActivity = () => {};
      const setActive = (id) => did.push('front ' + id), toast = (m) => did.push(m), submitToPty = (id, x) => did.push('typed ' + x), CLAUDE = 'claude', shq = (x) => x, RITUAL_BOOTSTRAP = 'hello';
      const typedWhole = async (x) => x, addDirArgs = () => '', taskFileOf = () => '';
      ${[/const byName = \(name, id\) => \{[\s\S]*?\n\};/, /const inTmux = .*\n/, /function tellTmux\([\s\S]*?\n\}/, /async function goToHolder\([\s\S]*?\n\}/, /function launchPrimary\([\s\S]*?\n\}/, /async function runInPrimary\([\s\S]*?\n\}/].map(fn).join('\n')}\n${gate}
      return { launchPrimary, runInPrimary, createPane };`)(panes, did, { glassShell: { shellConfig: async () => ({ primary: 'demo' }), sessionHolder: async () => null, nameHolder: async (cmd: string) => (/--name demo/.test(cmd) ? held : null) } },
      (k: string, v: { name: string; pid?: string; cmd?: string }) => [k, v.name, v.pid, v.cmd].filter(Boolean).join(' ')) as { launchPrimary(n: string): void; runInPrimary(s: string): Promise<unknown>; createPane(o: object): Promise<number | null> };
    return { page, did, panes };
  };
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const out: Holder = { name: 'demo', pid: 920, inApp: false }, tmux = { ...out, attach: 'attach-line' };

  const launch = run(tmux); launch.page.launchPrimary('demo'); await settle();
  assert.deepEqual([launch.did, launch.panes.get(99)?.attached], [['start attach-line', 'session.openedTmux demo'], 920]);
  const again = run(tmux, [[4, { kind: 'term', name: 'demo', attached: 920 }]]); again.page.launchPrimary('demo'); await settle();
  assert.deepEqual(again.did, ['front 4'], 'pressed again: the same tab');

  const ritual = run(tmux); assert.equal(await ritual.page.runInPrimary('/aios:today'), false, 'the caller is told that nothing went in');
  assert.deepEqual(ritual.did, ['start attach-line', 'session.openedTmux demo', 'front 99', 'session.typeInTmux demo /aios:today'], 'the tab opens, nothing is typed, and it says so');

  const nowhere = run(out); nowhere.page.launchPrimary('demo'); await settle(); assert.equal(await nowhere.page.runInPrimary('/aios:today'), false, 'no session started: the same answer');
  assert.deepEqual(nowhere.did, ['session.heldOutside demo 920', 'session.heldOutside demo 920'], 'no tmux: it says where it runs, as before');
  const free = run(null); free.page.launchPrimary('demo'); await settle();
  assert.deepEqual(free.did, ['start claude --name demo hello'], 'nobody has the name: it starts');
  assert.equal(await run(null).page.runInPrimary('/aios:today'), true, 'and a command that starts it went in');

  const other = run(tmux);
  assert.equal(await other.page.createPane({ name: 'demo', cmd: 'claude --name demo task' }), null, 'any other start means a new session: no tab, so nothing counts as started');
  assert.deepEqual(other.did, ['session.heldOutside demo 920']);
});

test('who has a name is answered with the way to it, only for that very process', () => {
  assert.match(fs.readFileSync('src/main/main.ts', 'utf8'), /const h = heldElsewhere\(name, all, aios\.inAppSessionIds\(all\)\);\r?\n\s+return h \? \{ \.\.\.\(await namedHolder\(h\)\), name \} : null;/);
  assert.match(fs.readFileSync('src/main/liveHolder.ts', 'utf8'), /const attach = h\?\.pid === held\.pid \? h\.attach : undefined;/);
});

/* A tab opened on a tmux shows whatever window the operator switches it to, so nothing meant for the session is typed there. */
test('nothing is typed into a tab opened on a tmux: Close and Stop go to the process, a command is left to the operator', async () => {
  const run = (attached: number | undefined, exited = false) => {
    const did: string[] = []; const pane = { kind: 'term', name: 'demo', isSession: true, exited, ...(attached ? { attached } : {}) };
    const panes = new Map([[4, pane]]);
    const page = new Function('panes', 'did', 'window', 't', `const setActive = (id) => did.push('front ' + id), toast = (m) => did.push(m), submitToPty = (id, x) => did.push('typed ' + x), untypable = () => false;
      const createPane = (o) => did.push('start ' + o.cmd), CLAUDE = 'claude', shq = (x) => x, pulse = { lastRunning: { running: [{ name: 'demo' }] } }, listModal = async () => 'demo', statusInfo = () => ({ label: '' });
      const typedWhole = async (x) => x, addDirArgs = () => '', taskFileOf = () => '';
      ${fn(/const byName = \(name, id\) => \{[\s\S]*?\n\};/)}\n${fn(/const inTmux = .*\n/)}\n${fn(/function tellTmux\([\s\S]*?\n\}/)}\nconst heldByDraft = () => false;\n${fn(/async function runInPrimary\([\s\S]*?\n\}/)}\n${fn(/async function runWhere\([\s\S]*?\n\}/)}
      return { runInPrimary, runWhere };`)(panes, did, { glassShell: { shellConfig: async () => ({ primary: 'demo', terminalMode: 'ask' }) } }, (k: string, v?: { name: string; cmd: string }) => (v ? `${k} ${v.name} ${v.cmd}` : k)) as { runInPrimary(s: string): Promise<void>; runWhere(s: string): Promise<boolean> };
    return { did, page };
  };
  for (const which of ['runInPrimary', 'runWhere'] as const) {
    const tmux = run(920); const ran = await tmux.page[which]('/aios:today');
    assert.deepEqual(tmux.did, ['front 4', 'session.typeInTmux demo /aios:today'], which);
    assert.equal(ran, false, 'nothing ran, so nothing is marked as sent');
    const own = run(undefined); await own.page[which]('/aios:today');
    assert.deepEqual(own.did, ['typed /aios:today', 'front 4'], `control: the App's own tab, ${which}`);
    const over = run(920, true); await over.page[which]('/aios:today');
    assert.match(over.did.join(), /^start claude/, `the tab ended, ${which}`);
  }
  /* The row's Stop and Close, Close all, the capture before a close, and the bus's Esc: each asks before it types. */
  assert.match(app, /if \(hit && !inTmux\(hit\)\) window\.glassShell\.ptyWrite\(hit\[0\], '\\x1b'\);\n\s+else if \(a\.pid\) \{ void window\.glassShell\.sessionSignal\(a\.pid, 'SIGINT'\)/);
  assert.match(app, /if \(hit && !inTmux\(hit\)\) \{ submitToPty\(hit\[0\], '\/aios:close-session'\); setActive\(hit\[0\]\); \}\n\s+else if \(a\.pid\) \{ void window\.glassShell\.sessionSignal\(a\.pid, 'SIGTERM'\)/);
  assert.match(app, /!panes\.get\(hit\[0\]\)\.exited && !inTmux\(hit\)\) submitToPty\(hit\[0\], '\/aios:close-session --auto'\);\n\s+else if \(a\.pid\)/);
  assert.match(app, /if \(id !== null && !panes\.get\(id\)\.attached\) \{[\s\S]{0,900}\} else if \(pid\) void window\.glassShell\.sessionSignal\(pid, 'SIGTERM'\);/);
  assert.match(app, /if \(hit && inTmux\(hit\)\) void window\.glassShell\.sessionSignal\(inTmux\(hit\), 'SIGINT'\);\n\s+else if \(hit\) window\.glassShell\.ptyWrite\(/);
});

test('Rename types nothing into a tab opened on a tmux, and a title that tmux passes on does not make it the session', async () => {
  const from = app.indexOf("      else if (pick === 'rename') {"), body = app.slice(from + '      else '.length, app.indexOf('\n      }\n', from) + 9);
  assert.ok(from > 0);
  const rename = async (attached?: number) => {
    const did: string[] = [], pane = { kind: 'term', name: 'demo', isSession: true, exited: false, attached };
    await new Function('pane', 'did', `const pick = 'rename', id = 4, t = (k) => k, inputModal = async () => 'new', submitToPty = (_i, x) => did.push('typed ' + x), toast = (m) => did.push(m), renamePane = (_i, n) => did.push('label ' + n), heldByDraft = () => false;
      return (async () => { ${body} })();`)(pane, did);
    return did;
  };
  assert.deepEqual(await rename(920), ['label new']);
  assert.deepEqual(await rename(), ['typed /rename new', 'tab.renameSession'], "control: the App's own tab");

  const start = app.indexOf('  term.onTitleChange((title) => {'), title = app.slice(start, app.indexOf('p.confirmedName = nm;', start));
  const titled = (attached?: number) => {
    const p: Record<string, unknown> = { kind: 'term', name: 'demo', attached };
    new Function('p', `const TITLE_DEBUG = false, id = 4, panes = new Map([[4, p]]), claudeTopicLabel = () => {}, sessionNameFromTitle = () => 'demo', renamePane = () => {}, pulse = { lastRunning: { running: [{ name: 'demo' }] } };
      const term = { onTitleChange: (f) => f('✳ demo') };\n${title} });`)(p);
    return p.isSession === true;
  };
  assert.deepEqual([titled(920), titled()], [false, true]);
});
