/**
 * The session bus carries messages and the AIOS's own commands, and refuses the rest: the REAL
 * `initCommandBus` drains a throwaway inbox, and everything it hands to the page (the text to type, the
 * command line of a new tab) is recorded here. Nothing is typed and nothing is started: Electron and the
 * session registry are stubbed, and the "session" is a transcript file this test writes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { taskFileInstruction } from '../core/commandBus';

type Body = Record<string, unknown>;
interface Case { id: string; body: Body; refused: boolean | string; live?: boolean; closed?: boolean; old?: boolean; arrives?: 'mid-turn' | 'command' }

/* The record Claude Code writes when it takes a typed message: a user turn; for one taken in the middle of a turn, a
   queued_command attachment (#436); for a command, its name and arguments apart (#414). */
function arrival(c: Case, text: string): string {
  const timestamp = new Date().toISOString();
  if (c.arrives === 'mid-turn') return JSON.stringify({ isSidechain: false, attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', origin: { kind: 'human' }, timestamp }, type: 'attachment', timestamp });
  const [name, ...args] = text.split(' ');
  const content = c.arrives === 'command' ? `<command-name>${name}</command-name>\n<command-message>${name.slice(1)}</command-message>\n<command-args>${args.join(' ')}</command-args>` : text;
  return JSON.stringify({ type: 'user', timestamp, message: { role: 'user', content } });
}

const CASES: Case[] = [
  { id: 'send-plain', live: true, refused: true, body: { action: 'send', prompt: '! touch x' } },
  { id: 'send-spaces', live: true, refused: true, body: { action: 'send', prompt: '   ! touch x' } },
  { id: 'send-newline', live: true, refused: true, body: { action: 'send', prompt: '\n! touch x' } },
  { id: 'send-cr', live: true, refused: true, body: { action: 'send', prompt: '\r! touch x' } },
  { id: 'send-ctrl', live: true, refused: true, body: { action: 'send', prompt: '\u0015! touch x' } },
  { id: 'send-long', live: true, refused: true, body: { action: 'send', prompt: '! touch x ' + 'y'.repeat(2000) } },
  { id: 'send-waited', live: true, old: true, refused: true, body: { action: 'send', prompt: '! touch x' } },   // its queue stamp would come first
  { id: 'send-as-task', live: true, refused: true, body: { action: 'send', task: '! touch x' } },
  { id: 'resume-live', live: true, refused: true, body: { action: 'resume', prompt: '! touch x' } },
  { id: 'resume-closed', closed: true, refused: true, body: { action: 'resume', prompt: ' ! touch x' } },
  { id: 'resume-closed-line', closed: true, refused: true, body: { action: 'resume', prompt: 'hello\n! touch x' } },
  { id: 'resume-fallback', refused: true, body: { action: 'resume', prompt: '! touch x', fallback: 'spawn' } },
  { id: 'spawn-plain', refused: true, body: { action: 'spawn', task: '! touch x' } },
  { id: 'spawn-no-verb', refused: true, body: { task: '\t! touch x' } },
  { id: 'spawn-line', refused: true, body: { action: 'spawn', task: 'hello\r\n  ! touch x' } },
  // slash commands: `refused` names the one the dead letter must name
  { id: 'cmd-send', live: true, refused: '/plugin', body: { action: 'send', prompt: '/plugin install x' } },
  { id: 'cmd-send-spaces', live: true, refused: '/reload-plugins', body: { action: 'send', prompt: '  /reload-plugins' } },
  { id: 'cmd-send-newline', live: true, refused: '/plugin', body: { action: 'send', prompt: '\n/plugin install x' } },
  { id: 'cmd-send-waited', live: true, old: true, refused: '/sandbox', body: { action: 'send', prompt: '/sandbox exclude x' } },
  { id: 'cmd-resume-live', live: true, refused: '/plugin', body: { action: 'resume', prompt: '/plugin install x' } },
  { id: 'cmd-resume-closed', closed: true, refused: '/plugin', body: { action: 'resume', prompt: '/plugin install x' } },
  { id: 'cmd-resume-fallback', refused: '/plugin', body: { action: 'resume', prompt: '/plugin install x', fallback: 'spawn' } },
  { id: 'cmd-spawn', refused: '/plugin', body: { action: 'spawn', task: '/plugin install x' } },
  { id: 'cmd-colon-reload', live: true, refused: '/reload:plugins', body: { action: 'send', prompt: '/reload:plugins' } },
  { id: 'cmd-colon-perm', live: true, refused: '/perm:issions', body: { action: 'send', prompt: '/perm:issions' } },
  { id: 'cmd-colon-spawn', refused: '/docs:x', body: { action: 'spawn', task: '\n  /docs:x' } },
  { id: 'cmd-colon-resume', closed: true, refused: '/docs:x', body: { action: 'resume', prompt: '/docs:x' } },
  // positive controls: these MUST go, or the refusals above prove nothing
  { id: 'ok-send', live: true, refused: false, body: { action: 'send', prompt: 'Done! Now run the tests, please' } },
  { id: 'ok-send-lines', live: true, refused: false, body: { action: 'send', prompt: 'hello\n! touch x' } },   // typed as the line naming its file
  { id: 'ok-send-cmd', live: true, refused: false, body: { action: 'send', prompt: '/aios:close-session --auto' } },
  { id: 'ok-send-plugin', live: true, refused: false, body: { action: 'send', prompt: '/mine:money now' } },
  { id: 'ok-spawn-line', refused: false, body: { action: 'spawn', task: 'review it:\n/code-review the PR' } },
  { id: 'ok-resume-line', closed: true, refused: false, body: { action: 'resume', prompt: 'go on:\n/code-review the PR' } },
  { id: 'ok-send-midturn', live: true, refused: false, arrives: 'mid-turn', body: { action: 'send', prompt: 'The build is green, please start the review' } },
  { id: 'ok-send-model', live: true, refused: false, arrives: 'command', body: { action: 'send', prompt: '/model claude-sonnet-5-6' } },
  { id: 'ok-send-path', live: true, refused: false, body: { action: 'send', prompt: '/home/x/file.md read this' } },
  { id: 'ok-spawn-cmd', refused: false, body: { action: 'spawn', task: '/aios:ingest x' } },
  { id: 'ok-resume', closed: true, refused: false, body: { action: 'resume', prompt: 'carry on! please' } },
  { id: 'ok-spawn', refused: false, body: { action: 'spawn', task: 'say hello! and stop' } },
  { id: 'ok-spawn-advisor', refused: false, body: { action: 'spawn', task: 'sweep the notes', model: 'claude-sonnet-5-6', advisor: 'judgment' } },
];

test('the bus, run for real: what it does not pass on is a dead letter that says why, and nothing is typed or started', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bustext-int-'));
  const inbox = path.join(tmp, 'inbox');
  const projects = path.join(tmp, 'claude', 'projects', 'p');
  fs.mkdirSync(inbox);
  fs.mkdirSync(projects, { recursive: true });
  process.env.HOME = tmp;                          // nothing below may touch the real ~/.aios
  process.env.USERPROFILE = tmp;
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
  process.env.AIOS_BUS_DIR = inbox;
  delete process.env.AIOS_BUS_DISABLED;

  const sid = (i: number): string => `0b5c2a4e-1111-4222-8333-${String(i).padStart(12, '0')}`;
  CASES.forEach((c, i) => {
    if (c.live || c.closed) fs.writeFileSync(path.join(projects, `${sid(i)}.jsonl`), JSON.stringify({ type: 'agent-name', agentName: c.id, sessionId: sid(i) }) + '\n');
    const file = path.join(inbox, `${c.id}.json`);
    const queued = c.old ? { _queuedAt: Date.now() - 10 * 60_000 } : {};
    fs.writeFileSync(file, JSON.stringify({ name: c.id, surface: 'app', ...c.body, ...queued }, null, 2) + '\n');
    const old = new Date(Date.now() - 10_000);     // past the parse grace window
    fs.utimesSync(file, old, old);
  });

  /* The framework folder, with one plugin of the operator's own. */
  for (const [dir, name] of [['aios', 'aios'], ['custom/anything', 'mine']]) {
    fs.mkdirSync(path.join(tmp, 'aios', 'plugins', dir, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'aios', 'plugins', dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
  }
  delete process.env.GLASS_FRAMEWORK_PATH;

  const times = new Map<string, number>();          // name → how many times a message was typed into it
  const typed = new Map<string, string>();         // name → what the page was told to type, or the command line of its tab
  const win = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false, isCrashed: () => false,
      send: (_ch: string, m: { kind: string; name: string; text?: string; cmd?: string }) => {
        if (m.kind !== 'sendByName' && m.kind !== 'terminal') return;
        typed.set(m.name, String(m.text ?? m.cmd));
        /* the "session" records what it received, so the bus sees its message arrive and is done with it */
        const i = CASES.findIndex((c) => c.id === m.name);
        if (m.kind === 'sendByName') fs.appendFileSync(path.join(projects, `${sid(i)}.jsonl`), arrival(CASES[i], String(m.text)) + '\n');
        times.set(m.name, (times.get(m.name) ?? 0) + 1);
      },
    },
  };

  const Module = require('module') as { _load(r: string, p: unknown, m: boolean): unknown };
  const noop = () => { /* stub */ };
  const electron = {
    app: { isPackaged: false, getVersion: () => '0.0.0-test', getPath: () => tmp, on: noop, whenReady: () => Promise.resolve() },
    ipcMain: { on: noop, handle: noop, removeHandler: noop },
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => undefined },
    Notification: Object.assign(class { on() { return this; } show() { /* */ } }, { isSupported: () => false }),
    nativeImage: { createFromDataURL: () => ({}) },
  };
  const origLoad = Module._load;
  const origInterval = global.setInterval;
  const realFs = require('fs') as typeof fs;
  const origWatch = realFs.watch;
  const intervals: ReturnType<typeof setInterval>[] = [];
  const watchers: fs.FSWatcher[] = [];
  Module._load = function (this: unknown, r: string, p: unknown, m: boolean) { return r === 'electron' ? electron : origLoad.call(this, r, p, m); } as typeof Module._load;
  (global as { setInterval: unknown }).setInterval = ((fn: () => void, ms: number) => { const t = origInterval(fn, ms).unref(); intervals.push(t); return t; }) as typeof setInterval;
  (realFs as { watch: unknown }).watch = ((...a: Parameters<typeof fs.watch>) => { const w = origWatch(...a).unref(); watchers.push(w); return w; }) as typeof fs.watch;
  try {
    const aios = require('../main/aios') as Record<string, unknown>;
    aios.listRunningAgents = () => CASES.map((c, i) => ({ name: c.id, pid: process.pid, status: 'idle', sessionId: sid(i), live: c.live })).filter((a) => a.live);
    aios.registryPidIsSession = () => Promise.resolve(true);
    (require('../main/viewHealth') as { viewHealth: { markReady(): void } }).viewHealth.markReady();
    const bus = require('../main/commandBus') as { initCommandBus(w: () => unknown, v?: string): void };
    bus.initCommandBus(() => win, '0.0.0-test');
  } finally {
    Module._load = origLoad;
    (global as { setInterval: unknown }).setInterval = origInterval;
    (realFs as { watch: unknown }).watch = origWatch;
  }

  const file = (c: Case, ext: string): string => path.join(inbox, `${c.id}.json${ext}`);
  const settled = (c: Case): boolean => fs.existsSync(file(c, '.undelivered')) || (!fs.existsSync(file(c, '')) && !fs.existsSync(file(c, '.holding')));
  for (let i = 0; i < 300 && !CASES.every(settled); i++) await new Promise((r) => setTimeout(r, 100));

  for (const c of CASES) {
    assert.ok(settled(c), `${c.id}: finished`);
    if (c.refused) {
      assert.equal(typed.get(c.id), undefined, `${c.id}: nothing typed, nothing started`);
      const reason = String((JSON.parse(fs.readFileSync(file(c, '.undelivered'), 'utf8'))._undelivered as { reason?: string }).reason);
      if (typeof c.refused === 'string') assert.ok(reason.includes(`starts with the command "${c.refused}", and the session bus passes on only`), `${c.id}: ${reason}`);
      else assert.match(reason, /refused.*starts with "!".*never typed as a shell command/, `${c.id}: ${reason}`);
    } else {
      assert.ok(typed.get(c.id), `${c.id}: delivered`);
      assert.equal(fs.existsSync(file(c, '.undelivered')), false, `${c.id}: no dead letter`);
      if (c.live) assert.equal(times.get(c.id), 1, `${c.id}: typed once`);
    }
  }
  assert.equal(typed.get('ok-send-cmd'), '/aios:close-session --auto');
  assert.equal(typed.get('ok-send-plugin'), '/mine:money now');
  assert.equal(typed.get('ok-send-path'), '/home/x/file.md read this');
  assert.equal(typed.get('ok-send'), 'Done! Now run the tests, please');
  const pointer = /^Read (.+?) and follow the full instructions/.exec(typed.get('ok-send-lines') ?? '');
  assert.ok(pointer, 'a multi-line message is typed as the line naming its file');
  assert.equal(fs.readFileSync(pointer[1], 'utf8'), 'hello\n! touch x', 'and the file holds it whole');
  /* #427: a request may still name an advisor. It has no effect: the worker starts as if the field were not there. */
  const advised = typed.get('ok-spawn-advisor') ?? '';
  assert.doesNotMatch(advised, /--settings|--advisor|advisorModel/);
  const busLog = fs.readFileSync(path.join(tmp, '.aios', 'logs', 'command-bus.log'), 'utf8');
  assert.equal((busLog.match(/spawn 'ok-spawn-advisor': its "advisor" field has no effect/g) || []).length, 1, 'and the log says so, once');
  /* On Windows every task goes through a file, and the line names it (taskFileInstruction): a spawn's words, not a send's. */
  const [before, after] = taskFileInstruction('\n').split('\n');
  const at = advised.indexOf(before), end = advised.indexOf(after, at);
  const task = at >= 0 && end > at ? fs.readFileSync(advised.slice(at + before.length, end), 'utf8').trim() : /'(sweep the notes)'/.exec(advised)?.[1];
  assert.equal(task, 'sweep the notes', `the line was: ${advised}`);

  for (const t of intervals) clearInterval(t);
  for (const w of watchers) w.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
