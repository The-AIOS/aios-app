#!/usr/bin/env node
/**
 * verify-package — does the app we are about to SHIP actually launch?
 *
 * Every gate this repo had could pass while the shipped dmg was dead on arrival. 197 unit
 * tests, `check:tokens` and `npm run smoke` all run against SOURCE, where Electron is
 * node_modules/electron: its bundle is named "Electron", its helpers are "Electron Helper.app",
 * and its Info.plist is upstream's. None of them can observe a PACKAGING mistake.
 *
 * That is not hypothetical. Setting `CFBundleName: "The-AIOS"` in extendInfo — a change that
 * reads purely cosmetic — made every packaged build abort at startup with
 *
 *     FATAL electron_main_delegate_mac.mm:66  Unable to find helper app
 *
 * because Electron derives the helper path from CFBundleName and went looking for
 * "The-AIOS Helper.app" inside a bundle that ships "AIOS Helper.app". Green everywhere,
 * DOA in the operator's hands. So the packaged bundle gets checked as the artifact it is.
 *
 * Three checks, cheapest first:
 *   1. STATIC — CFBundleName must match the helper apps actually present, and all four must
 *      exist and be executable. Instant, deterministic, and would have caught the above.
 *   2. CONTENTS — read the asar header and refuse a bundle carrying things we do not ship
 *      (today: the compiled test suite). Also invisible to source, for the same reason.
 *   3. LIVE — run the packaged binary with `--smoke` (the in-app gate) and require a clean
 *      exit. The only check that can prove the shipped artifact runs.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GLIBC_CEILING, cmpVersion, maxGlibcOfFile } from './glibc.mjs';
import { bundleArchs, canRunNatively, liveSmokePlan, missingSlices, parseLipoArchs, ptyDirsFor } from './macArch.mjs';

const HELPERS = ['', ' (GPU)', ' (Renderer)', ' (Plugin)'];
/* How long the packaged --smoke may run before the harness gives up on it. The fast gates take well
   under a minute, but with AIOS_SMOKE_CHAT=1 the run also drives a REAL claude session (a model call,
   /clear, /resume), which is slower and not the app's fault when it is. A kill at the old fixed 90 s
   would read as "the packaged app failed" when it was the harness running out of patience, so the
   limit is longer in that mode and AIOS_VERIFY_TIMEOUT_MS overrides it. */
const SMOKE_TIMEOUT_MS = Number(process.env.AIOS_VERIFY_TIMEOUT_MS) || (process.env.AIOS_SMOKE_CHAT === '1' ? 300_000 : 90_000);
/* Each packaged smoke runs in its own process group, so the kill below takes the claude session and
   shell the gate spawned with it instead of leaving them behind. */
const killTree = (p) => { try { process.kill(process.platform === 'win32' ? p.pid : -p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } } };

/**
 * What the packaged smoke said about the chat view, read from its own output. `verify-package` used to
 * print the output only on failure, so a pass could not say whether the chat gate ran or skipped.
 * - "chat assets" never skips: it needs no model, and proves marked / highlight.js / the stylesheet /
 *   the preload bridge / the sanitizer work from inside app.asar. A packaged run without its OK line
 *   is a failure, not a pass.
 * - "chat view" drives a real claude session and may skip on a machine with no login. With
 *   AIOS_SMOKE_CHAT=1 the app itself turns a skip into a failure; here it is reported either way.
 */
function chatGateLines(out) {
  /* The fast gates' time against their ceiling rides along: it is the number that says whether a slower
     CPU (an Intel Mac, #303) still fits, and a pass that hides it cannot answer that. */
  const lines = out.split('\n').map((l) => l.trim())
    .filter((l) => /^shell-smoke: (chat (assets|view) (OK|SKIPPED|FAILED)|fast gates took|FAIL — the fast gates)/.test(l));
  const assets = lines.some((l) => /^shell-smoke: chat assets OK/.test(l));
  const view = lines.some((l) => /^shell-smoke: chat view OK/.test(l)) ? 'ran' : lines.some((l) => /^shell-smoke: chat view SKIPPED/.test(l)) ? 'skipped' : 'absent';
  return { lines, assets, view };
}

