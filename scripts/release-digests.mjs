#!/usr/bin/env node
/**
 * release-digests — are the files on a release the ones CI built? (#320)
 *
 * Run by hand after the lanes attach their files (on the draft, before Publish release) and again after the publish. For
 * each file on the release it prints GitHub's sha256 for it, the sha256 of the same-named file in every run artifact CI
 * kept for the tag, and the verdict. Only artifacts from this repository's own runs of the lane's release workflow for the
 * tag are compared: a push of the tag at its commit, or a dispatch whose log says it built the tag (or a ref at the tag's
 * commit). A dispatch that built another ref gets 'built <ref>, not the tag', never a pass; any other run's artifact of
 * that name is listed as ignored. The judgement is src/core/releaseDigests.ts, under test; this file is only IO.
 *
 *   node scripts/release-digests.mjs --tag v0.21.0 [--repo The-AIOS/aios-app]
 *
 * Exit 0: every file matched. Exit 2: nothing failed, but some file was not compared (no CI artifact holds it yet): never
 * read that as a pass. Exit 1: a mismatch, a release file without a digest, a lane's artifact missing, or GitHub could not
 * be read. Artifacts are kept 7 days; after that the check fails for that lane, saying so.
 *
 * Wired into no lane: it only reads.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const tag = arg('tag', process.env.RELEASE_TAG || '');
const repo = arg('repo', 'The-AIOS/aios-app');
const fail = (m) => { console.error(`release-digests: ✗ ${m}`); process.exit(1); };
if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) fail('give a release tag: --tag v0.0.0');
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail(`not a repository: ${repo}`);

const mod = path.resolve('out/core/releaseDigests.js');
if (!fs.existsSync(mod)) fail('out/core/releaseDigests.js not found — run `npm run compile` first');
const { compareReleaseDigests, digestReportLines, ARTIFACT_NAMES, untrustedRunReason, dispatchBuildFromLog, dispatchVerdict } = await import(`file://${mod}`);

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const ghJson = (args) => JSON.parse(gh(args));
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/* The release, draft or not: by tag in the list (the by-tag endpoint does not answer for a draft). */
let release;
try {
  const all = ghJson(['api', `repos/${repo}/releases?per_page=100`]);
  release = all.find((r) => r.tag_name === tag);
} catch (e) { fail(`could not read the releases of ${repo}: ${e.message}`); }
if (!release) fail(`${repo} has no release ${tag}`);
const assets = release.assets.map((a) => ({ name: a.name, digest: a.digest || undefined }));

/* What an artifact's run must match: this repository, and the commit the tag points at. */
let repoId; let tagSha;
try {
  repoId = ghJson(['api', `repos/${repo}`]).id;
  tagSha = ghJson(['api', `repos/${repo}/commits/${encodeURIComponent(tag)}`]).sha;
} catch (e) { fail(`could not read ${repo} or the commit of ${tag}: ${e.message}`); }
if (!Number.isInteger(repoId) || !/^[0-9a-f]{40}$/i.test(String(tagSha))) fail(`could not read ${repo}'s id or ${tag}'s commit`);

/* Every run artifact CI kept for the tag, per lane that keeps one. Found by name, so a tag-push run and a dispatch for the
   tag are both found. Expired ones hold nothing. */
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'release-digests-'));
const artifacts = [];
const ignored = [];
try {
  for (const [platform, nameOf] of Object.entries(ARTIFACT_NAMES)) {
    const name = nameOf(tag);
    let list;
    try { list = ghJson(['api', `repos/${repo}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=100`]).artifacts || []; }
    catch (e) { fail(`could not list the artifacts named ${name}: ${e.message}`); }
    for (const a of list) {
      if (a.expired || !a.workflow_run || !Number.isInteger(a.workflow_run.id)) continue;
      /* The name is the uploader's choice (a fork's pull request can use it): only this repository's own release runs for
         the tag count (core/releaseDigests untrustedRunReason). */
      let run;
      try { run = ghJson(['api', `repos/${repo}/actions/runs/${a.workflow_run.id}`]); }
      catch (e) { fail(`could not read run ${a.workflow_run.id}: ${e.message}`); }
      const why = untrustedRunReason({
        id: run.id, event: String(run.event || ''), path: String(run.path || ''), headSha: String(run.head_sha || ''),
        headBranch: String(run.head_branch || ''), repositoryId: run.repository?.id, headRepositoryId: run.head_repository?.id,
      }, platform, repoId, tag, tagSha);
      if (why) { ignored.push(`ignored artifact ${name} from run ${a.workflow_run.id}: ${why}`); continue; }
      /* A dispatch's head is where it was started from, not what it built: its own log says what it built (its announce
         step). Only the tag itself, or a ref at the tag's commit, vouches; another ref never passes; no log, no vouching. */
      let builtRef;
      if (run.event === 'workflow_dispatch') {
        let log = '';
        try {
          for (const job of ghJson(['api', `repos/${repo}/actions/runs/${run.id}/jobs`]).jobs || []) log += gh(['api', `repos/${repo}/actions/jobs/${job.id}/logs`]) + '\n';
        } catch { log = ''; }
        const build = dispatchBuildFromLog(log);
        let refSha;
        if (build && build.ref !== null) {
          try { refSha = ghJson(['api', `repos/${repo}/commits/${encodeURIComponent(build.ref)}`]).sha; } catch { refSha = undefined; }
        }
        const v = dispatchVerdict(build, tag, tagSha, refSha);
        if ('ignored' in v) { ignored.push(`ignored artifact ${name} from run ${run.id} (dispatch): ${v.ignored}`); continue; }
        if (!v.vouches) builtRef = v.builtRef;
      }
      const dir = path.join(work, String(a.id));
      try { gh(['run', 'download', String(a.workflow_run.id), '--repo', repo, '--name', name, '--dir', dir]); }
      catch (e) { fail(`could not download ${name} from run ${a.workflow_run.id}: ${e.message}`); }
      const files = {};
      for (const f of fs.readdirSync(dir)) if (fs.statSync(path.join(dir, f)).isFile()) files[f] = sha256(path.join(dir, f));
      artifacts.push({ platform, runId: a.workflow_run.id, files, ...(builtRef ? { builtRef } : {}) });
    }
  }
} finally { fs.rmSync(work, { recursive: true, force: true }); }

const report = compareReleaseDigests(assets, artifacts);
for (const l of ignored) console.log(l);
for (const l of digestReportLines(report, tag)) console.log(l);
process.exit(report.status === 'pass' ? 0 : report.status === 'incomplete' ? 2 : 1);
