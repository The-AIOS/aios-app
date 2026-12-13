/**
 * The App and the framework, paired (#259): the files behind core/frameworkPair.ts.
 *
 *   - requiredFramework(): the framework release this App declares, package.json
 *     `aios.requires.framework`, read from the app itself (inside app.asar when packaged), so the
 *     shipped build carries it and nothing can drift from it.
 *   - installedFramework(): the vault's framework version, plugins/aios/.claude-plugin/plugin.json.
 *     /aios:update rewrites it with every release, and it is local: no network, no git history,
 *     which a vault does not hold for the framework (the update copies from a throwaway clone).
 *   - appRequirement(): what the vault's framework asks of the App, its CHANGELOG's `pairs:` line.
 *   - ranFor / markRan: the update ran once for this App version's pair, per machine (userData,
 *     never the vault: the vault roams between machines, and each one has its own App).
 */
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { frameworkRoot } from './aios';
import { resolvePairs, pairRunLedger, type Pairs } from '../core/frameworkPair';

export function requiredFramework(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')) as { aios?: { requires?: { framework?: unknown } } };
    const v = pkg.aios?.requires?.framework;
    return typeof v === 'string' ? v : '';
  } catch { return ''; }
}

export function installedFramework(root: string | undefined = frameworkRoot()): string | null {
  if (!root) return null;
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'aios', '.claude-plugin', 'plugin.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch { return null; }
}

/** The vault framework's `pairs:` requirement at its newest entry. An invalid line is logged, never guessed. */
export function appRequirement(root: string | undefined = frameworkRoot()): Pairs {
  if (!root) return {};
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'); } catch { return {}; }
  return resolvePairs(text, null, (m) => console.warn(`[aios] framework pair: ${m}`));
}

function ranFile(): string { return path.join(app.getPath('userData'), 'framework-pair.json'); }

/* Also in memory: if the file cannot be written, the record still holds for this launch, so the 5-minute poll and every
   focus cannot open another update session (from the review). */
const ranThisLaunch = new Set<string>();

export function ranFor(appVersion: string): boolean {
  if (ranThisLaunch.has(appVersion)) return true;
  try { return String((JSON.parse(fs.readFileSync(ranFile(), 'utf8')) as { ranFor?: unknown }).ranFor ?? '') === appVersion; }
  catch { return false; }
}

export function markRan(appVersion: string): void {
  ranThisLaunch.add(appVersion);
  try { fs.writeFileSync(ranFile(), JSON.stringify({ ranFor: appVersion })); } catch { /* ran this launch at least; the next shows the offer */ }
}

/* One ledger for every window: the run is asked for once per launch and marked only once its session opened (#313). */
export const pairRun = pairRunLedger(ranFor, markRan);