/* Linux and Windows: print the chat gate lines of a smoke that exited 0 and require "chat assets OK" among them. It
   needs no model, so it is the one chat gate a CI runner can hold to. The "chat view" gate (a real claude session) is
   only reported, as on macOS without AIOS_SMOKE_CHAT. */
function chatAssetsProven(out, label) {
  const g = chatGateLines(out);
  for (const l of g.lines) console.log(`verify-package:   ${l}`);
  if (!g.assets) fail(`${label}: packaged --smoke exited 0 but never printed "chat assets OK" — the chat view's assets (marked, highlight.js, stylesheet, preload, sanitizer) were not proven inside the asar`);
  return g.assets;
}

const fail = (msg) => { console.error(`verify-package: ✗ ${msg}`); process.exitCode = 1; };
const ok = (msg) => console.log(`verify-package: ✓ ${msg}`);

/**
 * The shipped asar must not carry the compiled test suite.
 *
 * The recursive `out` glob in build.files swept `out/test` into every build — 62 files, 872K,
 * and 46% of the
 * compiled JS we shipped. Size is not the argument (872K against a 122MB dmg is noise). The
 * argument is that each test quotes our internal defect record verbatim, one `npx asar extract`
 * reads all of it, and everything inside a signed + notarized bundle is code we are vouching
 * for. The test suite is not code we ship.
 *
 * Guarded HERE rather than in a unit test because the mistake is invisible to source: the
 * exclusion lives in packaging config, and only the artifact can answer whether it took.
 *
 * The asar header is read directly (4 uint32s, then the JSON tree) rather than shelling out to
 * @electron/asar — CI must not need a network fetch to answer this.
 *
 * NOTE the control: it asserts the parse actually SAW the tree before concluding "no tests".
 * A header it could not read would otherwise report a clean bundle, which is the failure mode
 * this whole file exists to refuse — a check that cannot fail is not a check.
 */
function checkNoTests(asar, label) {
  if (!fs.existsSync(asar)) return fail(`${label}: no app.asar to inspect`);
  let files;
  try {
    const fd = fs.openSync(asar, 'r');
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const len = head.readUInt32LE(12);
    const json = Buffer.alloc(len);
    fs.readSync(fd, json, 0, len, 16);
    fs.closeSync(fd);
    files = JSON.parse(json.toString('utf8')).files;
  } catch (e) {
    return fail(`${label}: could not read the asar header (${e.message}) — cannot certify its contents`);
  }
  // control: the parse has to have seen a real tree, or "no tests" means nothing
  if (!files?.out?.files || !files.out.files.main) {
    return fail(`${label}: asar header parsed but does not look like our bundle — refusing to certify it`);
  }
  const kids = Object.keys(files.out.files);
  if (kids.includes('test')) {
    return fail(`${label}: the compiled test suite is inside the shipped asar (out/test) — check build.files`);
  }
  ok(`${label}: no test suite in the shipped asar (out/ carries ${kids.join(', ')})`);
  checkSharedCore(files, label);
}

/**
 * The shared package must be inside the asar, whole, and only its build.
 *
 * `@the-aios/surface-core` is a workspace of this repo: in node_modules it is a LINK to packages/core, not
 * a folder npm unpacked. Main requires it at startup (`@the-aios/surface-core/sendQueue` and the rest), so
 * a packager that skipped the link, or copied it without its compiled dist/, ships an app that
 * dies on its first require. The packaged --smoke would catch that too, but only where it runs
 * and only as "the app did not start"; this says which file is missing.
 *
 * The expected list is read from packages/core/src, so a module added to the package and left out
 * of the bundle fails here without anyone updating a list.
 */
