/**
 * How the App takes an update on each platform.
 *
 * - **install** (macOS, Windows): download in the background, install on the next quit or from the pill. Before the
 *   install, the downloaded file is checked against who signed it: on macOS the code signature, and on Windows the
 *   installer's Authenticode signature, which must name the publisher.
 * - **offer** (Linux, every package: AppImage and deb): check the feed, then offer the download from the releases page.
 *   The App never downloads or installs an update itself there. A Linux package in the feed carries a checksum from
 *   the same release and no signature, so nothing on the machine could tell a real update from a swapped one. The
 *   operator installs it the way they installed the App the first time.
 *
 * Pure, so the tests drive it directly; `src/main/updater.ts` reads the platform and acts.
 */

export type UpdateMode = 'install' | 'offer';

/** Where an offered update is downloaded from. Fixed, never built from the feed's data. */
export const RELEASES_LATEST_URL = 'https://github.com/The-AIOS/aios-app/releases/latest';

export function updateMode(platform: string): UpdateMode {
  return platform === 'darwin' || platform === 'win32' ? 'install' : 'offer';
}
