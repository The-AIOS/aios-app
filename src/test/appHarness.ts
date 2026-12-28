/**
 * A REAL App for end-to-end tests: the compiled main process, the real page, the real inbox — run
 * beside the operator's own App without sharing anything with it.
 *
 *  · its own HOME (a temp folder), so `~/.aios/spawn-inbox`, the session registry and every log are
 *    the test's, never the machine's. The installed App never sees these requests.
 *  · its own --user-data-dir, so the single-instance lock and the page's storage are separate.
 *  · --e2e-hidden, so its window is never shown over the operator's work.
 *  · --remote-debugging-port=0, so the test can reach the page through the DevTools protocol
 *    (crash it, read it). Chromium writes the chosen port into the user-data folder.
 *
 * It is stopped by its own pid only: never by name, never by pattern. And it cannot outlive its test, whatever happens to
 * the test: stop() in the test's finally; a SIGKILL to that pid when this process exits (a case cut by its timeout never
 * reaches its finally); and, inside the App (--e2e-hidden), an exit when its launcher is gone and a life cap.
 * Its output goes to a FILE this launcher opens, never a pipe: a pipe dies with the runner, and a write to a dead pipe is
 * an EPIPE the App would show as an error dialog on the operator's screen.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { electronBinary as findElectron } from './electronBinary';

/** The binary, or why these tests can't run here. `download`: a strict lane, where a missing Electron is fetched. */
export function electronBinary(download: boolean): { bin?: string; why?: string } {
  if (process.platform === 'win32') return { why: 'the test drives POSIX shells' };
  return findElectron(download);
}

/** The same on Windows, for the few tests that drive no POSIX shell. */
export function windowsElectronBinary(download: boolean): { bin?: string; why?: string } {
  return process.platform === 'win32' ? findElectron(download) : { why: 'only for Windows' };
}

/** Windows programs need more than a PATH to start. Everything of this machine's stays, except the folders the App writes to
 *  and what would point it back at a real AIOS. */
function windowsEnv(home: string): Record<string, string> {
  const kept = Object.entries(process.env).filter(([k, v]) => v !== undefined && !/^(CLAUDE|AIOS|GLASS|ELECTRON|NODE_)/i.test(k)) as [string, string][];
  const roaming = path.join(home, 'AppData', 'Roaming'), local = path.join(home, 'AppData', 'Local');
  fs.mkdirSync(roaming, { recursive: true }); fs.mkdirSync(local, { recursive: true });
  return { ...Object.fromEntries(kept), HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Delete a test's temporary folder. The App's helper processes can write for a moment after it has exited, and a folder that
 *  fills up while it is being deleted is an ENOTEMPTY: so it tries again a few times. One it still cannot delete is left to
 *  the system: cleaning up never decides a test. */
export function removeTemp(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 7, retryDelay: 100 }); } catch { /* left in the temp folder */ }
}

/** Poll until `fn` returns something truthy, or fail naming `what`. */
export async function waitFor<T>(what: string, fn: () => T | Promise<T>, ms = 30_000, every = 100): Promise<NonNullable<T>> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > until) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(every);
  }
}

export interface App {
  child: ChildProcess;
  root: string;
  home: string;
  inbox: string;
  busLog(): string;
  out(): string;
  /** Drop a request into this App's inbox, the way an agent does. */
  request(file: string, body: Record<string, unknown>): string;
  /** A DevTools session on the App's page. A new one each call: a crashed page drops the old one. */
  page(ms?: number): Promise<Cdp>;
  /** `keep`: leave its HOME and settings, for a second launch (LaunchOpts.root). */
  stop(keep?: boolean): Promise<void>;
}

export interface LaunchOpts {
  /** Extra environment for the App (e.g. AIOS_VIEW_WAIT_MS). */
  env?: Record<string, string>;
  /** The App exits by itself after this long, whatever the test does. */
  maxLifeMs?: number;
  /** Launch again on what an earlier App left (its `root`, stopped with keep), instead of a fresh folder. */
  root?: string;
  /** Called with the fresh HOME before the App starts (seed the inbox, the registry…). */
  before?: (home: string) => void;
}

const repoRoot = path.resolve(__dirname, '..', '..');