function checkSharedCore(files, label) {
  const core = files.node_modules?.files?.['@the-aios']?.files?.['surface-core']?.files;
  if (!core) return fail(`${label}: @the-aios/surface-core is not in the shipped asar — main requires it at startup`);
  const srcDir = path.join('packages', 'core', 'src');
  if (!fs.existsSync(srcDir)) return fail(`${label}: ${srcDir} not found — run verify:package from the repo root`);
  const modules = fs.readdirSync(srcDir).filter((f) => f.endsWith('.ts')).map((f) => f.slice(0, -3));
  if (!modules.length) return fail(`${label}: no modules found in ${srcDir} — refusing to certify an empty list`);
  const dist = core.dist?.files || {};
  const missing = modules.filter((m) => !dist[`${m}.js`]);
  if (missing.length) {
    return fail(`${label}: @the-aios/surface-core is in the asar without its compiled modules: ${missing.join(', ')} — was the package built before packaging?`);
  }
  if (!core['package.json']) return fail(`${label}: @the-aios/surface-core is in the asar without its package.json — its subpath exports cannot resolve`);
  const stray = ['test', '.test-out', 'node_modules'].filter((d) => core[d]);
  if (stray.length) {
    return fail(`${label}: @the-aios/surface-core ships ${stray.join(', ')} inside the asar — only its build belongs there`);
  }
  ok(`${label}: @the-aios/surface-core is in the asar with all ${modules.length} modules`);
}

/** Every packaged .app electron-builder just produced. */
function bundles() {
  const dist = 'dist';
  if (!fs.existsSync(dist)) return [];
  const out = [];
  for (const d of fs.readdirSync(dist)) {
    if (!/^mac/.test(d)) continue;                       // mac-arm64, mac (x64), mac-universal
    const dir = path.join(dist, d);
    for (const a of fs.readdirSync(dir)) if (a.endsWith('.app')) out.push(path.join(dir, a));
  }
  return out;
}

/** Every packaged Linux tree electron-builder just produced (linux-unpacked, linux-arm64-unpacked…). */
function linuxTrees() {
  const dist = 'dist';
  if (!fs.existsSync(dist)) return [];
  return fs.readdirSync(dist)
    .filter((d) => /^linux.*-unpacked$/.test(d))
    .map((d) => path.join(dist, d))
    .filter((d) => fs.statSync(d).isDirectory());
}

function plist(app, key) {
  try {
    return execFileSync('defaults', ['read', path.resolve(app, 'Contents/Info.plist'), key],
      { encoding: 'utf8' }).trim();
  } catch { return ''; }
}

