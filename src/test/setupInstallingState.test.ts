/**
 * 0.18.1 hand test (Windows): while "Install what I need" runs, the button says so and spins, because a download or a
 * silent installer can print nothing for minutes. The install pane is the authority; the terminal names each download.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');

test('the button reads "Installing…" with a spinner while the install pane is alive, and shows that pane on click', () => {
  const i = app.indexOf("case 'prereqs': {");
  const s = app.slice(i, app.indexOf("case 'login': {", i));
  assert.match(s, /const ip = installPaneId != null \? panes\.get\(installPaneId\) : null;\s*\n\s*const installing = ip && !ip\.exited && onboardingFixPanes\.has\(installPaneId\) \? installPaneId : null;/, 'followed by id, not by its tab name');
  assert.match(s, /const fresh = \[\.\.\.onboardingFixPanes\]\.pop\(\);\s*\n\s*if \(fresh != null && panes\.get\(fresh\)\) \{ installPaneId = fresh; panes\.get\(fresh\)\.manualName = true; \}/, 'the install tab keeps its name when an installer sets a title');
  assert.match(s, /mkBtn\(acts, t\('setup\.phase1Running'\), \(\) => setActive\(installing\)/, 'a second click shows the running install, never starts another');
  assert.match(s, /b\.prepend\(el\('span', 'vspin'\)\)/);
  assert.match(s, /const clock = el\('span', 'vel', elapsedLabel\(Date\.now\(\) - since\)\);[\s\S]*b\.append\(clock\);\s*\n\s*tickInstallClock\(\);/, 'an elapsed clock, alive under reduced motion');
  assert.match(s, /await fixPane\('phase1'[\s\S]{0,900}?if \(onboardingRepaint\) void onboardingRepaint\(\);/, 'the button turns at once, not at the next poll');
  assert.match(app, /if \(onboardingFixPanes\.delete\(m\.id\) && onboardingRepaint\)/, 'and turns back when the pane exits');
  assert.match(fs.readFileSync('renderer/theme.css', 'utf8'), /@keyframes vspin/);
});

test('every language has both strings', () => {
  for (const loc of ['en', 'es', 'fr', 'pt-br', 'el']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${loc}.json`, 'utf8'));
    assert.ok(j['setup.phase1Running'] && j['setup.phase1RunningHint'], loc);
  }
});

test('each download and the two silent installers are named as they start', () => {
  for (const f of ['scripts/setup/install-tool.ps1', 'scripts/setup/phase1-prerequisites.ps1']) {
    const w = fs.readFileSync(f, 'utf8');
    const fn = w.slice(w.indexOf('function Wait-Download {'), w.indexOf('\n}\n', w.indexOf('function Wait-Download {')));
    assert.match(fn, /^function Wait-Download \{\n {2}param\([^\n]*\n {2}Write-Host \("  downloading " \+ \$Name/, f);
  }
  const it = fs.readFileSync('scripts/setup/install-tool.ps1', 'utf8');
  assert.match(it, /unpacking Git for your user[^\n]*\n\s*\$p = Start-Process -FilePath \$f -ArgumentList @\('-y'/);
  assert.match(it, /running the Obsidian installer, silently[^\n]*\n\s*\$p = Start-Process -FilePath \$f -ArgumentList '\/S'/);
});

test('the clock reads minutes and seconds, and its timer stops once no such button is on screen', () => {
  const grab = (re: RegExp) => { const m = re.exec(app); assert.ok(m); return m![0]; };
  const elapsedLabel = new Function(grab(/^const elapsedLabel = .*$/m) + '\nreturn elapsedLabel;')() as (ms: number) => string;
  assert.equal(elapsedLabel(0), '0:00');
  assert.equal(elapsedLabel(134_400), '2:14');
  assert.equal(elapsedLabel(-5), '0:00');
  assert.match(grab(/^function tickInstallClock\(\) \{[\s\S]*?\n\}/m), /if \(!els\.length\) \{ clearInterval\(installClock\); installClock = null; return; \}/);
});

test('Settings → Vault says where the vault is, or will be, and names GLASS_FRAMEWORK_PATH only where it is set', () => {
  for (const loc of ['en', 'es', 'fr', 'pt-br', 'el']) {
    const j = JSON.parse(fs.readFileSync(`src/i18n/locales/${loc}.json`, 'utf8'));
    assert.ok(!/GLASS_FRAMEWORK_PATH|\{source\}|\{resolved\}/.test(j['settings.vaultHint']), `${loc}: no variable and no raw source word in the hint`);
    assert.match(j['settings.vaultHint'], /\{where\}/, loc);
    assert.match(j['settings.vaultNotYet'], /\{dir\}/, loc);
    assert.match(j['settings.vaultFromEnv'], /GLASS_FRAMEWORK_PATH/, loc);
  }
  assert.match(app, /t\('settings\.vaultHint', \{ where \}\) \+ \(fp\.source === 'env' \? ' ' \+ t\('settings\.vaultFromEnv'\) : ''\)/);
  assert.match(fs.readFileSync('src/main/aios.ts', 'utf8'), /shown: tildeHome\(resolved \|\| frameworkTarget\(\)\),/);
});

test('the App opens on Setup whenever no session could start: no framework, no vault, no Claude Code, or signed out', () => {
  assert.match(app, /const r = await window\.glassShell\.readiness\(\);[\s\S]{0,500}?if \(!r\.ready\) \{ openSetupTab\(\); return; \}/);
  assert.ok(!app.includes('if (!r.framework || !r.vault) { openSetupTab(); return; }'));
  assert.match(fs.readFileSync('src/main/aios.ts', 'utf8'), /ready: claude && framework && vault && signedIn/, 'ready is those four facts');
});

test('under reduced motion the still ring is hidden, and the clock carries the signal', () => {
  assert.match(fs.readFileSync('renderer/theme.css', 'utf8'), /@media \(prefers-reduced-motion: reduce\) \{ \.vbtn \.vspin \{ display: none; \} \}/);
});
