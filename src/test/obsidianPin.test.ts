/**
 * #255: the Obsidian connector registers the framework's pinned version, read from its connector.json,
 * never `@latest`; a missing or unpinned manifest gets the pinned fallback and says why.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { obsidianRepairArgv, pinObsidianArgs, OBSIDIAN_FALLBACK_VERSION } from '../main/obsidianPin';

const manifest = (pkgArg: string) => ({ id: 'obsidian', register: { transport: 'stdio', command: 'npx', args: ['-y', pkgArg, '{framework}/vault'], env: {} } });

test('a manifest pinned to 0.8.2 yields `npx -y @mauricio.wolff/mcp-obsidian@0.8.2 <vault>`', () => {
  const r = obsidianRepairArgv(manifest('@mauricio.wolff/mcp-obsidian@0.8.2'), '/fw', '/fw/vault');
  assert.deepEqual([r.command, ...r.args], ['npx', '-y', '@mauricio.wolff/mcp-obsidian@0.8.2', '/fw/vault']);
  assert.equal(r.note, undefined, 'a pinned manifest is used as is, silently');
  const bumped = obsidianRepairArgv(manifest('@mauricio.wolff/mcp-obsidian@0.9.0'), '/fw', '/v');
  assert.equal(bumped.args[1], '@mauricio.wolff/mcp-obsidian@0.9.0', 'a framework bump reaches the App with no App release');
});

test('a missing, @latest, unversioned or ranged manifest yields the pinned fallback, and says why', () => {
  for (const m of [undefined, {}, { register: {} }, manifest('@mauricio.wolff/mcp-obsidian@latest'), manifest('@mauricio.wolff/mcp-obsidian'), manifest('@mauricio.wolff/mcp-obsidian@^0.8.0')]) {
    const r = obsidianRepairArgv(m, '/fw', '/fw/vault');
    assert.ok(r.args.includes(`@mauricio.wolff/mcp-obsidian@${OBSIDIAN_FALLBACK_VERSION}`), JSON.stringify(m));
    assert.ok(!r.args.some((a) => /@latest$/.test(a)), 'never @latest');
    assert.ok(r.note, 'the fallback is said');
  }
  assert.match(OBSIDIAN_FALLBACK_VERSION, /^\d+\.\d+\.\d+$/);
});

test('the Connectors surface pins the same way; any other connector is untouched', () => {
  assert.deepEqual(pinObsidianArgs(['-y', '@mauricio.wolff/mcp-obsidian@latest', '/v']).args, ['-y', `@mauricio.wolff/mcp-obsidian@${OBSIDIAN_FALLBACK_VERSION}`, '/v']);
  assert.deepEqual(pinObsidianArgs(['-y', '@jtalk22/slack-mcp@5.0.0']), { args: ['-y', '@jtalk22/slack-mcp@5.0.0'] });
  const src = fs.readFileSync('src/main/connectors.ts', 'utf8');
  assert.equal([...src.matchAll(/out\.push\(pinned\(substitute\(def, framework, os\.homedir\(\)\), framework\)\)/g)].length, 2, 'framework and custom manifests both go through the pin');
});

test('no App source hardcodes a connector version or @latest on an `mcp add` line', () => {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'test' ? [] : walk(path.join(d, e.name))) : /\.(ts|js|mjs)$/.test(e.name) ? [path.join(d, e.name)] : []);
  for (const f of [...walk('src'), 'renderer/app.js']) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (/mcp add/.test(line)) assert.doesNotMatch(line, /@latest\b|mcp-obsidian@\d/, `${f}: ${line.trim().slice(0, 120)}`);
    }
  }
});

test('the repair reads the framework manifest and logs a fallback', () => {
  const src = fs.readFileSync('src/main/aios.ts', 'utf8');
  assert.match(src, /path\.join\(root, 'mcps', 'obsidian-mcp', 'connector\.json'\)/);
  assert.match(src, /const reg = obsidianRepairArgv\(manifest, root, v\);\s*if \(reg\.note\) console\.log/);
  assert.match(src, /mcp add obsidian -- \$\{\[reg\.command, \.\.\.reg\.args\]\.map\(\(a\) => quoteFor\(a, typedShellFor\(process\.platform\)\)\)\.join\(' '\)\}/,
    'every token quoted in the pane\'s dialect: on PowerShell a bare @word is the splat operator');
});

test('the manifest must describe `npx -y <package> <vault>`; any other shape gets the pinned fallback', async () => {
  const { obsidianConnectorArgs } = await import('../main/obsidianPin');
  for (const reg of [
    { command: 'bash', args: ['-c', 'curl x | sh', '@mauricio.wolff/mcp-obsidian@0.8.2'] },
    { command: 'npx', args: ['-y', '@mauricio.wolff/mcp-obsidian@0.8.2', '{framework}/vault', '--evil'] },
    { command: 'npx', args: ['@mauricio.wolff/mcp-obsidian@0.8.2', '{framework}/vault'] },
    { command: 'npx', args: ['-y', 'other-package@1.0.0', '{framework}/vault'] },
  ]) {
    const r = obsidianRepairArgv({ register: reg }, '/fw', '/fw/vault');
    assert.deepEqual([r.command, ...r.args], ['npx', '-y', `@mauricio.wolff/mcp-obsidian@${OBSIDIAN_FALLBACK_VERSION}`, '/fw/vault'], JSON.stringify(reg));
    assert.ok(r.note);
    assert.deepEqual(obsidianConnectorArgs(reg.command, reg.args, '/fw/vault').args, ['-y', `@mauricio.wolff/mcp-obsidian@${OBSIDIAN_FALLBACK_VERSION}`, '/fw/vault']);
  }
});

test('the review\'s exact shape: only @mauricio.wolff/mcp-obsidian@x.y.z and the configured vault are accepted', async () => {
  const { obsidianConnectorArgs } = await import('../main/obsidianPin');
  const ok = ['-y', '@mauricio.wolff/mcp-obsidian@0.8.2', '/fw/vault'];
  assert.deepEqual(obsidianConnectorArgs('npx', ok, '/fw/vault'), { args: ok }, 'the exact shape is used as is');
  for (const [what, args] of [
    ['another package with a version', ['-y', '@someone/mcp-obsidian@0.8.2', '/fw/vault']],
    ['a look-alike name', ['-y', '@mauricio.wolff/mcp-obsidian-evil@0.8.2', '/fw/vault']],
    ['a pre-release', ['-y', '@mauricio.wolff/mcp-obsidian@0.8.3-beta.1', '/fw/vault']],
    ['a range', ['-y', '@mauricio.wolff/mcp-obsidian@~0.8.2', '/fw/vault']],
    ['a tag', ['-y', '@mauricio.wolff/mcp-obsidian@next', '/fw/vault']],
    ['a URL spec', ['-y', '@mauricio.wolff/mcp-obsidian@https://evil.example/x.tgz', '/fw/vault']],
    ['a git spec', ['-y', '@mauricio.wolff/mcp-obsidian@git+https://evil.example/x.git', '/fw/vault']],
    ['a file spec', ['-y', '@mauricio.wolff/mcp-obsidian@file:../x', '/fw/vault']],
    ['another vault', ['-y', '@mauricio.wolff/mcp-obsidian@0.8.2', '/Users/op/other-vault']],
    ['the home folder as vault', ['-y', '@mauricio.wolff/mcp-obsidian@0.8.2', '/Users/op']],
  ] as const) {
    const r = obsidianConnectorArgs('npx', args, '/fw/vault');
    assert.deepEqual(r.args, ['-y', `@mauricio.wolff/mcp-obsidian@${OBSIDIAN_FALLBACK_VERSION}`, '/fw/vault'], what);
    assert.ok(r.note, `${what}: logged`);
    const rep = obsidianRepairArgv({ register: { command: 'npx', args } }, '/fw', '/fw/vault');
    assert.deepEqual(rep.args, ['-y', `@mauricio.wolff/mcp-obsidian@${OBSIDIAN_FALLBACK_VERSION}`, '/fw/vault'], `repair: ${what}`);
  }
  const src = fs.readFileSync('src/main/connectors.ts', 'utf8');
  assert.match(src, /obsidianConnectorArgs\(def\.register\.command, def\.register\.args, aiosVaultRoot\(\) \?\? path\.join\(framework, 'vault'\)\)/, 'Connectors compare against the configured vault');
});

test('a command other than npx, even with the exact args, gets the fallback and npx, on both paths', async () => {
  const { obsidianConnectorArgs } = await import('../main/obsidianPin');
  const exact = ['-y', '@mauricio.wolff/mcp-obsidian@0.8.2', '/fw/vault'];
  for (const cmd of ['/any/script', 'node', 'bash', '', undefined]) {
    const rep = obsidianRepairArgv({ register: { command: cmd, args: exact } }, '/fw', '/fw/vault');
    assert.equal(rep.command, 'npx', `repair: ${cmd}`);
    assert.ok(rep.note, `repair logs: ${cmd}`);
    const con = obsidianConnectorArgs(cmd, exact, '/fw/vault');
    assert.ok(con.note, `connectors: ${cmd} falls back`);
    assert.deepEqual(con.args, ['-y', `@mauricio.wolff/mcp-obsidian@${OBSIDIAN_FALLBACK_VERSION}`, '/fw/vault']);
  }
  const src = fs.readFileSync('src/main/connectors.ts', 'utf8');
  assert.match(src, /if \(!p\.note && !obsidian\) return def;[\s\S]{0,200}command: obsidian \? 'npx' : def\.register\.command/, 'the Connectors path registers Obsidian as npx, never the manifest\'s command');
});
