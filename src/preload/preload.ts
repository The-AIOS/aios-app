import { contextBridge, ipcRenderer, webUtils } from 'electron';
// types only: nothing from core is bundled into the preload
import type { ChatStatus } from '../core/chatEvents';
import type { SlashCommand } from '../core/slashCommands';
import type { ChatItem } from '../core/transcriptChat';
import type { TuiPromptKind, TuiOption } from '../core/tuiPrompt';

/* #382: what this page last put into each terminal. Everything it types goes through ptyWrite or ptyRun below, so nothing can be
   missed here. `enterAt`: when a lone Enter went in, 0 when anything else came after it (a key, a paste, a drop, a text the App
   types). `n` tells two inputs apart. The terminal's own answers (focus, cursor position, device, mode, colours) are no input. */
const ptyInputs = new Map<number, { n: number; enterAt: number }>();
const PTY_ANSWER = /\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[[?>][\d;]*c|\x1b\[\?[\d;]*\$y|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
function notePtyInput(id: number, data: string): void {
  const typed = String(data).replace(PTY_ANSWER, '');
  if (typed) ptyInputs.set(id, { n: (ptyInputs.get(id)?.n ?? 0) + 1, enterAt: typed === '\r' ? Date.now() : 0 });
}

/* A native tab-menu row: a pick, a separator (`value: '-'`), or a submenu (`items`). */
type TabMenuRow = { label: string; value?: string; items?: TabMenuRow[] };

/** One row of the Connectors card. Mirrors main/connectors.ts ConnectorRow. */
type ConnRow = {
  id: string; service: string; value: string;
  state: 'connected' | 'drift' | 'needs-key' | 'needs-install' | 'available';
  detail: string[]; connect: 'one-click' | 'needs-key' | 'guided';
  canConnect: boolean; hint?: string; pending: string[]; custom: boolean; tracked: boolean; docs?: string;
};
type ConnResult = { ok: boolean; error?: string; row?: ConnRow };

/** Events on 'chatSkin:event'. `reset` empties the view (before a backfill or on a file change);
 *  `items` upserts by uuid; `prompt` with kind null means the terminal dialog is gone. A prompt that
 *  carries `options` (and usually `question`) was read well enough to draw as buttons: each option has the
 *  `key` that picks it, which the card writes to the pty ONLY on the operator's click or key. `refresh`
 *  marks the same dialog with its cursor moved (new `selected`/`key`s), not a new dialog. `stream` is the
 *  reply being written, read off the screen (core/screenStream): a string is the preview so far, null is
 *  "nothing is being written now" (keep the preview frozen), and `adopt` names the transcript item that IS
 *  the previewed message (it arrives in the next `items` event and takes the preview's place). */
type ChatSkinEvent = { paneId: number; sid?: string } & (
  | { type: 'reset' }
  | { type: 'span'; earlier: boolean }
  | { type: 'earlier'; items: ChatItem[]; more: boolean }
  | { type: 'items'; items: ChatItem[] }
  | { type: 'turn'; open: boolean }
  | { type: 'usage'; contextTokens?: number; model?: string }
  | { type: 'prompt'; kind: TuiPromptKind | null; hint?: string; question?: string; header?: string; options?: TuiOption[]; refresh?: boolean }
  | { type: 'stream'; text: string; anchor: string; headCut: boolean }
  | { type: 'stream'; text: null; adopt?: string }
  | { type: 'missing' }
  | { type: 'error'; code: string }
);


/** The renderer's window into the shell — PTY now; pickers/watchers/state next. */
contextBridge.exposeInMainWorld('glassShell', {
  /* The real filesystem path of a File from an OS drag. Electron REMOVED File.path in v32,
     so this is the only way to resolve a Finder drop — without it, external drags look
     like they work and then do nothing. */
  pathForFile: (f: File): string => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  /* The drop IS the consent to read those files. Takes File objects (a page only gets real ones from
     a user's drag or a file picker) and sends their paths; a string path from the page is never
     accepted as a grant. */
  grantDroppedFiles: (files: File[]): Promise<boolean> => {
    const paths = (files || []).map((f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } }).filter(Boolean);
    return ipcRenderer.invoke('fs:grantDropped', paths);
  },
  addFolderPath: (p: string): Promise<string | { refused: string; path: string } | null> => ipcRenderer.invoke('fs:addFolderPath', p),
  ptySpawn: (opts: { cols: number; rows: number; cmd?: string; cwd?: string; name?: string; noProfile?: boolean; bus?: boolean; behind?: boolean; mustCwd?: boolean }): Promise<number> => ipcRenderer.invoke('pty:spawn', opts),
  /* App self-update. `updater.ts` has emitted on `shell:updater` since it was written and
     NOTHING listened — its own comment called the renderer surface a "future" one. These
     three lines are that surface's whole cost. */
  onUpdater: (cb: (m: { channel: string; payload?: unknown }) => void): void => {
    ipcRenderer.on('shell:updater', (_e, m) => cb(m));
  },
  updaterCheck: (): Promise<unknown> => ipcRenderer.invoke('updater:check'),
  updaterInstall: (): Promise<unknown> => ipcRenderer.invoke('updater:quitAndInstall'),
  /** Linux: open the releases page for an update the App offers and never installs (core/updateMode.ts). */
  updaterOpenDownload: (): Promise<unknown> => ipcRenderer.invoke('updater:openDownload'),
  /** Unattended mode on/off, so main may install a downloaded update at a quiet moment (core/autoInstall.ts). */
  updaterUnattended: (on: boolean): Promise<unknown> => ipcRenderer.invoke('updater:unattended', on),
  /* CHAT SKIN — a chat view over a terminal tab. The tab's pty stays the only session; main follows
     its transcript file live and reports what the TUI is waiting on. `paneId` is the pty id.
     chatStatus is the usage bar. The statusline payload is global (the last one ANY session wrote), so the tab passes its own
     session id: model/effort/context come back only when the payload is that session's (`sessionMatch`), the account's
     5-hour/weekly numbers always. */
  chatSkinWatch: (paneId: number, sessionId: string | null): Promise<{ ok: true; file: string } | { ok: false; error: string }> => ipcRenderer.invoke('chatSkin:watch', paneId, sessionId),
  chatSkinUnwatch: (paneId: number): Promise<void> => ipcRenderer.invoke('chatSkin:unwatch', paneId),
  /** Ask for the window of transcript lines just above what the view has (answered as an `earlier` event; ok:false = nothing to answer with). */
  chatSkinEarlier: (paneId: number): Promise<{ ok: boolean }> => ipcRenderer.invoke('chatSkin:earlier', paneId),
  /** What the pane's terminal shows right now (plain text): the dialog detector reads screens, not the raw stream. */
  chatSkinScreen: (paneId: number, text: string): void => { ipcRenderer.send('chatSkin:screen', paneId, text); },
  onChatSkinEvent: (cb: (ev: ChatSkinEvent) => void): void => { ipcRenderer.on('chatSkin:event', (_e, ev) => cb(ev)); },
  chatStatus: (sessionId: string | null): Promise<ChatStatus> => ipcRenderer.invoke('chat:status', sessionId),
  /* Claude Code's voice setting (global, ~/.claude/settings.json): the chat view's mic reads it and never changes it. */
  chatVoice: (): Promise<{ enabled: boolean; mode: string }> => ipcRenderer.invoke('chat:voice'),
  /* The session's folder and its git branch + uncommitted count, for the chat bar. */
  chatWhere: (sessionId: string | null): Promise<{ cwd: string | null; branch: string | null; changes: number }> => ipcRenderer.invoke('chat:where', sessionId),
  /* The chat composer's slash popup: the rows for what is in the box (built-in, project, user and plugin commands, ranked), [] for no popup. */
  slashCommands: (cwd: string | null, text: string): Promise<SlashCommand[]> => ipcRenderer.invoke('slashCommands:list', cwd, text),
  chatBusFrom: (text: string, ts?: string): Promise<{ from: string } | null> => ipcRenderer.invoke('chat:busFrom', text, ts),
  chatMention: (sessionId: string | null, before: string): Promise<{ start: number; rows: { path: string; dir: boolean }[] } | null> => ipcRenderer.invoke('chat:mention', sessionId, before),
  /* An image pasted or dragged from a browser has no path: main saves the bytes to a temp file it names and returns that
     path (null when refused: not a png/jpeg/gif/webp, empty, or too big). The renderer inserts the path in the box. */
  chatSavePastedImage: (bytes: ArrayBuffer, mime: string): Promise<string | null> => ipcRenderer.invoke('chatFiles:savePastedImage', bytes, mime),
  chatSaveClipboardImage: (): Promise<string | null> => ipcRenderer.invoke('chatFiles:saveClipboardImage'),
  ptyWrite: (id: number, data: string) => { notePtyInput(id, data); ipcRenderer.send('pty:write', { id, data }); },
  ptyInput: (id: number): { n: number; enterAt: number } | null => ptyInputs.get(id) ?? null,
  /* #382: true only when the session's last turn ended by itself after `since`, in this terminal and nowhere else. */
  turnEnded: (id: number, sessionId: string, since: number): Promise<boolean> => ipcRenderer.invoke('session:turnEnded', { id, sessionId, since }),
  programStatus: (sessionId: string, data: string, at: number) => ipcRenderer.send('pty:programStatus', { sessionId, data, at }),
  paneSessions: (ids: string[]) => ipcRenderer.send('panes:sessions', ids),
  speakable: (sessionId: string): Promise<{ text: string; lang: string }> => ipcRenderer.invoke('session:speakable', sessionId),
  copyLastAnswer: (sessionId: string): Promise<number> => ipcRenderer.invoke('session:copyLastAnswer', sessionId),
  sessionHolder: (cmd: string): Promise<{ name: string; pid: number; inApp: boolean; pane?: number; attach?: string } | null> => ipcRenderer.invoke('session:holder', cmd),
  sessionOwnName: (sessionId: string): Promise<string> => ipcRenderer.invoke('session:ownName', sessionId),
  sessionIsLive: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('session:isLive', sessionId),
  ptyResize: (id: number, cols: number, rows: number) => ipcRenderer.send('pty:resize', { id, cols, rows }),
  ptyKill: (id: number) => ipcRenderer.send('pty:kill', { id }),
  /** The terminals main still runs, for a page that came back after its process died (main/viewRecovery.ts). */
  ptyLive: (): Promise<Array<{ id: number; pid: number; name: string; cmd: string; cwd: string; modes: string; tail: string }>> => ipcRenderer.invoke('pty:live'),
  onPtyData: (cb: (m: { id: number; data: string }) => void) => ipcRenderer.on('pty:data', (_e, m) => cb(m)),
  onPtyExit: (cb: (m: { id: number; exitCode: number }) => void) => ipcRenderer.on('pty:exit', (_e, m) => cb(m)),
  // panel bridge: panel iframe ⇄ main PanelHost
  panelSend: (msg: unknown) => ipcRenderer.send('panel:msg', msg),
  onPanelPost: (cb: (msg: unknown) => void) => ipcRenderer.on('panel:post', (_e, m) => cb(m)),
  // shell intents: main → renderer (open terminals, files, ask modal, toasts)
  onIntent: (cb: (m: { kind: string; [k: string]: unknown }) => void) => ipcRenderer.on('shell:intent', (_e, m) => cb(m)),
  /** The page's script ran to the end, so its intent handler exists: the bus may hand it requests (main/viewHealth). */
  viewReady: (): void => ipcRenderer.send('shell:viewReady'),
  /** The tab groups, for the menu bar icon's menu (macOS): [{ name, color, members: session names }]. */
  menuBarGroups: (groups: unknown): void => ipcRenderer.send('menuBar:groups', groups),
  /* Ask panel destinations (a live session, an agent) — the same inbox request the quick bar writes. */
  askDestinations: () => ipcRenderer.invoke('ask:destinations'),
  /** The agent a hat line names, if a file agents/**\/<name>.md exists: its purpose and bundle folder (#109). */
  hatAgent: (name: string): Promise<{ name: string; desc: string; group: string } | null> => ipcRenderer.invoke('hat:agent', name),
  /** Every agent a hat line may name, by the same rule (#109). */
  hatAgents: (): Promise<Array<{ name: string; desc: string; group: string }>> => ipcRenderer.invoke('hat:agents'),
  /** What a team's plan says now, and the launch of the plan with this hash, on the operator's click only (#187). */
  teamCheck: (team: string): Promise<unknown> => ipcRenderer.invoke('team:check', team),
  teamLaunch: (team: string, hash: string): Promise<unknown> => ipcRenderer.invoke('team:launch', team, hash),
  askSend: (dest: { kind: string; name: string }, text: string) => ipcRenderer.invoke('ask:send', dest, text),
  // vault-scoped fs for explorer + viewers
  fsList: (rel: string): Promise<{ name: string; dir: boolean; path: string; mtime: number }[]> => ipcRenderer.invoke('fs:list', rel),
  // explorer sort prefs — per-folder overrides + master default (.glass/state.json)
  sortState: (): Promise<{ master: string; overrides: Record<string, string> }> => ipcRenderer.invoke('fs:sortState'),
  setSort: (folder: string, mode: string): Promise<{ master: string; overrides: Record<string, string> }> => ipcRenderer.invoke('fs:setSort', folder, mode),
  setMasterSort: (mode: string): Promise<{ master: string; overrides: Record<string, string> }> => ipcRenderer.invoke('fs:setMasterSort', mode),
  ptyCwd: (id: number): Promise<string | null> => ipcRenderer.invoke('pty:cwd', id),
  fsRead: (p: string): Promise<{ path: string; content: string | null; unreadable?: 'binary' | 'large'; size?: number } | null> => ipcRenderer.invoke('fs:read', p),
  resolveNote: (name: string): Promise<string | null> => ipcRenderer.invoke('fs:resolveNote', name),
  resolveFile: (cand: string, base?: string): Promise<string | null> => ipcRenderer.invoke('fs:resolveFile', cand, base),
  dirtyLines: (abs: string): Promise<Array<[number, number]>> => ipcRenderer.invoke('fs:dirtyLines', abs),
  resolveFiles: (cands: string[], base?: string): Promise<{ open: Record<string, string>; reveal: Record<string, string> }> => ipcRenderer.invoke('fs:resolveFiles', cands, base),
  /* The chat's resolver: like resolveFiles (same cleaning, one batch) but inside the allowed roots only, folders count,
     and each hit says which it is. Kept apart so the terminal's {open, reveal} reply never changes shape. */
  resolvePaths: (cands: string[], base?: string): Promise<Record<string, { abs: string; dir: boolean }>> => ipcRenderer.invoke('fs:resolvePaths', cands, base),
  /* One flag only, and a diagnostic one: AIOS_NO_WEBGL disables the GPU renderer so a
     rendering artifact can be attributed or ruled out. Deliberately not the whole env. */
  env: { AIOS_NO_WEBGL: process.env.AIOS_NO_WEBGL || '' },
  /* The host platform, so the renderer can quote pane commands for the RIGHT shell (PowerShell
     on win32 doubles a single-quote, POSIX shells escape it) and render/compare Windows paths.
     A plain string ('win32' | 'darwin' | 'linux'); the renderer has no other way to know. */
  platform: process.platform,
  /* The installed version. Sits beside `platform` in spirit — a fact about the running app that
     the renderer has no other way to learn, and that it needs at launch to answer "did we just
     update?" without asking the network. */
  appVersion: (): Promise<string> => ipcRenderer.invoke('shell:appVersion'),
  claudeStores: (): Promise<Record<string, string>> => ipcRenderer.invoke('claude:stores'),
  claudeSetKeys: (): Promise<Record<string, boolean>> => ipcRenderer.invoke('claude:setKeys'),
  updaterCheckNow: (): Promise<{ ok: boolean; version?: string; current: string; message?: string; offer?: boolean }> => ipcRenderer.invoke('updater:checkNow'),
  onClaudeConfigChanged: (cb: (c: unknown) => void) => ipcRenderer.on('shell:claudeConfigChanged', (_e, c) => cb(c)),
  // keep-awake: main owns the decision and the blocker; the renderer shows state + sends intent.
  tabMenu: (items: TabMenuRow[]): Promise<string | null> => ipcRenderer.invoke('tab:menu', items),
  caffeinateState: (): Promise<unknown> => ipcRenderer.invoke('caffeinate:state'),
  caffeinateToggle: (): Promise<unknown> => ipcRenderer.invoke('caffeinate:toggle'),
  caffeinateLid: (mode: 'always' | 'plugged' | 'off', prompt: string): Promise<unknown> => ipcRenderer.invoke('caffeinate:lid', mode, prompt),
  caffeinateLidRemove: (prompt: string): Promise<unknown> => ipcRenderer.invoke('caffeinate:lidRemove', prompt),
  onCaffeinate: (cb: (s: unknown) => void) => ipcRenderer.on('shell:caffeinate', (_e, s) => cb(s)),
  menuShortcuts: (): Promise<Array<{ group: string; label: string; accel: string }>> => ipcRenderer.invoke('menu:shortcuts'),
  locateSessions: (ids: string[]): Promise<Record<string, { exists: boolean; live: boolean }>> => ipcRenderer.invoke('sessions:locate', ids),
  resumableSessions: (): Promise<{ items: Array<{ id: string; name: string; proj: string; at: number }>; total: number; named: number; unnamed: number }> =>
    ipcRenderer.invoke('sessions:resumable'),
  ptyRun: (id: number, cmd: string): Promise<boolean> => { notePtyInput(id, cmd); return ipcRenderer.invoke('pty:run', { id, cmd }); },
  /* The renderer tells the bus whether a send actually landed, so a request that
     cannot be delivered here is retired at once instead of waiting out a verification window. */
  busSendResult: (name: string, ok: boolean, reason: string): void => { ipcRenderer.send('bus:sendResult', { name, ok, reason }); },
  /* What a `closeByName` actually did: how many tabs it closed, and how many it left because a command
     is still running in their shell. The bus logs and settles the kill request on this, not on hope. */
  busCloseResult: (ask: string, closed: number, busy: { shell: number; child: number }[], refused: boolean): void => { ipcRenderer.send('bus:closeResult', { ask, closed, busy, refused }); },
  /** Pane handles → `{ shell, child }` (child 0: the shell is idle), or null when it cannot be told. */
  ptyBusy: (paneIds: number[]): Promise<Record<number, { shell: number; child: number } | null>> => ipcRenderer.invoke('pty:busy', paneIds),
  /* #81 — the operator is writing in this session's pane: the bus holds its message (commandBus). */
  busComposing: (name: string, composing: boolean): void => { ipcRenderer.send('bus:composing', { name, composing }); },
  vaultRoot: (): Promise<string | null> => ipcRenderer.invoke('shell:vaultRoot'),
  fsWrite: (p: string, content: string): Promise<boolean> => ipcRenderer.invoke('fs:write', p, content),
  /** Save a note against the disk now (#159): merges an agent's change, or reports a conflict and writes nothing. */
  fsSaveMerged: (p: string, base: string, mine: string, prefer?: 'mine', keepOnConflict?: boolean): Promise<{ ok: boolean; conflict?: boolean; disk?: string | null; content?: string; merged?: boolean; copy?: string | null }> => ipcRenderer.invoke('fs:saveMerged', p, base, mine, prefer, keepOnConflict),
  /** A save conflict's other version, written beside the note as a new file that never overwrites anything (#159). */
  fsWriteConflictCopy: (p: string, content: string): Promise<string | null> => ipcRenderer.invoke('fs:writeConflictCopy', p, content),
  setupCheck: (): Promise<{ id: string; label: string; status: 'pass' | 'warn' | 'fail'; message: string; repairHint?: string; repairCmd?: string; canRepair: boolean }[]> => ipcRenderer.invoke('setup:check'),
  // doctor: run a check's headless repair, then re-run the same check as proof
  doctorRepair: (id: string): Promise<{ id: string; label: string; status: 'pass' | 'warn' | 'fail'; message: string; repairHint?: string; repairCmd?: string; canRepair: boolean } | null> => ipcRenderer.invoke('doctor:repair', id),
  /* Finish setup: skills → plugin → spawn → hooks, run by the App and re-checked; stops at the first
     that does not come back green (`stoppedAt`), leaving the rest as they were. */
  finishSetup: (): Promise<{ results: { id: string; label: string; status: 'pass' | 'warn' | 'fail'; message: string; repairHint?: string; canRepair: boolean }[]; ok: boolean; stoppedAt?: string; reason?: string }> => ipcRenderer.invoke('doctor:finishSetup'),
  // the wiring still missing, each with ONE pasteable line (no `!`, no wrap) — the Next steps fallback
  wiringLeft: (): Promise<{ id: string; label: string; message: string; cmd?: string }[]> => ipcRenderer.invoke('doctor:wiringLeft'),
  // the Health card's rows (framework · vault · account · skills · claude · gh)
  /* "Having issues?" — the triage entry. Returns the next ACTION per failing check (run a
     command / open the vendor page / send a report), never a screen of findings. */
  doctorTriage: (): Promise<{
    items: { checkId: string; kind: 'run' | 'open' | 'support'; cmd?: string; url?: string; via?: string; message?: string }[];
    supportOnly: boolean; report: string;
  }> => ipcRenderer.invoke('doctor:triage'),
  doctorHealth: (): Promise<{ id: string; label: string; status: 'pass' | 'warn' | 'fail'; message: string; repairHint?: string; repairCmd?: string; canRepair: boolean }[]> => ipcRenderer.invoke('doctor:health'),
  routineHealth: (): Promise<Array<{ name: string; status: string; state?: string; detail?: string; writtenAt?: number; validUntil?: number; why?: string }>> => ipcRenderer.invoke('health:routines'),
  // #91 — sidebar boards (~/.aios/boards/<name>/index.html), rendered through the aios-board: protocol
  listBoards: (): Promise<Array<{ name: string; title: string; url: string; mtimeMs: number; validForS: number; status: 'fresh' | 'stale'; configError?: string }>> => ipcRenderer.invoke('boards:list'),
  // #424 — whether the framework has /aios:card
  canAddCard: (): Promise<boolean> => ipcRenderer.invoke('boards:canAdd'),
  // #220 — the primary session's name while the sidebar should offer to make its avatar, else ''
  avatarInvite: (): Promise<string> => ipcRenderer.invoke('boards:avatarInvite'),
  // Connectors card: list / connect / disconnect / add one the framework does not bundle
  connectorsList: (): Promise<{ rows: ConnRow[]; foreign: { id: string }[]; other: { id: string; custom: boolean; tracked: boolean }[] }> => ipcRenderer.invoke('connectors:list'),
  connectorsConnect: (id: string, answers?: Record<string, string>): Promise<ConnResult> => ipcRenderer.invoke('connectors:connect', id, answers),
  connectorsDisconnect: (id: string): Promise<ConnResult> => ipcRenderer.invoke('connectors:disconnect', id),
  connectorsFix: (id: string): Promise<ConnResult> => ipcRenderer.invoke('connectors:fix', id),
  connectorsDelete: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('connectors:delete', id),
  connectorsAddCustom: (input: string, service?: string): Promise<ConnResult & { id?: string }> => ipcRenderer.invoke('connectors:addCustom', input, service),
  // the Onboarding flow: sequenced onboarding stepper (steps + which one is active)
  onboardingState: (): Promise<{ steps: { id: string; done: boolean; state: 'done' | 'active' | 'locked'; required: string[]; optional: string[]; skipped?: boolean; checks: { id: string; label: string; status: 'pass' | 'warn' | 'fail'; message: string; repairHint?: string; repairCmd?: string; canRepair: boolean }[] }[]; current: number; finishPending?: string[] }> => ipcRenderer.invoke('onboarding:state'),
  onboardingSkip: (id: string): Promise<unknown> => ipcRenderer.invoke('onboarding:skip', id),
  // PAT lane of the GitHub step — stored via git's credential helper, never echoed
  onboardingStorePat: (pat: string): Promise<'verified' | 'unverified' | 'failed'> => ipcRenderer.invoke('onboarding:storePat', pat),
  // starter packs (the Onboarding persona step): list + apply (seeds .glass/state.json)
  starterPacks: (): Promise<{ id: string; tasks: string[]; agents: string[] }[]> => ipcRenderer.invoke('starter:packs'),
  starterApply: (id: string): Promise<{ id: string; tasks: number; agents: string[] } | null> => ipcRenderer.invoke('starter:apply', id),
  // Agent/Skill Designer: compose file + registry entry for live preview + save
  designerCatalog: (kind: string): Promise<{ found: boolean; list: { name: string; description: string; group: string; path: string; custom: boolean }[]; untagged?: string[] }> => ipcRenderer.invoke('designer:catalog', kind),
  taskHandoff: (prompt: string, name?: string): Promise<string | { error: string }> => ipcRenderer.invoke('task:handoff', { prompt, name }),
  askName: (intent: string, panes?: string[]): Promise<string> => ipcRenderer.invoke('ask:name', intent, panes),
  askUnique: (name: string, panes?: string[]): Promise<string> => ipcRenderer.invoke('ask:unique', name, panes),
  designerHandoff: (req: { kind: string; fields: { name: string; description: string; keywords?: string; tier?: string; body: string }; mode: string; targetPath?: string }): Promise<{ file: string; prompt: string } | { error: string } | null> => ipcRenderer.invoke('designer:handoff', req),
  designerRead: (relPath: string): Promise<{ description: string; body: string } | null> => ipcRenderer.invoke('designer:read', relPath),
  designerBrief: (req: { kind: string; fields: { name: string; description: string; keywords?: string; tier?: string; body: string }; mode: string; templatePath?: string; targetPath?: string }): Promise<string> => ipcRenderer.invoke('designer:brief', req),
  shellConfig: (): Promise<{ claudeCmd: string; showHints: boolean; showNudges: boolean }> => ipcRenderer.invoke('shell:config'),
  protectedOpen: (): Promise<{ cmd: string; cwd: string; asksTrust?: boolean } | { refused: true; why: string }> => ipcRenderer.invoke('protected:open'),
  protectedReopen: (cmd: string): Promise<{ cmd: string; cwd: string } | { refused: true; why: string; unknown?: true } | null> => ipcRenderer.invoke('protected:reopen', cmd),
  nameHolder: (cmd: string): Promise<{ name: string; pid: number; inApp: boolean; attach?: string } | null> => ipcRenderer.invoke('shell:nameHolder', cmd),
  quickBarStatus: (): Promise<{ available: boolean; shortcut: string; held: string; ok: boolean }> => ipcRenderer.invoke('quickBar:status'),
  setSetting: (key: string, value: unknown): Promise<{ claudeCmd: string; showHints: boolean; showNudges: boolean }> => ipcRenderer.invoke('shell:setSetting', key, value),
  claudeConfig: (): Promise<{ account: string; model: string; mode: string; remoteControl: boolean; autoUpdates: boolean; outputStyle: string; reduceMotion: boolean; switchModelsOnFlag: boolean; claudeInChrome: boolean; copyOnSelect: boolean; diffPanel: boolean; agentPushNotif: boolean; inputNeededNotif: boolean; awaySummary: boolean; autoCompact: boolean }> => ipcRenderer.invoke('claude:config'),
  claudeSet: (key: string, value: unknown): Promise<{ account: string; model: string; mode: string; remoteControl: boolean; autoUpdates: boolean; outputStyle: string; reduceMotion: boolean; switchModelsOnFlag: boolean; claudeInChrome: boolean; copyOnSelect: boolean; diffPanel: boolean; agentPushNotif: boolean; inputNeededNotif: boolean; awaySummary: boolean; autoCompact: boolean }> => ipcRenderer.invoke('claude:set', key, value),
  outputStyles: (): Promise<string[]> => ipcRenderer.invoke('claude:outputStyles'),
  modelOptions: (): Promise<{ label: string; value: string }[]> => ipcRenderer.invoke('claude:modelOptions'),
  recommendedModel: (): Promise<{ label: string; value: string }> => ipcRenderer.invoke('claude:recommendedModel'),
  rankPinnedModel: (pinned: string): Promise<string> => ipcRenderer.invoke('claude:rankPinnedModel', pinned),
  phase1Script: (): Promise<string | { refused: string }> => ipcRenderer.invoke('aios:phase1'),   // #265: a refusal is words
  trustDir: (dir: string): Promise<boolean> => ipcRenderer.invoke('aios:trustDir', dir),
  prepareSetupCwd: (): Promise<{ dir: string; partialClone: boolean } | { refused: string }> => ipcRenderer.invoke('aios:prepareSetupCwd'),
  /* #200: the star ask in What's New. */
  starCheck: (): Promise<{ kind: 'none' } | { kind: 'ask'; repos: string[] } | { kind: 'link'; repos: string[]; urls: string[] }> => ipcRenderer.invoke('star:check'),
  starStar: (): Promise<{ starred: string[]; failed: string[] } | null> => ipcRenderer.invoke('star:star'),
  starDecline: (): Promise<boolean> => ipcRenderer.invoke('star:decline'),
  starShown: (): Promise<boolean> => ipcRenderer.invoke('star:shown'),
  starOpen: (): Promise<boolean> => ipcRenderer.invoke('star:open'),
  bannerScript: (m: { ok: string; okSub: string; fail: string; failSub: string }): Promise<string> => ipcRenderer.invoke('aios:banner', m),
  readiness: (): Promise<{ claude: boolean; framework: boolean; vault: boolean; signedIn: boolean; ready: boolean }> => ipcRenderer.invoke('aios:readiness'),
  addFrequent: (task: { label: string; kind: string; target: string; hint?: string; assignment?: string }): Promise<unknown[]> => ipcRenderer.invoke('aios:addFrequent', task),
  removeFrequent: (id: string): Promise<unknown[]> => ipcRenderer.invoke('aios:removeFrequent', id),
  setAutoUpdates: (on: boolean): Promise<boolean> => ipcRenderer.invoke('shell:setAutoUpdates', on),
  countStatus: (): Promise<{ on: boolean; ask: boolean; dnt: boolean }> => ipcRenderer.invoke('count:status'),   // #366
  countSet: (on: boolean): Promise<{ on: boolean; ask: boolean; dnt: boolean }> => ipcRenderer.invoke('count:set', on === true),
  countClosed: (): Promise<{ on: boolean; ask: boolean; dnt: boolean }> => ipcRenderer.invoke('count:closed'),
  permissionModes: (): Promise<string[]> => ipcRenderer.invoke('claude:permissionModes'),
  frameworkPath: (): Promise<{ value: string; resolved: string; source: string }> => ipcRenderer.invoke('shell:frameworkPath'),
  setFrameworkPath: (v: string): Promise<{ value: string; resolved: string; source: string }> => ipcRenderer.invoke('shell:setFrameworkPath', v),
  fsRoots: (): Promise<{ framework: string | null; vault: string | null; workspace: { path: string; name: string }[] }> => ipcRenderer.invoke('fs:roots'),
  addFolder: (): Promise<string | { refused: string; path: string } | null> => ipcRenderer.invoke('fs:addFolder'),
  removeFolder: (p: string): Promise<boolean> => ipcRenderer.invoke('fs:removeFolder', p),
  claudeLanguage: (): Promise<{ local: string | null; elsewhere: string | null; suggest: { value: string | null } | null }> => ipcRenderer.invoke('claude:language'),
  setClaudeLanguage: (v: string | null): Promise<boolean> => ipcRenderer.invoke('claude:setLanguage', v),
  aiosLists: (): Promise<{ agents: unknown[]; commands: unknown[]; skills: unknown[]; frequent: unknown[]; running: unknown[]; suggestions: unknown[] }> => ipcRenderer.invoke('aios:lists'),
  aiosStampSuggestion: (raw: string): Promise<boolean> => ipcRenderer.invoke('aios:stampSuggestion', raw),
  fsIndex: (): Promise<{ name: string; path: string; root: string }[]> => ipcRenderer.invoke('fs:index'),
  aiosPlugins: (): Promise<{ catalog: unknown[]; installed: unknown[]; marketplaces: unknown[] }> => ipcRenderer.invoke('aios:plugins'),
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('shell:openExternal', url),
  openCommunity: (): Promise<boolean> => ipcRenderer.invoke('shell:openCommunity'),   // #367
  sessionSignal: (pid: number, sig: string): Promise<boolean> => ipcRenderer.invoke('session:signal', { pid, sig }),
  notesGet: (name: string): Promise<{ t: string; ts: number }[]> => ipcRenderer.invoke('notes:get', name),
  notesCounts: (): Promise<Record<string, number>> => ipcRenderer.invoke('notes:counts'),
  openDevTools: (): Promise<boolean> => ipcRenderer.invoke('shell:devtools'),
  /** Pane handles → the live session running under each pane's pty. Exact identity, where a
   *  name cannot be: two live sessions may share a name. */
  sessionUnder: (paneIds: number[]): Promise<Record<number, { name: string; id: string; pid: number }>> =>
    ipcRenderer.invoke('session:under', paneIds),
  setPrimary: (name: string): Promise<{ ok: boolean; name: string }> => ipcRenderer.invoke('shell:setPrimary', name),
  primaryIdentity: (): Promise<{ rows: { name: string; role: string }[]; name: string; stale: boolean; stored: string }> => ipcRenderer.invoke('shell:primaryIdentity'),
  setPrimaryIdentity: (name: string): Promise<{ ok: boolean; name: string; stale: boolean }> => ipcRenderer.invoke('shell:setPrimaryIdentity', name),
  accountsList: (): Promise<{ accounts: { email: string; label: string; note: string; state: string; current: boolean; canSwitch: boolean }[]; error: string }> => ipcRenderer.invoke('accounts:list'),
  accountsSwap: (email: string): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('accounts:swap', email),
  /* #430: the framework's rotation setting (where the watcher rotates, on or off). null: this framework has none. */
  rotationGet: (): Promise<unknown> => ipcRenderer.invoke('rotation:get'),
  /** #313: whether the self-update session main asked for actually opened (the run is marked only then). */
  pairRunOpened: (appVersion: string, opened: boolean): void => ipcRenderer.send('pair:opened', { appVersion, opened }),
  rotationSet: (change: { fiveHour?: number; sevenDay?: number; enabled?: boolean }): Promise<{ ok: boolean; setting: unknown; message: string }> => ipcRenderer.invoke('rotation:set', change),
  notesAdd: (name: string, note: string): Promise<{ t: string; ts: number }[]> => ipcRenderer.invoke('notes:add', name, note),
  notesDel: (name: string, index: number): Promise<{ t: string; ts: number }[]> => ipcRenderer.invoke('notes:del', name, index),
  fsGit: (): Promise<{ files: Record<string, string>; dirty: string[]; repos: string[]; slow: string[] }> => ipcRenderer.invoke('fs:git'),
  revealInOS: (p: string): Promise<boolean> => ipcRenderer.invoke('shell:reveal', p),
  /* Open a local file OUTSIDE the app — the system's default handler, never the in-app browser
     pane. Takes a PATH, not a URL: main validates it against the allowed roots and builds the
     file:// URL itself, so the renderer cannot name an arbitrary target. Resolves false when the
     path is refused or missing, which the caller must actually report. */
  openPathExternal: (p: string): Promise<boolean> => ipcRenderer.invoke('shell:openPathExternal', p),
  setZoom: (factor: number): Promise<number> => ipcRenderer.invoke('shell:zoom', factor),
  readText: (): Promise<string> => ipcRenderer.invoke('shell:readText'),
  copyText: (t: string): Promise<boolean> => ipcRenderer.invoke('shell:copyText', t),
  reportSnapshot: (name: string, text: string): Promise<string> => ipcRenderer.invoke('feedback:snapshot', name, text),
  copyPlainText: (t: string, cols: number): Promise<boolean> => ipcRenderer.invoke('shell:copyPlainText', t, cols),
  htmlToPng: (p: string): Promise<{ out: string; w: number; h: number } | null> => ipcRenderer.invoke('html:toPng', p),
  onFsEvent: (cb: (m: { dirs: string[] }) => void) => ipcRenderer.on('shell:fsEvent', (_e, m) => cb(m)),
  /* #177: one open file, watched through its real folder; changes arrive as shell:fileChanged. */
  fsWatchFile: (p: string): Promise<boolean> => ipcRenderer.invoke('fs:watchFile', p),
  /* #75: start or stop recording one pane's raw output; resolves to the recording's path. */
  ptyRecord: (id: number, on: boolean, name: string, cols: number, rows: number): Promise<{ file: string }> => ipcRenderer.invoke('pty:record', { id, on, name, cols, rows }),
  fsUnwatchFile: (p: string): Promise<void> => ipcRenderer.invoke('fs:unwatchFile', p),
  fsUnwatchAll: (): Promise<void> => ipcRenderer.invoke('fs:unwatchAll'),
  onFileChanged: (cb: (m: { path: string }) => void) => ipcRenderer.on('shell:fileChanged', (_e, m) => cb(m)),
  /* Contract 5: a local image in a note a SESSION opened, as the checked file's bytes, or null when
     a request for it would not pass the note's own checks. */
  busImageBytes: (p: string): Promise<{ bytes: Uint8Array; type: string } | null> => ipcRenderer.invoke('bus:imageBytes', p),
  /** Contract 5: before "Open to edit", main checks the real file is still the one shown; null if not. */
  busRecheckSnapshot: (token: string): Promise<{ real: string } | { reason: 'old' | 'changed' }> => ipcRenderer.invoke('bus:recheckSnapshot', token),
  onRootsChanged: (cb: (m: { framework: string; vault: string }) => void) => ipcRenderer.on('shell:rootsChanged', (_e, m) => cb(m)),
});
