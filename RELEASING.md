# RELEASING.md — how AIOS ships

How the AIOS App is signed, notarized, distributed, and auto-updated. The lane
and its discipline are modelled on Block's **Buzz** — the closest precedent
(a local AI-agent desktop app in exactly our category), which ships a notarized
`.dmg` via GitHub Releases, **not** the Mac App Store. Reference: Block's Buzz
(github.com/block/buzz).

## Why GitHub Releases, not the Mac App Store

The App spawns real `claude` CLI processes in PTYs, reads `~/aios`, and runs
installers. The Mac App Store requires **App Sandbox**, which forbids all of
that. So — like Buzz — we distribute directly: a **Developer-ID-signed +
notarized `.dmg`** served from **The-AIOS org GitHub Releases**, with in-app
auto-update. Not the App Store isn't a shortcut around Apple; it's the lane
where *we* own the signing instead of Apple doing it at submission.

## The two guarantees (keep them distinct)

1. **Distribution trust — Apple codesign + notarize.** A Developer-ID
   Application signature + Apple notarization is what lets **Gatekeeper admit
   the app** on a stranger's Mac. Without it, a downloaded `.dmg` hits the
   *"AIOS is damaged / from an unidentified developer"* wall — the exact
   terminal dead-end the App exists to eliminate for non-technical operators.
2. **Update integrity — the code signature, reused.** On macOS `electron-updater`
   verifies every downloaded update **via the code signature itself** — no
   second (minisign-style) key needed. The corollary is load-bearing: **the
   updater is only as trustworthy as the Developer-ID signature it rides on.**
   Get signing + notarization solid and *verified* first; wire nothing on top
   of a signature that isn't real.

## What only the operator can do (credentials — never an automation author)

Signing needs an **organisation** Apple Developer account — a company is the
deliberate signing identity here, not an individual (`AI-5`). The scripts and CI
**consume** these; they are entered by the operator and never committed or seen by
any build author:

- **Developer ID Application certificate** — as a `.p12` (with an export password).
  Note that only the **Account Holder** may create one; an Admin sees both Developer
  ID rows greyed out. The way through, if you are an Admin: generate the CSR on your
  own machine, have the Account Holder issue the certificate against it, and import
  the result. The private key never leaves your Mac, so you need them exactly once.
- **A notarization credential**, one of:
  - Apple ID + **app-specific password** + Team ID, or
  - an **App Store Connect API key** (Issuer ID + Key ID + `.p8`).

## Signing the setup scripts (Windows, #265)

`scripts/setup/phase1-prerequisites.ps1` and `scripts/setup/install-tool.ps1` are committed **signed**, with the
certificate that signs `AIOS.exe`. The App runs either one only when Windows says its signature is Valid and carries
our thumbprint (`src/core/setupSignature.ts`), so an edit to either file that is committed without re-signing breaks
Setup on Windows, and the Windows CI lane fails the PR first.

- **When:** whenever either script's content changes, as the last change to it before review; never at a release.
  Every PR touching them is re-signed before it merges.
- **Who:** the certificate's owner, on their own machine (the eSigner credentials never leave it):

  ```bash
  CODE_SIGN_TOOL_DIR=/path/to/unzipped/CodeSignTool \
  ES_USERNAME=… ES_PASSWORD=… ES_CREDENTIAL_ID=… ES_TOTP_SECRET=… \
  node scripts/sign-setup-scripts.mjs
  ```

  Java 11 or later on PATH. Two signings from the eSigner plan per run. The eSigner password and TOTP secret reach
  CodeSignTool as command-line arguments: never printed, but visible to `ps` from any local account while it runs, so
  run it only on your own single-user machine. Commit both files as they are: `.gitattributes`
  keeps their bytes (no line-ending conversion).
- **The release lane verifies, never signs:** "The setup scripts carry our signature" runs before the installer is
  packed, and again on the copies inside the packed tree.
