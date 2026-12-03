/**
 * #265: the App runs its two PowerShell setup scripts only when Windows says they carry OUR signature.
 *
 * The scripts are committed with their Authenticode signature block (the owner signs a script whenever its content
 * changes; the release lane only verifies). A signature quiets antivirus, but it protects the operator only if the App
 * itself checks it before running the file: the copy it runs sits in a folder the operator's account can write (a
 * per-user install, or ~/.aios/run/setup). So before handing either script to PowerShell the App asks Windows
 * (`Get-AuthenticodeSignature`) and runs it only when the status is Valid AND the signer certificate's thumbprint is
 * the one pinned here. Anything else is refused with a plain message and never run.
 *
 * The scripts ship inside the App they are checked by, so the pin and the signature always change together: a renewed
 * certificate is a re-sign of both scripts plus this constant, in one release. Pure, so a test can read every rule.
 */

/** SHA-1 thumbprint of the certificate that signs AIOS.exe (CN=Pulsar Labs, O=Pulsar Labs, L=George Town, C=KY), read
 *  from the signed 0.18.1 installer; valid until 2027-11-05. Upper case, no spaces: how Windows prints it. */
export const SETUP_SIGNER_THUMBPRINT = 'FB5094ACEA1A03FB3D2CB1C6D560409B4CE17185';

/** The scripts this applies to: the App's own. Third-party installers a script downloads are not ours to sign. */
export const SIGNED_SETUP_SCRIPTS = ['phase1-prerequisites.ps1', 'install-tool.ps1'] as const;

/** How the App runs its own signed scripts. Not Bypass: RemoteSigned runs a local script (these have no
 *  mark of the web) on a machine whose default is Restricted, and would still refuse an unsigned DOWNLOADED one.
 *  A group policy that pins the value wins over this flag; that case gets words (see setupPolicyBlocks). */
export const SETUP_EXECUTION_POLICY = 'RemoteSigned';

/** The PowerShell line that asks Windows about one file: `STATUS|THUMBPRINT`. psq-quoted by the caller's rule. */
export function authenticodeSnippet(file: string): string {
  const lit = `'${String(file).replace(/'/g, "''")}'`;
  return `$s = Get-AuthenticodeSignature -LiteralPath ${lit}; "$($s.Status)|$($s.SignerCertificate.Thumbprint)"`;
}

export interface Authenticode { status: string; thumbprint: string }

/** Read what the snippet printed. Anything unreadable is an empty status, which is never Valid. */
export function parseAuthenticode(out: string | null | undefined): Authenticode {
  const line = String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || '';
  const i = line.indexOf('|');
  if (i < 0) return { status: '', thumbprint: '' };
  return { status: line.slice(0, i).trim(), thumbprint: line.slice(i + 1).trim().replace(/\s+/g, '').toUpperCase() };
}

export type SetupSignatureVerdict = 'ok' | 'unsigned' | 'invalid' | 'other-signer' | 'unknown';

/** The rule: Valid AND our thumbprint. `NotSigned` is unsigned; any other status (HashMismatch after an edit,
 *  NotTrusted, UnknownError…) is invalid; a Valid signature by anyone else is refused too; no answer is unknown. */
export function setupSignatureVerdict(a: Authenticode, pinned = SETUP_SIGNER_THUMBPRINT): SetupSignatureVerdict {
  if (!a.status) return 'unknown';
  if (a.status === 'NotSigned') return 'unsigned';
  if (a.status !== 'Valid') return 'invalid';
  return a.thumbprint === pinned.toUpperCase() ? 'ok' : 'other-signer';
}

/** Whether a script's text carries an Authenticode block at all: the check off Windows, where nobody can ask
 *  Windows, so an edit committed without re-signing still fails a test before it reaches the Windows lane. */
export function hasSignatureBlock(text: string): boolean {
  return /\r?\n# SIG # Begin signature block\r?\n[\s\S]+\r?\n# SIG # End signature block\s*$/.test(String(text || ''));
}

/** A pinned group policy that leaves PowerShell no way to run a local script, signed or not. AllSigned runs ours
 *  (it is signed); Restricted, or a managed scope left Undefined (which resolves to Restricted on a client), does not. */
export function setupPolicyBlocks(policy: string, managed: boolean): boolean {
  if (!managed) return false;
  const v = String(policy || '').trim().toLowerCase();
  return v === 'restricted' || v === 'undefined' || v === '';
}
