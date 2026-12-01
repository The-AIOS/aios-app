/**
 * How the App takes an update on each platform.
 *
 * - **install** (macOS, Windows): download in the background, install on the next quit or from the pill. Before the
 *   install, the downloaded file is checked against who signed it: on macOS the code signature, and on Windows the
 *   installer's Authenticode signature, which must name the publisher.
 * - **offer** (Linux, and any platform not named above): check the feed, then offer the download from the releases
 *   page. The App never downloads or installs an update itself there, whatever package it was installed from
 *   (AppImage, deb, or a type electron-updater adds later): the gate is the platform, never the package type. A Linux
 *   package in the feed carries a checksum from the same release and no signature, so nothing on the machine could
 *   tell a real update from a swapped one. The operator installs it the way they installed the App the first time.
 *
 * Pure, so the tests drive it directly; `src/main/updater.ts` reads the platform and acts.
 */

export type UpdateMode = 'install' | 'offer';

const REPO_RELEASES = 'https://github.com/The-AIOS/aios-app/releases';
/** Where an offered update is downloaded from when no plain version is known. */
export const RELEASES_LATEST_URL = `${REPO_RELEASES}/latest`;

export function updateMode(platform: string): UpdateMode {
  return platform === 'darwin' || platform === 'win32' ? 'install' : 'offer';
}

/** The two electron-updater switches this module decides. */
export interface UpdaterSwitches { autoDownload: boolean; autoInstallOnAppQuit: boolean }

/**
 * Set the updater's switches for this platform and say which mode it is in. In offer mode nothing downloads and
 * nothing installs on quit. In install mode it downloads in the background, and the library's own quit-time install
 * stays on only where the App does not run its own (`ownQuit`, Windows: src/core/updaterLog.ts).
 */
export function applyUpdateMode(u: UpdaterSwitches, platform: string, ownQuit: boolean): UpdateMode {
  const mode = updateMode(platform);
  u.autoDownload = mode === 'install';
  u.autoInstallOnAppQuit = mode === 'install' && !ownQuit;
  return mode;
}

/**
 * The page an offered update is downloaded from, built here from the repository and the version. Only a plain
 * `X.Y.Z` names a release page; anything else from the feed (a suffix, a path, a scheme) is never put in the address,
 * and the latest release page is offered instead.
 */
export function offerUrl(version: unknown): string {
  const v = typeof version === 'string' ? version.trim() : '';
  return /^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(v) ? `${REPO_RELEASES}/tag/v${v}` : RELEASES_LATEST_URL;
}