function checkStatic(app) {
  const name = plist(app, 'CFBundleName');
  const exe = plist(app, 'CFBundleExecutable');
  if (!name) return fail(`${app}: no CFBundleName`);
  if (!fs.existsSync(path.join(app, 'Contents/Resources/app.asar.unpacked/scripts/setup/phase1-prerequisites.sh'))) {
    return fail(`${app}: phase1-prerequisites.sh was not unpacked from the asar (build.asarUnpack must list scripts/setup/**, #216)`);
  }

  const fw = path.join(app, 'Contents/Frameworks');
  const present = fs.existsSync(fw)
    ? fs.readdirSync(fw).filter((f) => f.endsWith('Helper.app') || /Helper \(/.test(f))
    : [];
  if (!present.length) return fail(`${app}: no helper apps in Contents/Frameworks`);

  // the prefix Electron will build its path from
  const prefix = present[0].replace(/ Helper.*$/, '');
  if (prefix !== name) {
    return fail(`${app}: CFBundleName is "${name}" but the helpers are "${prefix} Helper.app". `
      + `Electron resolves the helper path from CFBundleName, so this build cannot start. `
      + `CFBundleName must equal productName — put an Apple-facing name in the bundle id or `
      + `the App Store listing, never here.`);
  }
  for (const suffix of HELPERS) {
    const n = `${name} Helper${suffix}`;
    const p = path.join(fw, `${n}.app`, 'Contents/MacOS', n);
    try { fs.accessSync(p, fs.constants.X_OK); } catch { return fail(`${app}: missing/unexecutable helper ${n}`); }
  }
  ok(`${path.basename(path.dirname(app))}: CFBundleName "${name}" matches all 4 helpers (exe "${exe}")`);
  return true;
}

/**
 * Every CPU the app runs on must find a terminal it can load. A process loads node-pty's native
 * module from the first of node-pty's own folders that has one (macArch.ptyDirsFor), so for each
 * slice of the main executable that file — and the spawn-helper beside it, which node-pty execs for
 * every terminal — must contain that slice. Measured on an unsigned build: an x64 bundle loads an
 * x86_64 build/Release/pty.node and also carries an arm64-only prebuild nobody loads; a universal
 * bundle whose loaded module lacked one slice would boot on that CPU with every terminal dead. (#303)
 */
function checkNativeArchs(app) {
  const label = path.basename(path.dirname(app));
  const archs = bundleArchs(app);
  if (!archs.length) return fail(`${label}: cannot read the main executable's architecture (lipo -archs)`);
  const pty = path.join(app, 'Contents/Resources/app.asar.unpacked/node_modules/node-pty');
  const lipo = (f) => { try { return parseLipoArchs(execFileSync('lipo', ['-archs', f], { encoding: 'utf8' })); } catch { return []; } };
  for (const slice of archs) {
    const dir = ptyDirsFor(slice).map((d) => path.join(pty, d)).find((d) => fs.existsSync(path.join(d, 'pty.node')));
    if (!dir) return fail(`${label}: no node-pty pty.node a ${slice} process would load — every terminal is dead on that CPU`);
    for (const f of ['pty.node', 'spawn-helper']) {
      const miss = missingSlices([slice], lipo(path.join(dir, f)));
      if (miss.length) {
        return fail(`${label}: ${path.relative(pty, path.join(dir, f))} lacks ${slice}, and a ${slice} process loads it — every terminal is dead on that CPU`);
      }
    }
  }
  ok(`${label}: ${archs.join('+')} — node-pty loads a matching pty.node and spawn-helper for every slice`);
  return true;
}

/** Run the PACKAGED binary's own smoke gate. */
function checkLive(app) {
  const exe = plist(app, 'CFBundleExecutable') || 'AIOS';
  const bin = path.join(app, 'Contents/MacOS', exe);
  const arch = execFileSync('uname', ['-m'], { encoding: 'utf8' }).trim();
  /* Only a bundle this machine runs NATIVELY gets its live smoke: under Rosetta an x64 build is slow
     enough to trip the smoke's own time ceiling, which would fail a healthy build. Which CPU the
     bundle is for comes from its Mach-O header — electron-builder writes x64 to plain dist/mac/, so
     the folder name said "native" for an x64 bundle on an Apple-silicon runner (#303). A universal
     bundle contains this machine's slice and runs natively. The skip is printed, never silent; the
     x64 bundle's own smoke runs on an Intel runner (ci.yml, mac-intel). */
  const archs = bundleArchs(app);
  if (!canRunNatively(archs, arch)) {
    console.log(`verify-package: – ${path.basename(path.dirname(app))}: live smoke skipped (bundle is ${archs.join('+') || 'unreadable'}, this machine is ${arch})`);
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const p = spawn(bin, ['--smoke'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      // a packaged app must not be handed the dev tree's state
      env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' },
    });
    let out = '';
    let timedOut = false;
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { timedOut = true; killTree(p); }, SMOKE_TIMEOUT_MS);
    p.on('exit', (code, signal) => {
      clearTimeout(timer);
      const fatal = /FATAL|Unable to find helper app/.test(out);
      if (fatal) {
        fail(`${app}: the packaged app ABORTED at startup:\n    ${out.split('\n').filter(Boolean).slice(-3).join('\n    ')}`);
      } else if (code !== 0) {
        fail(`${app}: packaged --smoke exited ${code}${signal ? ` (${signal})` : ''}${timedOut ? ` — the harness killed it after ${SMOKE_TIMEOUT_MS / 1000} s (AIOS_VERIFY_TIMEOUT_MS to change)` : ''}:\n    ${out.split('\n').filter(Boolean).slice(-6).join('\n    ')}`);
      } else {
        const g = chatGateLines(out);
        for (const l of g.lines) console.log(`verify-package:   ${l}`);
        if (!g.assets) {
          fail(`${app}: packaged --smoke exited 0 but never printed "chat assets OK" — the chat view's assets (marked, highlight.js, stylesheet, preload, sanitizer) were not proven inside the asar`);
        } else if (process.env.AIOS_SMOKE_CHAT === '1' && g.view !== 'ran') {
          fail(`${app}: AIOS_SMOKE_CHAT=1 but the real-session chat gate did not run (${g.view})`);
        } else {
          ok(`${path.basename(path.dirname(app))}: packaged --smoke passed — the shipped artifact launches (chat assets: proven; chat view with a real session: ${g.view})`);
        }
      }
      resolve(!fatal && code === 0);
    });
    p.on('error', (e) => { clearTimeout(timer); fail(`${app}: could not execute — ${e.message}`); resolve(false); });
  });
}

