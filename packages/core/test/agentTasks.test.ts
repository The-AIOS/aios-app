/**
 * The daily note's `## Agents can handle` section, run against the framework's shared cases: `/today` writes the section, and the
 * App and Glass read it here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAgentSection, stampAgentLine as stamp } from '../src/agentTasks';

interface Expected { task: string; agents: string[]; command?: string; arg?: string }
interface Case { case: string; note: string[]; expect: { count: number; suggestions: Expected[] } }

const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'cases', 'agents-can-handle.cases.json'), 'utf8')) as { cases: Case[] };

test('the cases file is there and whole', () => { assert.ok(fx.cases.length >= 30); });

for (const c of fx.cases) {
  test(`agents can handle: ${c.case}`, () => {
    const got = parseAgentSection(c.note.join('\n')).map((s) => {
      const o: Expected = { task: s.task, agents: s.agents };
      if (s.command !== undefined) o.command = s.command;
      if (s.arg !== undefined) o.arg = s.arg;
      return o;
    });
    assert.deepEqual(got, c.expect.suggestions);
    assert.equal(got.length, c.expect.count);
  });
}

// ── dispatching a suggestion stamps its line ────────────────────────────────
// 🚀 goes on each line handed to an agent, so the count drops and the line cannot be handed out twice.

const ROCKET = '\u{1F680}';

const NOTE = [
  '## Today I ship',
  '- [ ] Draft the deck',
  '- 🤖 Draft the deck _(→ agent: [[deck-builder]])_',
  '',
  '## Agents can handle',
  '- 🤖 Draft the deck _(→ agent: [[deck-builder]])_',
  '- 🤖 Ingest the keynote _(→ command: `/aios:ingest`)_',
  '',
  '## Radar',
].join('\n');

test('stampAgentLine: stamps the line inside the section and nothing else', () => {
  const line = '- 🤖 Draft the deck _(→ agent: [[deck-builder]])_';
  const out = stamp(NOTE, line);
  assert.ok(out, 'a line in the section is stamped');
  const lines = out!.split('\n');
  assert.equal(lines[5], line + ' ' + ROCKET, 'the section line carries the stamp');
  assert.equal(lines[2], line, 'the same text outside the section is left alone');
  assert.equal(out!.split(ROCKET).length - 1, 1, 'exactly one stamp');
  assert.deepEqual(parseAgentSection(out!).map((s) => s.task), ['Ingest the keynote']);
});

test('stampAgentLine: a line already stamped, or not in the section, changes nothing', () => {
  const line = '- 🤖 Draft the deck _(→ agent: [[deck-builder]])_';
  const once = stamp(NOTE, line)!;
  assert.equal(stamp(once, line), null, 'the line is gone from the open set: no second stamp');
  assert.equal(stamp(NOTE, '- 🤖 Not there _(→ agent: [[x]])_'), null);
  assert.equal(stamp(NOTE, '- [ ] Draft the deck'), null, 'a task outside the section is never stamped');
});

test('stampAgentLine: keeps the note\'s line endings', () => {
  const crlf = NOTE.replace(/\n/g, '\r\n');
  const out = stamp(crlf, '- 🤖 Ingest the keynote _(→ command: `/aios:ingest`)_')!;
  assert.ok(out.includes('`/aios:ingest`)_ ' + ROCKET + '\r\n'));
  assert.equal(out.replace(' ' + ROCKET, ''), crlf, 'nothing else moved');
});
