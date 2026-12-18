/**
 * #320: are the files on a release the ones CI built? Each release file's SHA-256 is compared with the same-named file in the
 * run artifacts CI kept for that tag. The judgement lives here, under test; scripts/release-digests.mjs only asks GitHub and
 * hashes files.
 *
 * Only artifacts from this repository's own runs of the lane's release workflow for the tag are compared (untrustedRunReason).
 *
 * Today only the Windows lane keeps a run artifact (`AIOS-windows-x64-<tag>`, the installer). A file no artifact holds is
 * reported "not compared", which is never a pass: the run as a whole then reads INCOMPLETE, not PASS. The macOS and Linux
 * lanes gain their artifacts later; each one named in ARTIFACT_NAMES is then compared with no change here.
 */

export type Platform = 'darwin' | 'linux' | 'win32';

/** The run artifact each lane keeps for a tag, by platform. A platform not listed keeps none (yet). */
export const ARTIFACT_NAMES: Partial<Record<Platform, (tag: string) => string>> = {
  win32: (tag) => `AIOS-windows-x64-${tag}`,
};

/** The workflow that builds each lane's artifact. Only its runs count (untrustedRunReason). */
export const ARTIFACT_WORKFLOWS: Partial<Record<Platform, string>> = {
  win32: '.github/workflows/release-windows.yml',
};

/** What the Actions API says about the run that uploaded an artifact. */
export interface ArtifactRun {
  id: number;
  event: string;
  path: string;
  headSha: string;
  headBranch: string;
  repositoryId: number;
  headRepositoryId: number;
}

/**
 * Why an artifact's run cannot vouch for a release file, or '' when it may. An artifact's NAME is chosen by whatever run uploads
 * it, a pull request from a fork included, so the name alone proves nothing. Only this repository's own runs of the lane's
 * release workflow count: a push of this tag at the tag's commit, or a manual dispatch (write access and the release
 * environment's approval). A dispatch's head is the commit it was started from, not what it built, so a dispatch then also
 * needs dispatchVerdict: what its log says it built.
 */
export function untrustedRunReason(run: ArtifactRun, platform: Platform, repoId: number, tag: string, tagSha: string): string {
  if (run.repositoryId !== repoId || run.headRepositoryId !== repoId) return 'a run from another repository';
  if (run.path !== ARTIFACT_WORKFLOWS[platform]) return `not the release workflow (${run.path || 'unknown'})`;
  if (run.event === 'workflow_dispatch') return '';
  if (run.event !== 'push') return `a ${run.event || 'unknown'} run`;
  if (run.headBranch !== tag || run.headSha.toLowerCase() !== tagSha.toLowerCase()) return `not a push of ${tag} at its commit`;
  return '';
}

/** What a dispatch run's log says it attached to and built: `ref` null when it built the tag itself. */
export interface DispatchBuild { tag: string; ref: string | null }

/**
 * Read the release workflow's own announce step from a job log: its first two output lines are `attaching to tag : <tag>` and
 * `building ref     : <ref>` (`<tag> (the tag itself)` when no ref was given). Each log line starts with its timestamp; the
 * step's command echo starts with a colour code and `echo`, so only the output can match. Each line must appear exactly once:
 * the `ref` input is free text, and a ref with line breaks in it could print a line of either kind ahead of the real one, but
 * the real echo still prints, so a planted line always makes two. More than one of either, or none, is undefined: the run
 * then does not vouch.
 */
export function dispatchBuildFromLog(log: string): DispatchBuild | undefined {
  const tags: string[] = []; const builts: string[] = [];
  for (const raw of String(log || '').split(/\r?\n/)) {
    const line = raw.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, '');
    let m = /^attaching to tag : (\S+)\s*$/.exec(line);
    if (m) { tags.push(m[1]); continue; }
    m = /^building ref {5}: (\S.*?)\s*$/.exec(line);
    if (m) builts.push(m[1]);
  }
  if (tags.length !== 1 || builts.length !== 1) return undefined;
  const [tag] = tags; const [built] = builts;
  return { tag, ref: built === `${tag} (the tag itself)` ? null : built };
}

/**
 * Whether a dispatch run's artifact vouches for the tag. `refSha` is the commit its ref resolves to (undefined when it could
 * not be resolved). It vouches when it attached to this tag and built the tag itself, or a ref at the tag's commit. Built from
 * another ref: `builtRef`, which never passes. An unreadable log, or another tag: ignored.
 */
export function dispatchVerdict(build: DispatchBuild | undefined, tag: string, tagSha: string, refSha?: string):
  { vouches: true } | { vouches: false; builtRef: string } | { ignored: string } {
  if (!build) return { ignored: 'its log does not say, once and plainly, what it built' };
  if (build.tag !== tag) return { ignored: `it attached to ${build.tag}` };
  if (build.ref === null) return { vouches: true };
  if (refSha && refSha.toLowerCase() === tagSha.toLowerCase()) return { vouches: true };
  return { vouches: false, builtRef: build.ref };
}

/** Which platform's lane puts a release file there, by its name. */
export function platformOfAsset(name: string): Platform | undefined {
  if (/\.(dmg|zip)(\.blockmap)?$/i.test(name) || name === 'latest-mac.yml') return 'darwin';
  if (/\.(AppImage|deb)(\.blockmap)?$/i.test(name) || name === 'latest-linux.yml') return 'linux';
  if (/\.exe(\.blockmap)?$/i.test(name) || name === 'latest.yml') return 'win32';
  return undefined;
}