/* ── Linux ─────────────────────────────────────────────────────────────────────────────────
   Same contract as the mac path, different artifact. There is no Info.plist and no helper
   quartet on Linux — one ELF binary plus resources/ — so the STATIC check re-aims at the
   failure this platform actually has:

   node-pty is the only native module here, and it ships NO Linux prebuild (upstream publishes
   darwin-* and win32-* only, which is why the pty e2e test skips off macOS). The Linux binary
   therefore exists solely because `npm run rebuild` compiled it. Build the Linux target on a
   machine that skipped that step — or cross-build from macOS — and electron-builder happily
   packages a tree whose only .node files are Mach-O. Nothing else notices: the app boots, the
   window paints, the menu works, and EVERY terminal is dead on arrival. That is this
   platform's CFBundleName bug — cosmetic-looking, green everywhere, DOA in the operator's
   hands — so it gets the same treatment: check the shipped artifact, by magic number. */
const MAGIC = { '7f454c46': 'ELF', cffaedfe: 'Mach-O', cafebabe: 'Mach-O (fat)', '4d5a9000': 'PE/DLL' };
const magicOf = (f) => {
  try {
    const fd = fs.openSync(f, 'r'); const b = Buffer.alloc(4);
    fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd);
    return MAGIC[b.toString('hex')] ?? `unknown(${b.toString('hex')})`;
  } catch { return 'unreadable'; }
};

function linuxExe(tree) {
  // electron-builder names the executable after package.json `name` unless executableName is
  // set. Resolve it from the artifact rather than assuming, so a later rename cannot make this
  // check silently pass by looking for a file that no longer exists.
  const skip = /^(chrome-sandbox|chrome_crashpad_handler)$/;
  const found = fs.readdirSync(tree).filter((f) => {
    if (skip.test(f) || f.includes('.')) return false;
    const p = path.join(tree, f);
    try { return fs.statSync(p).isFile() && magicOf(p) === 'ELF'; } catch { return false; }
  });
  return found.length ? path.join(tree, found[0]) : '';
}

/* #216: the setup scripts are unpacked beside the app, so Setup runs them from the install folder
   (a real file the antivirus can attribute to the signed app), never a copy in a temp folder. */
function checkSetupUnpacked(tree, label, script) {
  const f = path.join(tree, 'resources/app.asar.unpacked/scripts/setup', script);
  if (!fs.existsSync(f)) return fail(`${label}: ${script} was not unpacked from the asar (build.asarUnpack must list scripts/setup/**)`);
  return true;
}