export function launchApp(bin: string, opts: LaunchOpts = {}): App {
  const root = opts.root ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aios-e2e-'));
  const home = path.join(root, 'home');
  const ud = path.join(root, 'ud');
  const inbox = path.join(home, '.aios', 'spawn-inbox');
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(ud, { recursive: true });
  fs.rmSync(path.join(ud, 'DevToolsActivePort'), { force: true });   // an earlier launch's port
  opts.before?.(home);
  /* A clean environment, not a copy of ours: a test run from inside a Claude session or an IDE carries markers
     (CLAUDE_*, the framework path, AIOS_*) that would point the App back at the real machine. */
  const env: Record<string, string> = {
    ...(process.platform === 'win32' ? windowsEnv(home) : {
      HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', SHELL: '/bin/sh', LANG: 'en_US.UTF-8',
      TMPDIR: os.tmpdir(), ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
    }),
    /* A dev build watches its own inbox under userData unless told otherwise (main/devInbox); point it at the one in this
       HOME, so a test writes requests where an agent on this machine would. */
    AIOS_BUS_DIR: inbox,
    ...(opts.env || {}),
  };
  const outFile = path.join(root, 'app.out');
  const fd = fs.openSync(outFile, 'a');
  const child = spawn(bin, [repoRoot, `--user-data-dir=${ud}`, '--e2e-hidden', `--e2e-max-life-ms=${opts.maxLifeMs ?? 150_000}`, '--remote-debugging-port=0'],
    { env, cwd: repoRoot, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);   // the child holds its own copy
  const onExit = (): void => { try { child.kill('SIGKILL'); } catch { /* already gone */ } };
  process.once('exit', onExit);
  const out = (): string => { try { return fs.readFileSync(outFile, 'utf8') + fs.readFileSync(path.join(ud, 'e2e-main.log'), 'utf8'); } catch { try { return fs.readFileSync(outFile, 'utf8'); } catch { return ''; } } };
  const busLog = (): string => { try { return fs.readFileSync(path.join(home, '.aios', 'logs', 'command-bus.log'), 'utf8'); } catch { return ''; } };
  return {
    child, root, home, inbox, busLog, out,
    request(file, body) {
      const p = path.join(inbox, file);
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(body));
      fs.renameSync(tmp, p);   // whole, like the protocol asks: never a half-written request
      return p;
    },
    async page(ms = 30_000) {
      const port = await waitFor('the DevTools port file', () => {
        try { return Number(fs.readFileSync(path.join(ud, 'DevToolsActivePort'), 'utf8').split('\n')[0]) || 0; } catch { return 0; }
      });
      const target = await waitFor('the App page target', async () => {
        try {
          const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
          return list.find((t) => t.type === 'page' && /renderer\/index\.html/.test(t.url));
        } catch { return undefined; }
      }, ms);
      return Cdp.connect(target.webSocketDebuggerUrl);
    },
    async stop(keep = false) {
      process.removeListener('exit', onExit);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        const gone = await Promise.race([new Promise<boolean>((r) => child.once('exit', () => r(true))), sleep(5000).then(() => false)]);
        if (!gone) child.kill('SIGKILL');
      }
      if (!keep) removeTemp(root);
    },
  };
}

/** The smallest DevTools-protocol client that does what these tests need. */
export class Cdp {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private heard = new Map<string, (params: unknown) => void>();
  private constructor(private ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String((ev as MessageEvent).data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown };
      if (m.method) { const hear = this.heard.get(m.method); this.heard.delete(m.method); hear?.(m.params); return; }
      const p = m.id === undefined ? undefined : this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id!);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    });
    ws.addEventListener('close', () => { for (const p of this.pending.values()) p.reject(new Error('DevTools connection closed')); this.pending.clear(); });
  }
  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener('error', () => reject(new Error(`cannot open ${url}`)), { once: true });
    });
  }
  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  /** The next event of this name. Ask before doing what causes it. */
  next<T>(method: string, ms = 10_000): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.heard.delete(method); reject(new Error(`no ${method} within ${ms} ms`)); }, ms);
      this.heard.set(method, (p) => { clearTimeout(timer); resolve(p as T); });
    });
  }
  /** Evaluate in the page's global scope (top-level `let`/`const` of app.js are visible). */
  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }) as { result: { value: T }; exceptionDetails?: { text: string } };
    if (r.exceptionDetails) throw new Error(`page threw: ${r.exceptionDetails.text}`);
    return r.result.value;
  }
  /** Crash the page's process, as a signal from outside would. The connection closes with it. */
  crash(): void { void this.send('Page.crash').catch(() => { /* the page is gone, by design */ }); }
  close(): void { try { this.ws.close(); } catch { /* closed */ } }
}
