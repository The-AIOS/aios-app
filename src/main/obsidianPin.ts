/**
 * The Obsidian connector's version comes from the framework, never from a literal of ours (#255).
 *
 * The framework's `mcps/obsidian-mcp/connector.json` is where the pin lives (The-AIOS/aios#357), so a
 * framework bump reaches the App with no App release and the two cannot disagree. Until the framework
 * pins it (its manifest still says `@latest`), or when the file is missing, the App registers a pinned
 * fallback instead, and says why: a floating `@latest` means every new operator, and every repair
 * click, starts on whatever npm published that morning.
 */

/** The fallback when the framework does not pin: the version aios#357 pins. Never `@latest`. */
export const OBSIDIAN_FALLBACK_VERSION = '0.8.2';
export const OBSIDIAN_PACKAGE = '@mauricio.wolff/mcp-obsidian';

const PKG = /^@mauricio\.wolff\/mcp-obsidian(?:@(.*))?$/;
const CONCRETE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * The registration args with the Obsidian package pinned: a concrete version in the manifest stays; a
 * missing version, `@latest` or any range is replaced by the fallback, with a note saying why. Args
 * with no Obsidian package are returned untouched (a custom connector).
 */
export function pinObsidianArgs(args: readonly string[]): { args: string[]; note?: string } {
  const out = [...args];
  for (let i = 0; i < out.length; i++) {
    const m = PKG.exec(out[i]);
    if (!m) continue;
    if (m[1] && CONCRETE.test(m[1])) return { args: out };
    out[i] = `${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}`;
    return { args: out, note: `the framework's Obsidian connector is ${m[1] ? `"@${m[1]}"` : 'unversioned'}, not pinned; registering ${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION} instead` };
  }
  return { args: out };
}

/**
 * The registration the framework's Obsidian manifest is allowed to describe: `npx -y <package>[@v] <vault>`.
 * Anything else (another command, extra or missing args) is not trusted to be typed and gets the pinned
 * fallback instead. The framework is trusted, but the check is cheap and the line is typed into a shell.
 */
function knownShape(command: unknown, args: readonly string[] | null): args is string[] {
  return command === 'npx' && !!args && args.length === 3 && args[0] === '-y' && PKG.test(args[1]) && args[2].length > 0;
}

/**
 * What the setup check's repair registers: the framework manifest's command and args with the vault
 * substituted and the package pinned, or, with no usable manifest, `npx -y <package>@<fallback> <vault>`.
 */
export function obsidianRepairArgv(manifest: unknown, framework: string, vault: string): { command: string; args: string[]; note?: string } {
  const r = (manifest && typeof manifest === 'object' ? (manifest as { register?: { command?: unknown; args?: unknown } }).register : undefined);
  const args = Array.isArray(r?.args) && r!.args.every((a) => typeof a === 'string') ? (r!.args as string[]) : null;
  if (!knownShape(r?.command, args)) {
    return { command: 'npx', args: ['-y', `${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}`, vault],
      note: `no usable Obsidian connector manifest in the framework (missing, or not "npx -y <package> <vault>"); registering ${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}` };
  }
  const subst = args.map((a) => a.split('{framework}/vault').join(vault).split('{framework}').join(framework));
  const pinned = pinObsidianArgs(subst);
  return { command: 'npx', args: pinned.args, note: pinned.note };
}

/** The Connectors surface's Obsidian args, held to the same shape: an unknown shape gets the fallback. */
export function obsidianConnectorArgs(command: unknown, args: readonly string[], vault: string): { args: string[]; note?: string } {
  if (!knownShape(command, args)) {
    return { args: ['-y', `${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}`, vault],
      note: `the framework's Obsidian connector is not "npx -y <package> <vault>"; registering ${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}` };
  }
  return pinObsidianArgs(args);
}