function checkStaticLinux(tree) {
  const label = path.basename(tree);
  const bin = linuxExe(tree);
  if (!bin) return fail(`${label}: no ELF executable at the tree root`);
  try { fs.accessSync(bin, fs.constants.X_OK); } catch { return fail(`${label}: ${path.basename(bin)} is not executable`); }

  const asar = path.join(tree, 'resources', 'app.asar');
  if (!fs.existsSync(asar)) return fail(`${label}: no resources/app.asar`);
  if (checkSetupUnpacked(tree, label, 'phase1-prerequisites.sh') !== true) return;

  // node-pty must be present as a LINUX binary. It is asarUnpack'd, so it is a real file.
  const ptyRoot = path.join(tree, 'resources/app.asar.unpacked/node_modules/node-pty');
  if (!fs.existsSync(ptyRoot)) return fail(`${label}: node-pty was not unpacked from the asar`);
  const nodes = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (e.name.endsWith('.node')) nodes.push(p);
    }
  };
  walk(ptyRoot);
  if (!nodes.length) return fail(`${label}: node-pty shipped with no .node binary at all`);
  const elf = nodes.filter((n) => magicOf(n) === 'ELF');
  if (!elf.length) {
    const kinds = [...new Set(nodes.map(magicOf))].join(', ');
    return fail(`${label}: node-pty ships ${nodes.length} .node file(s) but NONE is ELF (found: ${kinds}). `
      + `Every terminal in this build would fail to open. Run \`npm run rebuild\` on a Linux host `
      + `before packaging — node-pty publishes no Linux prebuild, so the binary only exists if it was compiled here.`);
  }

  /* Issue 93: built on a newer distro than our users run, the binary loads nowhere older. The live smoke below cannot
     see it, because it runs on the machine that built it. */
  for (const n of elf) {
    const need = maxGlibcOfFile(n);
    if (need && cmpVersion(need, GLIBC_CEILING) > 0) {
      return fail(`${label}: ${path.relative(tree, n)} needs GLIBC_${need}, newer than ${GLIBC_CEILING} (Ubuntu 22.04). `
        + `It would not load on Ubuntu 24.04 or older (issue 93). Build Linux on ubuntu-22.04, not ubuntu-latest.`);
    }
  }

  ok(`${label}: ${path.basename(bin)} is ELF+executable, app.asar present, node-pty has ${elf.length} ELF binary(ies), none needs glibc above ${GLIBC_CEILING}`);
  return true;
}

function checkLiveLinux(tree) {
  const label = path.basename(tree);
  const bin = linuxExe(tree);
  if (!bin) return Promise.resolve(false);

  /* chrome-sandbox must be root-owned mode 4755 to be usable. electron-builder cannot set that
     (the build does not run as root), so an UNINSTALLED tree always fails closed with
     "The SUID sandbox helper binary was found, but is not configured correctly". That is a
     property of the unpacked dir, not of the build — the .deb's postinst and the AppImage
     runtime both handle it — so drop the sandbox for this gate and say so rather than
     reporting a packaging failure that is not one. */
  const sb = path.join(tree, 'chrome-sandbox');
  let suid = false;
  try { const st = fs.statSync(sb); suid = st.uid === 0 && (st.mode & 0o4000) !== 0; } catch { /* absent */ }
  const args = ['--smoke', ...(suid ? [] : ['--no-sandbox'])];

  return new Promise((resolve) => {
    const p = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' },
    });
    let out = '';
    let timedOut = false;
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { timedOut = true; killTree(p); }, SMOKE_TIMEOUT_MS);
    p.on('exit', (code, signal) => {
      clearTimeout(timer);
      const fatal = /FATAL|Trace\/breakpoint trap/.test(out);
      if (fatal) {
        fail(`${label}: the packaged app ABORTED at startup:\n    ${out.split('\n').filter(Boolean).slice(-3).join('\n    ')}`);
      } else if (code !== 0) {
        fail(`${label}: packaged --smoke exited ${code}${signal ? ` (${signal})` : ''}:\n    ${out.split('\n').filter(Boolean).slice(-6).join('\n    ')}`);
      } else {
        if (chatAssetsProven(out, label)) ok(`${label}: packaged --smoke passed${suid ? '' : ' (--no-sandbox: chrome-sandbox not SUID in an unpacked tree)'} — the shipped artifact launches (chat assets: proven)`);
      }
      resolve(!fatal && code === 0);
    });
    p.on('error', (e) => { clearTimeout(timer); fail(`${label}: could not execute — ${e.message}`); resolve(false); });
  });
}

