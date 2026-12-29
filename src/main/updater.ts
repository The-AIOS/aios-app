import { app, ipcMain, BrowserWindow, powerMonitor, Notification, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import * as fs from 'fs';
import * as path from 'path';
import { markQuitting } from './quitState';
import { busyNow } from './caffeinate';
import { listRunningAgents } from './aios';
import { lastPanelStatuses } from './panelHost';
import { effectiveSessions } from './sessionStatus';
import { heldSendCount } from './commandBus';
import { installStep, mayAutoInstall, SAMPLE_MS, NEVER_QUIET_WARN_MS } from '../core/autoInstall';
import { shouldNotifyUpdate, parseNotified } from '../core/updateNotice';
import { formatUpdaterLine, shouldRotateUpdaterLog, quitInstallPlan, ownsQuitInstall } from '../core/updaterLog';
import { updateMode, applyUpdateMode, offerUrl } from '../core/updateMode';
import { installSignatureCheck, verifyUpdateSignature, nodeRun, isUncheckedRefusal } from '../core/updateSignature';
import { t } from '../i18n';

/**
 * Auto-update — the last mile for app-only operators (no terminal, cannot
 * rebuild from source). Modelled on Block's Buzz (github.com/block/buzz), the
 * closest precedent, adapted to the electron-updater idiom rather than Tauri's:
 *
 *   - Distribution channel = GitHub Releases (NOT the Mac App Store — the app
 *     spawns real `claude` PTYs / reads ~/aios / runs installers, which the MAS
 *     sandbox forbids). See the `publish` block in package.json.
 *   - electron-builder writes `latest-mac.yml` + the .dmg (+ .blockmap) to each
 *     versioned release; electron-updater polls the newest release, reads that
 *     manifest, and downloads deltas. No update server, ever.
 *   - THE TWO GUARANTEES, kept distinct (Buzz's load-bearing mental model):
 *       1. Apple Developer-ID codesign + notarize  → Gatekeeper admits the app.
 *       2. update integrity                          → on macOS electron-updater
 *          verifies each downloaded update *via the code signature itself*, so
 *          no second (minisign) key is needed — but the signature it rides on
 *          MUST be real. That is why this never runs unsigned/in dev.
 *
 * The RENDERER surface (a "restart to update" card) is deliberately NOT built
 * here — it folds into the Needs-you inbox card (batch G) during the walk.
 * This module owns only the mechanism: check → download → native notify →
 * install-on-quit, plus event forwarding on `shell:updater` for that future
 * card, and two IPC handles a UI can call when it lands.
 */

const SIX_HOURS = 6 * 60 * 60 * 1000;
/** Last check time, shared by the menu handler and the event triggers so they cannot double-poll. */
const lastCheckRef = { at: 0 };

/* ── unattended install driver ──────────────────────────────────────────────────────────────
   Armed only while BOTH hold: unattended mode is on, and an update is downloaded. Mode off →
   nothing here runs and the pill is the only way to install, exactly as before.

   What a restart costs is the same as the pill's: sessions come back through unattended restore,
   while a plain terminal's running command does not. The quiet rule waits out sessions; it cannot
   see inside a plain shell, and does not pretend to.

   Its own short interval, only while armed. The six-hour feed check above moved to real events
   because a long timer drifts under sleep and App Nap; a 30-second sample that drifts by a few
   minutes is harmless, and a sample after a long gap restarts the quiet streak (see installStep). */
const unattended: {
  wanted: boolean;
  readyVersion: string;
  install: (() => void) | null;
  timer: ReturnType<typeof setInterval> | null;
  quietSince: number;
  lastSampleAt: number;
  armedAt: number;
  warned: boolean;
  lastBlocker: string;
} = { wanted: false, readyVersion: '', install: null, timer: null, quietSince: 0, lastSampleAt: 0, armedAt: 0, warned: false, lastBlocker: '' };

/* #201: every updater line also goes to `<userData>/updater.log`. The quit-time install runs after
   the window is gone, so the console is read by nobody; a file under the App's data folder survives
   the uninstaller (it never touches that folder) and is what a failed install leaves behind.
   Synchronous on purpose: the lines that matter most are written from the 'quit' handler, and the
   process exits right after it — an async write would be lost exactly when it is needed.
   Packaged only, like the updater itself: a dev run has no updater to trace. */
function updaterLogFile(): string { return path.join(app.getPath('userData'), 'updater.log'); }
function ulog(level: 'info' | 'warn' | 'error', message: string): void {
  (level === 'error' ? console.error : console.log)('[updater]', message);
  if (app.isPackaged) try {
    const file = updaterLogFile();
    try { if (shouldRotateUpdaterLog(fs.statSync(file).size)) fs.renameSync(file, file + '.1'); } catch { /* no file yet */ }
    fs.appendFileSync(file, formatUpdaterLine(level, message, new Date()));
  } catch { /* a full or read-only disk must never break the updater */ }
}

export function initAutoUpdater(getWin: () => BrowserWindow | undefined): void {
  /* The single renderer sender. Kept above the isPackaged return so any future dev-side emit
     can use it without reintroducing a TDZ: a `const` referenced above its own declaration
     throws at module load and `node --check` cannot see it — this repo has already lost a
     build to exactly that. */
  const send = (channel: string, payload?: unknown): void => {
    const win = getWin();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('shell:updater', { channel, payload });
    }
  };
  /* REGISTERED BEFORE THE isPackaged GATE. This handler used to live below it, so in a dev build
     it did not exist at all — the renderer's invoke rejected and the UI reported "check your
     connection", blaming the network for a feature that structurally cannot run unpackaged.
     A button must never explain a failure it does not understand. */
  ipcMain.handle('updater:checkNow', async () => {
    if (!app.isPackaged) return { ok: false, dev: true, current: app.getVersion() };
    lastCheckRef.at = Date.now();
    try {
      const r = await autoUpdater.checkForUpdates();
      const v = r && r.updateInfo ? r.updateInfo.version : '';
      return { ok: true, version: v || '', current: app.getVersion(), offer: updateMode(process.platform) === 'offer' };
    } catch (e) { return { ok: false, message: String((e as Error)?.message ?? e), current: app.getVersion() }; }
  });

  /* UNATTENDED INSTALL (policy and reasons: src/core/autoInstall.ts). The mode lives in the
     renderer's localStorage — per machine, never in the settings file that can travel (app#88) —
     so the renderer reports it here at launch and on every change. Registered before the
     isPackaged gate for the same reason as checkNow: the renderer's invoke must not reject. */
  ipcMain.handle('updater:unattended', (_e, on: unknown) => { unattended.wanted = on === true; syncUnattended(); });

  // Never in dev / smoke / CI: an unpackaged app has no `app-update.yml`
  // (electron-builder bundles it from the `publish` block), and firing the
  // updater without a real code signature is exactly the mistake the Buzz
  // teardown warns against. isPackaged is the single honest gate.
  if (!app.isPackaged) return;

  /* A line per launch, so the file reads as a story: "installing X on quit" followed by
     "AIOS X started" is an install that took; followed by the OLD version, or by nothing, is one
     that did not. */
  ulog('info', `AIOS ${app.getVersion()} started (${process.platform} ${process.arch})`);

  /* #201: on Windows the quit-time install is ours, not the library's, for one reason — the
     library's handler hard-codes `install(silent, NO run-after)`, so the App never came back on
     its own after an update and nothing told the operator one was running. Ours is the same
     install with `--force-run` (see src/core/updaterLog.ts). Taken over only when the updater
     really exposes `install` (NsisUpdater does); otherwise the library's handler stays, because
     switching it off without a replacement would mean no install on quit at all. */
  const nsis = autoUpdater as unknown as {
    install?: (isSilent: boolean, isForceRunAfter: boolean) => boolean;   // public on BaseUpdater
    quitAndInstallCalled?: boolean;                                        // protected there; read only
  };
  const ownQuit = ownsQuitInstall(process.platform) && typeof nsis.install === 'function';
  const quitState = { downloaded: false, triggered: false, version: '' };

  /* Linux only offers the download (src/core/updateMode.ts): nothing is fetched, nothing installs on quit, and the
     pill opens the releases page. macOS and Windows fetch in the background and install on the next quit. */
  const mode = applyUpdateMode(autoUpdater, process.platform, ownQuit);   // install: fetch in the background, install on the next quit
  const offered = { version: '' };                                          // offer: the version main last offered, read by openDownload
  ulog('info', mode === 'offer' ? 'updates on this platform: check and offer the download, never install' : 'updates: download and install on quit');
  /* #318: on Windows the downloaded installer's signature check is the App's own (src/core/updateSignature.ts): Windows
     PowerShell, then PowerShell 7, and REFUSED when neither gives a verdict, where electron-updater would install it
     with only its checksum checked. The refusal turns the pill into the release page's download (the 'error' below). */
  const fetching = { version: '' };   // the version being downloaded, for that offer
  if (installSignatureCheck(autoUpdater, process.platform, (names, file) => verifyUpdateSignature(names, file, { run: nodeRun, env: process.env, running: app.getVersion(), log: ulog }))) {
    ulog('info', "updates: the App checks each installer's signature itself (Windows PowerShell, then PowerShell 7; refused when neither answers)");
  }

  const emit = send;

  /* electron-updater logs to the console by default, and until this repo publishes releases
     the feed 404s — so every launch dumped a full HttpError with headers and a stack into the
     log. It was already handled (see the 'error' listener and the catch below); the problem
     was that it READ like a failure to anyone reading a newcomer's log. A 404 on the release
     feed is the expected state before the first release, so it is reported as one line and
     everything else is passed through untouched. */
  autoUpdater.logger = {
    info: (m: unknown) => ulog('info', String(m)),
    warn: (m: unknown) => ulog('warn', String(m)),
    debug: () => { /* too chatty for a shipped log */ },
    error: (m: unknown) => {
      const msg = String(m);
      if (/404/.test(msg) && /releases/.test(msg)) {
        ulog('info', 'no published releases yet — nothing to update to (expected)');
        return;
      }
      ulog('error', `error: ${msg.split('\n')[0]}`);
    },
  } as never;
  autoUpdater.on('checking-for-update', () => emit('checking'));
  autoUpdater.on('update-available', (info) => {
    fetching.version = String(info.version || '');
    if (mode === 'offer') offered.version = String(info.version || '');
    emit(mode === 'offer' ? 'offer' : 'available', { version: info.version });
  });
  autoUpdater.on('update-not-available', () => emit('none'));
  autoUpdater.on('download-progress', (p) => emit('progress', { percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => {
    quitState.downloaded = true;
    quitState.version = String(info.version || '');
    emit('ready', { version: info.version });
    notifyReadyOnce(String(info.version || ''));
    unattended.readyVersion = String(info.version || '');
    syncUnattended();
  });
  autoUpdater.on('error', (err) => {
    /* #318: an installer nobody could check is not installed, and is not hidden either: the pill offers it from the release
       page, the version's own (offerUrl), where the operator downloads it and Windows checks it on install. */
    if (isUncheckedRefusal(err)) {
      offered.version = fetching.version;
      ulog('warn', `update ${fetching.version || '(unknown)'} not installed: its signature could not be checked; offering the release page`);
      emit('offer', { version: fetching.version, unchecked: true });
      return;
    }
    emit('error', { message: String(err?.message ?? err) });
  });

  // Manual "check now" + "restart & install". `updater:check` IS wired: the app menu's
  // "Check for updates" sends the `checkUpdates` intent, which the renderer answers with a
  // toast for every outcome — found / up-to-date / dev build / failed. `quitAndInstall`
  // remains scaffolding with no caller yet.
  ipcMain.handle('updater:check', () => autoUpdater.checkForUpdates());
  // Mark the quit BEFORE installing: quitAndInstall closes the windows first, and a window that
  // hides on close (macOS) would otherwise swallow the install. See quitState.ts.
  const install = (): void => {
    if (mode === 'offer') { ulog('warn', 'install refused: this platform only offers the download'); return; }
    markQuitting(); autoUpdater.quitAndInstall();
  };
  ipcMain.handle('updater:quitAndInstall', install);
  /* The offered download: a release page built in core/updateMode.ts from the repository and the version main itself
     was offered (a plain X.Y.Z, else the latest release page). The renderer passes nothing; https only. */
  ipcMain.handle('updater:openDownload', () => {
    const url = offerUrl(offered.version);
    if (!/^https:\/\//.test(url)) return false;
    void shell.openExternal(url);
    return true;
  });
  unattended.install = install;

  if (ownQuit) {
    /* Same event and same exit-code rule as the library's own handler. "Already triggered" is the
       library's flag: the pill and unattended mode go through quitAndInstall(), which sets it (and
       logs "Install on explicit quitAndInstall" to the file) — non-silent on Windows, which
       already reopens the App — so the quit it causes must not start a second install. */
    app.on('quit', (_e, exitCode) => {
      const alreadyTriggered = quitState.triggered || nsis.quitAndInstallCalled === true;
      const plan = quitInstallPlan({ platform: process.platform, downloaded: quitState.downloaded, alreadyTriggered, exitCode });
      if (!plan) {
        if (quitState.downloaded && !alreadyTriggered) ulog('info', `quitting with exit code ${exitCode} — ${quitState.version} not installed`);
        return;
      }
      quitState.triggered = true;
      ulog('info', `installing ${quitState.version} on quit — silent, AIOS reopens when it is done`);
      try {
        if (!nsis.install!(plan.silent, plan.runAfter)) ulog('error', 'the installer did not start');
      } catch (e) { ulog('error', `the installer did not start: ${String((e as Error)?.message ?? e)}`); }
    });
  }

  // Check on boot, then every 6h while the app stays open. The check auto-downloads; the
  // NATIVE OS notification is raised once per version by notifyReadyOnce (#183), not by
  // every check.
  /* CHECK ON REAL EVENTS, not only on elapsed time.
     Measured 2026-07-31: an install had been running 2.6 days on one process and a release
     published at 15:00 had produced no download by 17:51. The interval is not the mechanism — a
     `setInterval` runs on the process's own clock, which does not track wall time across sleep,
     and macOS App Nap coalesces timers in an idle backgrounded app. Neither the operator nor the
     developer can say WHEN it will fire, and an update whose arrival nobody can predict is one
     nobody waits for. Shortening the interval would not fix that; it would just poll harder.
     So: boot (already worked) · window focus · system wake · an explicit menu item. Each is a
     real event the OS delivers, and each answers a different question — "is there one?" versus
     "tell me when I come back". The interval stays as a backstop, no longer as the plan. */
  const lastCheck = lastCheckRef;   // shared with the menu handler registered above
  const MIN_GAP = 15 * 60 * 1000;   // never hammer the feed on rapid focus changes
  const check = (why: string, force = false): void => {
    const now = Date.now();
    if (!force && now - lastCheck.at < MIN_GAP) return;
    lastCheck.at = now;
    ulog('info', `checking (${why})`);
    void autoUpdater.checkForUpdates().catch(() => { /* offline / no release yet — silent */ });
  };
  check('boot', true);
  const timer = setInterval(() => check('interval'), SIX_HOURS);

  // Focus: the moment the operator comes back to the app is exactly when a pending update is
  // worth raising, and it is the event an interval cannot approximate.
  app.on('browser-window-focus', () => check('focus'));

  /* Wake: the event that was actually missed in the measurement above. A machine that slept two
     nights is precisely the case where the timer's clock and the wall clock disagree most. */
  try { powerMonitor.on('resume', () => check('system wake', true)); } catch { /* not available */ }


  app.on('before-quit', () => { clearInterval(timer); stopUnattended(); });
}

/* #183: the system notification, once per version. electron-updater emits 'update-downloaded'
   again on every check that finds the staged file, and the App checks on boot, focus, wake, the
   menu and every six hours, so the library's own notifying check raised it over and over. The
   version already announced is kept in userData so a restart does not raise it again either. */
function notifiedFile(): string { return path.join(app.getPath('userData'), 'update-notified.json'); }
function notifyReadyOnce(version: string): void {
  let last = '';
  try { last = parseNotified(fs.readFileSync(notifiedFile(), 'utf8')); } catch { /* none yet */ }
  if (!shouldNotifyUpdate(version, last)) return;
  try {
    if (!Notification.isSupported()) return;   // nothing shown: not remembered either, so a later run can still tell
    new Notification({ title: t('update.readyTitle'), body: t('update.readyBody', { name: app.getName(), version }) }).show();
  } catch { return; /* not shown: the pill in the window still shows it, and a later check may notify */ }
  try { fs.writeFileSync(notifiedFile(), JSON.stringify({ version })); } catch { /* shown once this run at least */ }
}

function attemptFile(): string { return path.join(app.getPath('userData'), 'unattended-install.json'); }
function attemptedVersion(): string {
  try { return String(JSON.parse(fs.readFileSync(attemptFile(), 'utf8')).version || ''); } catch { return ''; }
}

function stopUnattended(): void {
  if (unattended.timer) clearInterval(unattended.timer);
  unattended.timer = null;
  unattended.quietSince = 0;
  unattended.lastSampleAt = 0;
}

function syncUnattended(): void {
  const v = unattended.readyVersion;
  if (!app.isPackaged || !unattended.wanted || !v || !unattended.install) { stopUnattended(); return; }
  if (!mayAutoInstall(v, attemptedVersion())) {
    /* Already tried once and we are still here, so that install did not take. Never loop:
       the pill stays, and a person decides. */
    ulog('info', `unattended: ${v} was already tried once — leaving it to the pill`);
    stopUnattended();
    return;
  }
  if (unattended.timer) return;
  unattended.armedAt = Date.now();
  unattended.warned = false;
  unattended.lastBlocker = '';
  ulog('info', `unattended: ${v} is downloaded — installing at the first quiet moment`);
  unattended.timer = setInterval(sampleUnattended, SAMPLE_MS);
}

function sampleUnattended(): void {
  const now = Date.now();
  let step;
  try {
    step = installStep({
      busy: busyNow(),
      /* The registry, the effective statuses (a permission prompt a session's own terminal reported, even one the
         panel's scope filter hides: busyNow() no longer counts it as busy) and what the panel shows. Any one of them
         saying "waiting" keeps the install off. */
      statuses: [...listRunningAgents().map((a) => a.status), ...effectiveSessions(listRunningAgents()).map((a) => a.status), ...lastPanelStatuses()],
      heldSends: heldSendCount(),
      idleSec: powerMonitor.getSystemIdleTime(),
    }, { quietSince: unattended.quietSince, lastSampleAt: unattended.lastSampleAt }, now);
  } catch (e) {
    ulog('error', `unattended: could not read the machine state — ${String((e as Error)?.message ?? e)}`);
    unattended.quietSince = 0;
    unattended.lastSampleAt = now;
    return;
  }
  unattended.quietSince = step.quietSince;
  unattended.lastSampleAt = now;
  const b = step.blocker || '';
  if (b !== unattended.lastBlocker) {
    ulog('info', `unattended: ${b ? `waiting — ${b}` : 'quiet, counting'}`);
    unattended.lastBlocker = b;
  }
  if (!unattended.warned && now - unattended.armedAt > NEVER_QUIET_WARN_MS) {
    unattended.warned = true;
    ulog('error', `unattended: ${unattended.readyVersion} has waited 12 h for a quiet moment (last: ${b || 'quiet'}) — still waiting; the pill installs it now`);
  }
  if (!step.install) return;
  const v = unattended.readyVersion;
  try { fs.writeFileSync(attemptFile(), JSON.stringify({ version: v, at: now }) + '\n'); } catch (e) {
    /* Without the record a failed install could loop. Not installing is the safe side. */
    ulog('error', `unattended: could not record the attempt — not installing: ${String((e as Error)?.message ?? e)}`);
    stopUnattended();
    return;
  }
  ulog('info', `unattended: quiet — restarting to install ${v}`);
  stopUnattended();
  unattended.install?.();
}