- **A renewed certificate** (the current one is valid until 2027-11-05): re-sign both scripts with it and change
  `SETUP_SIGNER_THUMBPRINT` plus the thumbprint in `ci.yml` and `release-windows.yml`, in one release. The scripts ship
  inside the App that checks them, so the pin and the signature always change together.

## Path A — local signed build (fastest; for handing a fresh user a build today)

On this Mac, once the Developer-ID cert is in the login keychain:

```bash
# one-time: store a notarytool profile in the keychain (operator runs this)
xcrun notarytool store-credentials AIOS_NOTARY \
  --apple-id "<apple-id>" --team-id "<team-id>" --password "<app-specific-pw>"

# then, per build:
export APPLE_ID="<apple-id>"
export APPLE_APP_SPECIFIC_PASSWORD="<app-specific-pw>"
export APPLE_TEAM_ID="<team-id>"
npm run dist                 # compile + electron-builder --mac dmg (signs + notarizes)
node scripts/verify-signing.mjs   # codesign --verify · hardened runtime · spctl --assess
```

`verify-signing.mjs` green ⇒ the `.dmg` under `dist/` is Gatekeeper-clean and
safe to hand to a fresh user. This is the honest input to the
virgin-account test (an *unsigned* build would fail the test on a wall that
isn't our product's fault).

## Path B — CI release (durable; the version that ships publicly)

Store the credentials as secrets of the **`release` environment** (Settings →
Environments → `release` → Environment secrets), never as repository secrets:

| Secret | What |
|---|---|
| `MAC_CSC_LINK` | base64 of the Developer ID Application `.p12` — **`openssl base64 -A -in cert.p12`**. Not plain `base64`: on macOS it wraps at 76 columns, and a wrapped secret fails *silently* in CI (electron-builder reports `not a file`, which reads as a missing secret rather than a malformed one) |
| `MAC_CSC_KEY_PASSWORD` | the `.p12` export password |
| `APPLE_ID` | Apple ID used for notarization |
| `APPLE_APP_SPECIFIC_PASSWORD` | app-specific password for that Apple ID |
| `APPLE_TEAM_ID` | the Developer Team ID that owns the certificate (`Pulsar Labs`) |
| `ES_USERNAME`, `ES_PASSWORD`, `ES_CREDENTIAL_ID`, `ES_TOTP_SECRET` | SSL.com eSigner, for the Windows signature (`release-windows.yml`) |

**Why an environment.** Anyone with write access can push a branch, and a workflow on
that branch can read every repository secret. An environment secret is handed only to
a job that names the environment, and the `release` environment admits a job only when
it runs from `main` or a `v*` tag, after the owner approves it. The five workflows that name
it: `release.yml`, `release-linux.yml`, `release-windows.yml`, `release-publish.yml` and `canary.yml`.

**Who can release.** Only the owner can create a `v*` tag (a tag ruleset), and only the
owner can approve the `release` environment. Cut a release by pushing the annotated tag
on the merge commit:

```bash
git tag -a vX.Y.Z -m "AIOS App X.Y.Z" <merge-commit>
git push origin vX.Y.Z
```

The tag starts three runs (macOS, Linux, Windows), and each waits for approval: open
each run and choose *Review deployments* → `release` → *Approve and deploy*. Approve the
three together. Linux and Windows wait 30 minutes for the macOS manifest, so a macOS run
approved much later than the others makes them time out. Before approving a run you did
not start yourself, read its branch and inputs on the run page: the Linux and Windows
lanes take a `ref` input that builds any commit.

A secret missing from the environment never ships a worse build: macOS stops at its
credentials preflight and Windows at its unsigned check, both before anything is
attached, so the release stays a draft, which no updater reads. Enter the secret and
re-run that lane for the tag. **A re-run asks for approval again**: it waits in *Waiting*
until the owner approves it, the same way as the first run.

### Approvals, in order (the release sheet's tag step copies this)

Every run in the `release` environment waits for the owner, and only the owner can approve
one. A run left unapproved sits in *Waiting*; nothing else points at it.