/** A file on the release and its digest as GitHub reports it (`sha256:<hex>`), or a hex the caller computed. */
export interface ReleaseAsset { name: string; digest?: string }
/** One run's artifact: what it holds, file name → sha256 hex. Only artifacts whose run passed untrustedRunReason. `builtRef`:
 *  a dispatch that built another ref for the tag (dispatchVerdict); its copies never vouch. */
export interface RunArtifact { platform: Platform; runId: number; files: Record<string, string>; builtRef?: string }

export type Verdict = 'match' | 'mismatch' | 'not-compared' | 'no-release-digest' | 'built-other-ref';
export interface DigestRow {
  name: string;
  platform?: Platform;
  verdict: Verdict;
  release?: string;
  /** Every CI copy of this file, one per run that holds it. */
  ci: { runId: number; digest: string }[];
  /** The run whose copy matched. */
  matchedRun?: number;
  /** For 'built-other-ref': what the dispatch built instead of the tag. */
  builtRef?: string;
}
export interface DigestReport {
  rows: DigestRow[];
  /** Platforms whose lane keeps an artifact, for which none was found for this tag. */
  missingArtifacts: Platform[];
  status: 'pass' | 'incomplete' | 'fail';
}

const hexOf = (d: string | undefined): string | undefined => {
  const m = /^(?:sha256:)?([0-9a-f]{64})$/i.exec(String(d || '').trim());
  return m ? m[1].toLowerCase() : undefined;
};

/**
 * Compare. A file matches when ANY run's copy has its digest (a tag can be built more than once: a re-run, or a dispatch whose
 * upload was refused), and the row names that run. Fail: a mismatch, a release file with no readable digest, or a lane that
 * keeps an artifact with none found. Incomplete: nothing failed, but some file was not compared. Pass: every file matched.
 */
export function compareReleaseDigests(assets: readonly ReleaseAsset[], artifacts: readonly RunArtifact[]): DigestReport {
  const missingArtifacts = (Object.keys(ARTIFACT_NAMES) as Platform[]).filter((p) => !artifacts.some((a) => a.platform === p));
  const rows: DigestRow[] = [...assets].sort((a, b) => a.name.localeCompare(b.name)).map((asset) => {
    const platform = platformOfAsset(asset.name);
    const copies = (from: readonly RunArtifact[]) => from.flatMap((a) => {
      const d = hexOf(a.files[asset.name]);
      return d ? [{ runId: a.runId, digest: d }] : [];
    });
    const ci = copies(artifacts.filter((a) => !a.builtRef));
    const release = hexOf(asset.digest);
    if (!ci.length) {
      /* Held only by a dispatch that built another ref: never a pass, and said so. */
      const other = artifacts.find((a) => a.builtRef && hexOf(a.files[asset.name]));
      if (other) return { name: asset.name, platform, verdict: 'built-other-ref' as const, release, ci: copies([other]), builtRef: other.builtRef };
      return { name: asset.name, platform, verdict: 'not-compared' as const, release, ci };
    }
    if (!release) return { name: asset.name, platform, verdict: 'no-release-digest' as const, ci };
    const hit = ci.find((c) => c.digest === release);
    return hit
      ? { name: asset.name, platform, verdict: 'match' as const, release, ci, matchedRun: hit.runId }
      : { name: asset.name, platform, verdict: 'mismatch' as const, release, ci };
  });
  const failed = missingArtifacts.length > 0 || rows.some((r) => r.verdict === 'mismatch' || r.verdict === 'no-release-digest');
  const status = failed ? 'fail' : rows.length && rows.every((r) => r.verdict === 'match') ? 'pass' : 'incomplete';
  return { rows, missingArtifacts, status };
}

/** The report as lines: one per file, both digests named, then the verdict. */
export function digestReportLines(r: DigestReport, tag: string): string[] {
  const out: string[] = [];
  for (const row of r.rows) {
    const ci = row.ci.length ? row.ci.map((c) => `${c.digest} (run ${c.runId})`).join(', ') : '-';
    const what = row.verdict === 'match' ? `MATCH (run ${row.matchedRun})`
      : row.verdict === 'mismatch' ? 'MISMATCH'
        : row.verdict === 'no-release-digest' ? 'NO RELEASE DIGEST'
          : row.verdict === 'built-other-ref' ? `built ${row.builtRef}, not the tag (not a pass)`
            : 'not compared (no CI artifact holds it)';
    out.push(`${row.name}  release ${row.release ?? '-'}  ci ${ci}  ${what}`);
  }
  for (const p of r.missingArtifacts) out.push(`MISSING ARTIFACT: no run artifact ${ARTIFACT_NAMES[p]!(tag)} was found for ${p}`);
  const n = (v: Verdict) => r.rows.filter((x) => x.verdict === v).length;
  out.push(`release-digests ${tag}: ${r.status.toUpperCase()} — ${n('match')} matched, ${n('mismatch')} mismatched, `
    + `${n('no-release-digest')} without a release digest, ${n('built-other-ref')} built from another ref, ${n('not-compared')} not compared, `
    + `${r.missingArtifacts.length} artifact(s) missing`);
  return out;
}