/* ── Windows ───────────────────────────────────────────────────────────────────────────────
   Same contract, third artifact. No Info.plist, no ELF, no chrome-sandbox — a win*-unpacked tree
   with AIOS.exe at the root plus resources/. The failure this platform actually has is the mirror
   of Linux's: node-pty is the only native module, and a build that skipped the rebuild/prebuild
   step packages a tree whose .node files are the wrong shape — the app boots, the window paints,
   and EVERY terminal is dead on arrival. node-pty DOES publish a win32 prebuild (unlike Linux), and
   on Windows the pty backend also needs its ConPTY/winpty helper binaries present, so the static
   check asserts a PE .node AND the helper set. */
const isPE = (f) => {
  // Probe only the 2-byte 'MZ' DOS signature — the 4-byte '4d5a9000' constant assumes DOS-stub
  // bytes that a valid PE does not guarantee, so it would false-negative a genuine binary.
  try { const fd = fs.openSync(f, 'r'); const b = Buffer.alloc(2); fs.readSync(fd, b, 0, 2, 0); fs.closeSync(fd); return b[0] === 0x4d && b[1] === 0x5a; } catch { return false; }
};

function windowsTrees() {
  const dist = 'dist';
  if (!fs.existsSync(dist)) return [];
  return fs.readdirSync(dist)
    .filter((d) => /^win.*-unpacked$/.test(d))
    .map((d) => path.join(dist, d))
    .filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}

function windowsExe(tree) {
  // electron-builder names it <productName>.exe (AIOS.exe). Resolve from the artifact and match by
  // the PE signature — do NOT reuse linuxExe (it rejects any name containing '.' and requires ELF,
  // both of which exclude AIOS.exe). Prefer AIOS.exe; skip the (un)installer/elevate helpers.
  const skip = /uninst|squirrel|elevate/i;
  const exes = fs.readdirSync(tree).filter((f) => f.toLowerCase().endsWith('.exe') && !skip.test(f));
  const pick = exes.find((f) => f === 'AIOS.exe') || exes.find((f) => isPE(path.join(tree, f)));
  return pick ? path.join(tree, pick) : '';
}

function checkStaticWindows(tree) {
  const label = path.basename(tree);
  const bin = windowsExe(tree);
  if (!bin) return fail(`${label}: no PE executable (AIOS.exe) at the tree root`);
  if (!isPE(bin)) return fail(`${label}: ${path.basename(bin)} is not a PE binary`);

  const asar = path.join(tree, 'resources', 'app.asar');
  if (!fs.existsSync(asar)) return fail(`${label}: no resources/app.asar`);
  for (const sc of ['phase1-prerequisites.ps1', 'install-tool.ps1']) if (checkSetupUnpacked(tree, label, sc) !== true) return;

  const ptyRoot = path.join(tree, 'resources/app.asar.unpacked/node_modules/node-pty');
  if (!fs.existsSync(ptyRoot)) return fail(`${label}: node-pty was not unpacked from the asar`);
  const nodes = [];
  const helpers = new Set();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (e.name.endsWith('.node')) nodes.push(p);
      if (/^(winpty-agent\.exe|winpty\.dll|conpty\.node|OpenConsole\.exe)$/i.test(e.name)) helpers.add(e.name);
    }
  };
  walk(ptyRoot);
  if (!nodes.length) return fail(`${label}: node-pty shipped with no .node binary at all`);
  const pe = nodes.filter(isPE);
  if (!pe.length) {
    const kinds = [...new Set(nodes.map(magicOf))].join(', ');
    return fail(`${label}: node-pty ships ${nodes.length} .node file(s) but NONE is a PE binary (found: ${kinds}). `
      + `Every terminal in this build would fail to open.`);
  }
  // The ConPTY/winpty helper set must be unpacked too, or terminals die at runtime the way a
  // wrong-ABI .node kills them — the win32 analog of the Linux ELF check catching a bad module.
  if (!helpers.size) return fail(`${label}: node-pty unpacked but no ConPTY/winpty helper (winpty-agent.exe / winpty.dll / conpty.node) — terminals would fail at runtime`);

  ok(`${label}: ${path.basename(bin)} is PE, app.asar present, node-pty has ${pe.length} PE .node + helpers [${[...helpers].join(', ')}]`);
  return true;
}

