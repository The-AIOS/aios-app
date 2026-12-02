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
  assert.match(s, /const installing = \[\.\.\.onboardingFixPanes\]\.find\(\(id\) => \{ const p = panes\.get\(id\); return p && !p\.exited && p\.name === PANE_NAME\.phase1; \}\);/);
  assert.match(s, /mkBtn\(acts, t\('setup\.phase1Running'\), \(\) => setActive\(installing\)/, 'a second click shows the running install, never starts another');
  assert.match(s, /b\.prepend\(el\('span', 'vspin'\)\)/);
  assert.match(s, /await fixPane\('phase1'[^\n]*\n\s*if \(onboardingRepaint\) void onboardingRepaint\(\);/, 'the button turns at once, not at the next poll');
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