1. **The three tag runs** (macOS, Linux, Windows): right after the tag is pushed, all three
   together. Linux and Windows wait 30 minutes for the macOS manifest, so a macOS run approved
   late makes them time out.
2. **Any re-run of a lane**, after a runner outage, a network failure or a missing secret,
   waits for a new approval before it builds. A re-run after the hand check replaces files on
   the draft and changes the pin, so record the new pin before the hand check that follows it.
3. **Publish release**: after the hand check passes, with the tag and the pin.

A canary run (`canary.yml`, from `main`) asks for the same approval.

`.github/workflows/release.yml` then, on `macos-14`:
**build → Apple codesign + notarize → `verify-signing.mjs` → assert
`latest-mac.yml` exists → publish** the `.dmg` + `.blockmap` + `latest-mac.yml`
to the GitHub Release → confirm the assets landed. Verify runs *before* publish,
so a broken signature never reaches a user.

### The hold for the hand check, then *Publish release* (#342)

Each lane ends at `scripts/release-gate.mjs`. When the last lane completes the set, the gate checks every
platform's feed on the draft and **leaves it a draft**: its log reads `READY and stays a DRAFT for the hand
check`. Under that, it lists each file with its `sha256`, then one line, `release-gate: pin <64 hex>`, a single
value for every file name and digest on the draft. No updater reads a draft, so the signed files can be checked
first (for the App, the Intel install on the draft's universal dmg; the dmg's `shasum -a 256` must equal its
listed digest). Record the pin with the hand check.

**Rehearse an update on Windows** (#437), while the release is still a draft: **Actions → Rehearse an update (Windows) →
Run workflow** from `main`, with the tag and the number of its *Release (Windows)* run. On a new GitHub computer it
installs that run's signed installer, offers it four files it must refuse, then the same file as the next version, and
looks at what Windows has afterwards. It needs no approval, because it signs and publishes nothing. The release run keeps its installer for 7
days, so run it within that time. Compare the `sha256` it prints with `AIOS-x64.exe` on the draft.

If it doesn't end with `PASS`, don't publish yet: find out why first. The maintainer decides what it means for the
release. It does not cover the real download page, Windows' own warnings, an everyday account or open sessions. The
Mac has its own: `scripts/rehearse-update.mjs`.

After the hand check passes, start **Actions → Publish release → Run workflow** from `main`, with the tag and
the pin. It runs in the `release` environment, so approve it like the lanes. Then the gate:

- **refuses unless the `release` environment requires a reviewer.** An environment that is missing is created
  with no protection, so a run that cannot read a reviewer rule publishes nothing;
- **refuses unless the draft's files still give the recorded pin.** A lane re-run that replaced a file after the
  hand check changes the pin;
- checks all three feeds again and publishes: a release tag as the latest release, a `-beta.N` tag as a
  pre-release. A draft still missing a platform is refused, and the run fails.

If the hand check fails, do not run it: the draft stays a draft.

### Are the files the ones CI built? (#320)

Run by hand, on the draft before *Publish release* and again after it:

```sh
npm run compile && node scripts/release-digests.mjs --tag vX.Y.Z
```

For each file on the release it prints GitHub's `sha256` for it, the `sha256` of the same-named file in every run
artifact CI kept for the tag (a re-run or a dispatch counts; any one matching is enough, and the line names that run),
and the verdict. Only artifacts from this repository's own runs of the lane's release workflow for the tag are compared
(a push of the tag at its commit, or a manual dispatch whose own log says it built the tag, or a ref at the tag's commit).
A dispatch that built another ref reads *built <ref>, not the tag*, never a pass; a dispatch whose log cannot be read,
and an artifact of the same name from any other run, are listed as ignored. It reads only; no lane runs it.

- **Exit 0, PASS:** every file matched.
- **Exit 2, INCOMPLETE:** nothing failed, but some file was not compared because no CI artifact holds it. Today only the
  Windows lane keeps one (`AIOS-windows-x64-<tag>`, the installer), so the macOS and Linux files and the feeds read
  *not compared*. That is never a pass.
- **Exit 1, FAIL:** a file differs from CI's copy, a file has no digest on the release, or a lane that keeps an artifact
  has none for the tag. Artifacts are kept 7 days, so after that the check fails for that lane and says so.

## Before you tag — the framework this release pairs with (#259)

Each App release ships against one framework release, and declares it in `package.json`:

```json
"aios": { "requires": { "framework": "v0.8.22" } }
```

Set it at each cut to the framework release the shipment pairs with (the release plan names it; the
framework's own CHANGELOG entry names this App version back, in its `pairs:` line). It ships inside
the app, and a test fails when it is missing or not a release tag. What's New names the same release.

What the App does with it, on each framework check:

- **The vault's framework is older** (its `plugins/aios/.claude-plugin/plugin.json` version is below the
  declared tag) **and the check says an update is there to bring.** With *Automatic updates: yes*, the
  App runs `/aios:update` once for this App version, through the framework pill's own path: a named,
  visible `update` session whose first prompt is the command. With *no*, the pill reads *update
  needed*, names both versions in its tooltip, and one click runs it.
- **It types the command and stops.** It never answers a question the update asks: *Automatic updates:
  yes* is not consent to replace a script that runs by itself (The-AIOS/aios#347's hold), so the
  question waits in the pane for the operator. `frameworkPair.test` runs a fake update that asks it,
  and fails if anything was typed after the command.
- **The other direction.** When the vault framework's `pairs:` line asks for a newer App than this one,
  the App says so once per required version and points to *Check for AIOS App Updates*. The grammar is
  the framework's (The-AIOS/aios#438); both repos test against one fixture,
  `src/test/fixtures/changelog-pairs.cases.json` here, hash-pinned. Change it in one PR per repo.
- **There is no beta channel until #294 decides one.** Every release today is a plain `vX.Y.Z`; what follows
  is what the gate already does if a beta is ever cut, and nothing here asks for one.
- **A beta (`vX.Y.Z-beta.N`) goes public as a pre-release, never latest** (`scripts/release-gate.mjs`, its
  arguments in `src/core/releaseGate.ts` `publishArgs`), so the stable feed (`releases/latest`) never
  offers it; any other tag shape is refused. Before cutting one, dry-run its feed names:
  `npx electron-builder --mac zip:arm64 --publish never -c.mac.identity=null -c.mac.notarize=false -c.extraMetadata.version=X.Y.Z-beta.N -c.directories.output=/tmp/beta-dry`
  must write `latest-mac.yml`, the name the gate requires (measured with electron-builder 26.15.2; a test
  pins the conditions).
- **Already on the pair, a framework that cannot be read, nothing to bring yet** (the framework
  release is not out, or the vault is on a testing branch): nothing new is shown.
- **The framework tag first, every time.** The App knows the release is out when its tag
  (`aios.requires.framework`, e.g. `v0.8.22`) is on the framework's remote. Its update check reads the tags
  in the same `ls-remote`. Until then the pair neither runs nor offers, even if `main` has moved, so the
  one automatic run is never spent on something older than the pair. Publish the framework tag before
  the App release. A vault whose framework remote has no upstream tags (a fork that never pushed them,
  a mirror) never gets the pair: neither the run nor the offer. The ordinary update pill still works there.
- **`-beta.N` only.** `publishArgs` makes `vX.Y.Z-beta.N` a pre-release and refuses any other suffix
  (`-rc1`, `-hotfix`). `check:whatsnew` compares a cut with the newest plain `vX.Y.Z` tag, never a
  beta, so the stable release after a beta does not compare itself with its own beta.

## Before you tag — What's New, seen in the App (operator rule, 0.11.0)

The LAST step before any version tag. What's New is written when a release is scoped, and the release
keeps changing under it: 0.11.0 was tagged describing features its own test rounds had removed or
renamed, and was caught only because the release gate held the draft.

Preferred: the operator opens What's New in the dev window they are already testing in (menu → What's
New), at the exact commit about to be tagged. A live view beats screenshots (operator, 0.12.0). When
there is no test window, or the copy needs reviewing away from the Mac:

```bash
npm run whatsnew:shot     # renders What's New in the real App (isolated) → ~/Downloads/AIOS-<v>-whats-new-<n>.png (one per scroll page) + .txt
```

Either way, re-read it against every test round of the release, and tag only after the operator's yes. Rank the copy by what someone notices in their first ten minutes after updating; plumbing
belongs in the GitHub notes, not What's New.

## After the release ships — close its branches

Every branch is work in flight. Once the release PR is merged and the release is published, nothing on its branches is
in flight any more, so they go, the same day:

- the release branch (`release/<version>`) and every branch merged into it (each fix's own branch, any contributed PR
  head pushed to this repo);
- any other branch fully contained in `main`: `git merge-base --is-ancestor origin/<branch> origin/main` succeeds.

Branches merged by PR are already deleted by GitHub (the repo setting "Automatically delete head branches" is on). The
ones it never sees are the ones merged locally into a release branch, which is how most fixes land. Left alone they pile
up: 0.15.0 left fifteen behind. A branch that is NOT contained in `main` stays until its owner decides; it is
unfinished work, not clutter.

The open branches should read as the list of what is in flight: `main`, the next release branch while one is being cut,
and one branch per open PR.

## How auto-update works (electron-updater, not Tauri)

- The `publish` block in `package.json` (`provider: github`, `The-AIOS/aios-app`)
  makes electron-builder write **`latest-mac.yml`** to each versioned Release.
- The app checks on boot + every 6h (`src/main/updater.ts`, **packaged builds
  only**), downloads in the background, raises a **native OS notification** when
  staged, and installs on the next quit. Zero in-app UI required for the happy
  path; a "restart to update" affordance folds into the Needs-you inbox card
  later (batch G).
- **Each platform checks an update differently before it installs it.** macOS: the code signature (above).
  Windows: the installer's Authenticode signature must be Valid and its signer must match, key for key, a DN in
  `build.win.signtoolOptions.publisherName` (package.json), which the build writes into `app-update.yml`. Linux: the
  App checks and offers the download from the releases page, and never downloads or installs an update itself
  (`src/core/updateMode.ts`), because a Linux package in the feed carries only a checksum from the same release.
- **Renewing the Windows certificate.** The list is a list so a new certificate can be added before it signs anything.
  If the renewed certificate's subject differs in any of CN, O, L or C, ship a release that lists **both** DNs, signed
  with the old certificate, before the first release signed with the new one. Otherwise every installed App refuses
  that release as an update. The lane (`scripts/verify-publisher.cjs`) refuses a build whose signer is not listed.
- **One Release per version is the feed** — electron-updater polls the newest
  Release and reads its `latest-mac.yml`. We deliberately do **not** copy Buzz's
  separate rolling `-latest` release: that is a Tauri-updater idiom; the
  electron-native shape is simpler and correct.

## One Mac build for both CPUs — and the download names (#303)

The Mac build is **universal**: one `AIOS.app` holding an arm64 and an x86_64 slice, so the same
installer runs on Apple Silicon and on Intel. `build.mac.target` lists `universal` for the dmg and
the zip; electron-builder builds each architecture and merges them with `lipo`.

- **Files:** `AIOS-universal.dmg` (install) and `AIOS-universal.zip` (update), about 223 MB each
  against 125 MB for the old arm64-only build.
- **Never put `arm64` in the name of a file the feed lists.** electron-updater's `MacUpdater` drops
  every file with `arm64` in its name on an Intel Mac. On an Apple-silicon Mac it keeps *only* those,
  when there are any. Either way, a wrongly named file breaks somebody's update. The feed gate
  (`src/core/releaseAssets.ts`) checks both CPUs against what `latest-mac.yml` lists.
- **Download names.** Up to 0.18.1 the installer was `AIOS-arm64.dmg`, and old links point at
  `releases/latest/download/AIOS-arm64.dmg`. `release.yml` therefore attaches the universal dmg a
  second time under that name. It is install-only: it is copied after electron-builder writes
  `latest-mac.yml`, and the step fails if the feed ever names it. Keep it until the README, the site
  and anything else that is ours links to `AIOS-universal.dmg`, and for a few releases after that
  for links we don't control. Dropping it later means removing that one step. Old links then 404.
- **Existing arm64 users** take the universal zip on their next update: with no arm64-named zip in
  the feed, `MacUpdater` falls back to the others. It is a full download. That is not new, because
  the release attaches no `*.zip.blockmap`, so every Mac update has always been a full download
  (`MacUpdater` falls back when the blockmap is missing).
- **Native module.** node-pty's prebuilt binaries (`prebuilds/darwin-*`) and `electron-rebuild`'s
  copy (`bin/`) stay out of the package. They are single-architecture files identical in both
  slices, which the merge refuses, and node-pty loads `build/Release`, which electron-builder
  rebuilds per architecture and merges. `verify-package` checks that each slice finds a `pty.node`
  and a `spawn-helper` it can load.
- **Where each slice is tested.** The release runs on Apple silicon, so its packaged smoke runs the
  arm64 slice. The x64 slice is smoked natively by `ci.yml` › `mac-intel` on every PR that is
  ready for review, and on every push to a release's PR, on `macos-15-intel`. GitHub's Intel macOS runners end with that image, in fall 2027. Without one,
  nothing tests Intel, and that is the signal to go back to arm64-only.
- **Signing and notarization** cover one bigger bundle: every Mach-O is now fat. That means one
  notarization upload of about 223 MB instead of 125 MB, inside the job's 60-minute limit.

## Canary — a signed build without cutting a version

`.github/workflows/canary.yml` (manual `workflow_dispatch`) builds a **signed +
notarized arm64 `.dmg` from `main`**, verifies it, and uploads it as a
**7-day Actions artifact** — no tag, no Release, no updater feed. Use it to hand
a non-technical tester a Gatekeeper-clean build to try without touching the version or
the auto-update channel. It reads the signing secrets, so it runs in the `release`
environment: from `main` only (other branches are refused) and after the owner
approves the run. A branch build for a tester is a local signed build (Path A).

## If signing or launch fails — entitlements

`build/entitlements.mac.plist` grants only `com.apple.security.cs.allow-jit`
(V8 needs it). Because the app bundles a **native** module (`node-pty`,
`asarUnpack`'d) and spawns child processes (`claude` in PTYs), a signed/notarized
build *may* need one or more of the candidates documented in that file
(`allow-unsigned-executable-memory`, `disable-library-validation`, …). **Add on
evidence** — a real sign or launch failure — never preemptively; each one weakens
the hardened runtime.

## Publishing @the-aios/surface-core (the package the App and Glass share)

`packages/core` is published to npm as `@the-aios/surface-core`, and only from its own repository,
[The-AIOS/surface-core](https://github.com/The-AIOS/surface-core): no workflow here publishes it. The
App resolves the package from this workspace, so an App release never waits on npm; Glass installs the
exact version from npm. The workspace copy must stay the same bytes as the published version it names:
a change to `packages/core` lands here, is carried to surface-core, and is published from there under a
new version before Glass moves to it.

## Supply-chain hygiene (the release path ships to non-technical users)

`persist-credentials: false` on checkout keeps no token in `.git`. Adopt further
Buzz hardening proportionally as the App goes public: SHA-pin actions, hash-check
downloaded tools, disable the dependency cache in the signing job. Once the repo
is public, replace the release's asset-presence check with a true HTTP
reachability probe on each `browser_download_url`.