function checkLiveWindows(tree) {
  const label = path.basename(tree);
  const bin = windowsExe(tree);
  if (!bin) return Promise.resolve(false);
  return new Promise((resolve) => {
    // No sandbox dance — that is a Linux-only concern; Windows has a desktop session.
    const p = spawn(bin, ['--smoke'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
    let out = '';
    let timedOut = false;
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { timedOut = true; killTree(p); }, SMOKE_TIMEOUT_MS);
    p.on('exit', (code, signal) => {
      clearTimeout(timer);
      const fatal = /FATAL/.test(out);
      if (fatal) {
        fail(`${label}: the packaged app ABORTED at startup:\n    ${out.split('\n').filter(Boolean).slice(-3).join('\n    ')}`);
      } else if (code !== 0) {
        fail(`${label}: packaged --smoke exited ${code}${signal ? ` (${signal})` : ''}:\n    ${out.split('\n').filter(Boolean).slice(-6).join('\n    ')}`);
      } else {
        if (chatAssetsProven(out, label)) ok(`${label}: packaged --smoke passed — the shipped artifact launches (chat assets: proven)`);
      }
      resolve(!fatal && code === 0);
    });
    p.on('error', (e) => { clearTimeout(timer); fail(`${label}: could not execute — ${e.message}`); resolve(false); });
  });
}

/* Dispatch on the host, and REFUSE to no-op silently on anything else. A verifier that prints
   nothing and exits 0 on an unrecognised platform is indistinguishable from one that checked
   everything and found it clean — the build would then ship on the strength of a gate that
   never ran. */
if (process.platform === 'darwin') {
  const apps = bundles();
  if (!apps.length) {
    console.error('verify-package: ✗ no packaged .app found under dist/ — run the build first');
    process.exit(1);
  }
  for (const app of apps) checkStatic(app);
  for (const app of apps) checkNativeArchs(app);
  for (const app of apps) checkNoTests(path.join(app, 'Contents/Resources/app.asar'), path.basename(path.dirname(app)));
  /* At least one bundle must actually launch here: skipping every one would print a pass for a build
     nobody started (#303). */
  const plan = liveSmokePlan(apps.map((app) => ({ app, archs: bundleArchs(app) })),
    execFileSync('uname', ['-m'], { encoding: 'utf8' }).trim());
  if (plan.error) fail(plan.error);
  for (const app of apps) await checkLive(app);
} else if (process.platform === 'linux') {
  const trees = linuxTrees();
  if (!trees.length) {
    console.error('verify-package: ✗ no linux*-unpacked tree found under dist/ — run the build first');
    process.exit(1);
  }
  for (const t of trees) checkStaticLinux(t);
  for (const t of trees) checkNoTests(path.join(t, 'resources', 'app.asar'), path.basename(t));
  for (const t of trees) await checkLiveLinux(t);
} else if (process.platform === 'win32') {
  const trees = windowsTrees();
  if (!trees.length) {
    console.error('verify-package: ✗ no win*-unpacked tree found under dist/ — run the build first');
    process.exit(1);
  }
  for (const t of trees) checkStaticWindows(t);
  for (const t of trees) checkNoTests(path.join(t, 'resources', 'app.asar'), path.basename(t));
  for (const t of trees) await checkLiveWindows(t);
} else {
  console.error(`verify-package: ✗ no verifier for platform "${process.platform}" — refusing to report a pass it did not measure`);
  process.exit(1);
}
console.log(process.exitCode ? 'verify-package: FAILED — do not ship this build' : 'verify-package: all checks passed');
