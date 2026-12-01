/**
 * WHAT WEB CONTENT MAY ASK FOR — decided here, not by Electron's default, which is to GRANT.
 *
 * The App never set a permission handler, so every permission a page requested was allowed. That
 * was invisible while the App could not reach the microphone at all. v0.10.1 grants the macOS
 * audio-input entitlement (app#40) so Claude Code's voice mode works in a pane, and from then on
 * a page in an App browser pane (#14: the Manual, any URL the operator opens) could record once
 * the operator had allowed AIOS the microphone for voice mode, with no further prompt.
 *
 * Voice mode does not go through here: `claude` is a native process in a PTY, and macOS decides
 * its access by the App's entitlement and the TCC prompt. This only governs WEB content.
 *
 * Denied: capture devices and the screen, location, and raw device access (none of which the
 * App's own interface uses; its clipboard goes through the main process). Everything else keeps
 * Electron's behaviour, so nothing the interface relies on changes.
 */
import type { Session } from 'electron';

export const DENIED_WEB_PERMISSIONS = new Set<string>([
  'media',            // microphone + camera (getUserMedia)
  'display-capture',  // screen recording (getDisplayMedia)
  'geolocation',
  'midi', 'midiSysex',
  'hid', 'serial', 'usb',
  'idle-detection',
]);

export function webPermissionAllowed(permission: string): boolean {
  return !DENIED_WEB_PERMISSIONS.has(permission);
}

/** Install on a session: both the request (prompted) and the check (synchronous) paths. */
export function installWebPermissionPolicy(s: Session): void {
  s.setPermissionRequestHandler((_wc, permission, cb) => cb(webPermissionAllowed(permission)));
  s.setPermissionCheckHandler((_wc, permission) => webPermissionAllowed(permission));
}

/* ── The in-App browser pane: an allowlist ──
   A browser pane (`<webview partition="persist:aios-browser">`, renderer/app.js) shows pages the App does not
   control, so its session grants only what a page needs in order to be read: fullscreen (a video) and writing to
   the clipboard (a copy button). A link to another app is handed to the OS only for https: and mailto:. Everything
   else is refused, including permissions Electron adds later. The App's own interface is not on this session. */
export const BROWSER_PARTITION = 'persist:aios-browser';
export const BROWSER_ALLOWED_PERMISSIONS = new Set<string>(['fullscreen', 'clipboard-sanitized-write']);

/** An external link the browser pane may hand to the OS: https: and mailto: only. */
export function browserExternalAllowed(url: string | undefined): boolean {
  try {
    const p = new URL(String(url ?? '')).protocol;
    return p === 'https:' || p === 'mailto:';
  } catch {
    return false;
  }
}

/** The browser pane's decision. `openExternal` carries the URL it would open; without one it is refused. */
export function browserPermissionAllowed(permission: string, externalURL?: string): boolean {
  if (permission === 'openExternal') return browserExternalAllowed(externalURL);
  return BROWSER_ALLOWED_PERMISSIONS.has(permission);
}

type PermissionSession = Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>;

/** Install on the browser pane's session, after the general policy: both paths, deny by default. */
export function installBrowserPermissionPolicy(s: PermissionSession): void {
  s.setPermissionRequestHandler((_wc, permission, cb, details) =>
    cb(browserPermissionAllowed(permission, (details as { externalURL?: string } | undefined)?.externalURL)));
  s.setPermissionCheckHandler((_wc, permission) => browserPermissionAllowed(permission));
}

/**
 * Before a `<webview>` attaches (will-attach-webview): only the browser pane's partition, loading an http(s) page, may
 * attach, and whatever the tag asked for, the guest gets no preload, no Node (in the page, its subframes or its
 * workers), an isolated context and the sandbox. Returns false to refuse the attach; mutates the preferences
 * Electron is about to use.
 */
export function hardenWebviewAttach(webPreferences: Record<string, unknown>, params: Record<string, unknown>): boolean {
  delete webPreferences.preload;
  delete webPreferences.preloadURL;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.nodeIntegrationInWorker = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;                  // a webpreferences attribute cannot turn these off either
  webPreferences.allowRunningInsecureContent = false;
  webPreferences.webviewTag = false;                  // no <webview> inside the page
  let scheme = '';
  try { scheme = new URL(String(params.src ?? '')).protocol; } catch { scheme = ''; }
  return params.partition === BROWSER_PARTITION && (scheme === 'https:' || scheme === 'http:');
}
