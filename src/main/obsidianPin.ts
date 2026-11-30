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
 * What the setup check's repair registers: the framework manifest's command and args with the vault
 * substituted and the package pinned, or, with no usable manifest, `npx -y <package>@<fallback> <vault>`.
 */
export function obsidianRepairArgv(manifest: unknown, framework: string, vault: string): { command: string; args: string[]; note?: string } {
  const r = (manifest && typeof manifest === 'object' ? (manifest as { register?: { command?: unknown; args?: unknown } }).register : undefined);
  const args = Array.isArray(r?.args) && r!.args.every((a) => typeof a === 'string') ? (r!.args as string[]) : null;
  if (typeof r?.command !== 'string' || !args || !args.some((a) => PKG.test(a))) {
    return { command: 'npx', args: ['-y', `${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}`, vault],
      note: `no usable Obsidian connector manifest in the framework; registering ${OBSIDIAN_PACKAGE}@${OBSIDIAN_FALLBACK_VERSION}` };
  }
  const subst = args.map((a) => a.split('{framework}/vault').join(vault).split('{framework}').join(framework));
  const pinned = pinObsidianArgs(subst);
  return { command: r!.command as string, args: pinned.args, note: pinned.note };
}
