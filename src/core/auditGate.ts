/**
 * The release audit gate's one decision that `npm audit` cannot make by itself (pure, so a test can run it).
 *
 * The release lanes run `npm audit --omit=dev --package-lock-only --audit-level=high`: High or above anywhere in the
 * runtime tree fails the release. But Electron is a devDependency here (electron-builder bundles it), so `--omit=dev`
 * never looks at it, and Electron is the runtime every window runs on. So a second step reads the full audit and fails
 * when Electron itself is listed at High or above. The rest of the dev tree (the build tools) is not gated here.
 */
export interface AuditEntry { severity?: string; via?: unknown[] }
export interface AuditJson { vulnerabilities?: Record<string, AuditEntry>; error?: unknown }

const BLOCKING = new Set(['high', 'critical']);
/** The packages that ship inside the App although package.json lists them as devDependencies. */
export const SHIPPED_DEV_PACKAGES = ['electron'] as const;

/** One line per finding that must stop a release: `<package> (<severity>): <advisory title>`. Empty means pass. */
export function shippedDevFindings(audit: AuditJson): string[] {
  const out: string[] = [];
  for (const name of SHIPPED_DEV_PACKAGES) {
    const v = audit.vulnerabilities?.[name];
    if (!v || !BLOCKING.has(String(v.severity))) continue;
    const titles = (v.via ?? []).map((x) => (x && typeof x === 'object' && 'title' in x ? String((x as { title: unknown }).title) : String(x)));
    out.push(...(titles.length ? titles : ['(no title)']).map((t) => `${name} (${v.severity}): ${t}`));
  }
  return out;
}
