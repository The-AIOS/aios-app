import * as path from 'path';

/**
 * The Obsidian connector's version comes from the framework, never from a literal of ours (#255).
 *
 * The framework's `mcps/obsidian-mcp/connector.json` is where the pin lives (The-AIOS/aios#357), so a
 * framework bump reaches the App with no App release and the two cannot disagree. Until the framework
 * pins it (its manifest still says `@latest`), or when the file is missing, the App registers a pinned
 * fallback instead, and says why: a floating `@latest` means every new operator, and every repair
 * click, starts on whatever npm published that morning.
 */

/** The fallback when the framework does not pin: the version the framework pins since 0.8.25. Never `@latest`. */
export const OBSIDIAN_FALLBACK_VERSION = '0.19.0';
export const OBSIDIAN_PACKAGE = '@bitbonsai/mcpvault';

const PKG = /^@bitbonsai\/mcpvault(?:@(.*))?$/;
/* The name the package had before (the framework's manifest says which one it replaces). A framework that still names
   it gets the fallback above. */
const FORMER = /^@mauricio\.wolff\/mcp-obsidian(?:@(.*))?$/;
const CONCRETE = /^\d+\.\d+\.\d+$/;   // strict x.y.z: no range, tag, pre-release, URL, git or file spec

/**
 * The registration args with the Obsidian package pinned: a concrete version in the manifest stays; a
 * missing version, `@latest` or any range is replaced by the fallback, with a note saying why; so is the
 * package's former name without an exact version. Args with no Obsidian package are returned untouched
 * (a custom connector).
 */
export function pinObsidianArgs(args: readonly string[]): { args: string[]; note?: string } {
  const out = [...args];
  for (let i = 0; i < out.length; i++) {
    const m = PKG.exec(out[i]) ?? FORMER.exec(out[i]);
    if (!m) continue;
    if (m[1] && CONCRETE.test(m[1])) return { args: out };
    out[i] = `${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}`;
    return { args: out, note: `the framework's Obsidian connector is ${m[1] ? `"@${m[1]}"` : 'unversioned'}, not pinned; registering ${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION} instead` };
  }
  return { args: out };
}

/**
 * The ONE registration the framework's Obsidian manifest may describe, exactly:
 *   command `npx`, args `['-y', '@bitbonsai/mcpvault@x.y.z', <the operator's configured vault>]`.
 * The package name must be the one the App knows, the version a strict x.y.z, the vault the configured
 * vault (after {framework} substitution). Anything else is not typed: it gets the pinned fallback, and
 * the log says which part did not match. The framework is trusted, but the line is typed into a shell.
 */
function mismatch(command: unknown, args: readonly string[] | null, vault: string): string | null {
  if (command !== 'npx') return 'its command is not npx';
  if (!args || args.length !== 3 || args[0] !== '-y') return 'its arguments are not exactly -y <package> <vault>';
  const m = PKG.exec(args[1]);
  if (!m) return `its package is not ${OBSIDIAN_PACKAGE}`;
  if (!m[1] || !CONCRETE.test(m[1])) return `its version is not an exact x.y.z (${m[1] ? `"${m[1]}"` : 'none'})`;
  if (path.resolve(args[2]) !== path.resolve(vault)) return 'its vault is not the configured vault';
  return null;
}

const fallback = (vault: string, why: string) => ({
  command: 'npx', args: ['-y', `${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}`, vault],
  note: `the framework's Obsidian connector is not used: ${why}; registering ${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}`,
});

/** What the setup check's repair registers: the framework's manifest when it is exactly the known shape, else the pinned fallback. */
export function obsidianRepairArgv(manifest: unknown, framework: string, vault: string): { command: string; args: string[]; note?: string } {
  const r = (manifest && typeof manifest === 'object' ? (manifest as { register?: { command?: unknown; args?: unknown } }).register : undefined);
  const raw = Array.isArray(r?.args) && r!.args.every((a) => typeof a === 'string') ? (r!.args as string[]) : null;
  if (!raw) return fallback(vault, 'there is no usable manifest');
  const args = raw.map((a) => a.split('{framework}/vault').join(vault).split('{framework}').join(framework));
  const why = mismatch(r?.command, args, vault);
  return why ? fallback(vault, why) : { command: 'npx', args };
}

/** The Connectors surface's Obsidian registration, held to the same exact shape. */
export function obsidianConnectorArgs(command: unknown, args: readonly string[], vault: string): { args: string[]; note?: string } {
  const why = mismatch(command, args, vault);
  if (!why) return { args: [...args] };
  const f = fallback(vault, why);
  return { args: f.args, note: f.note };
}
