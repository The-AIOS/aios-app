import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countCommandRuns, countDeliveries, safeNeedle, verifyVerdict } from '../src/sendQueue';
import { landedBeforeRetype } from '../src/sendGuards';
import { midTurnMessage } from '../src/midTurn';

/* What proves that a typed message arrived (aios-app#436, aios-app#414). The records have the shape Claude Code
   2.1.352 writes them in. */
const T0 = Date.parse('2026-12-20T10:00:00Z');
const at = (s: number): string => new Date(T0 + s * 1000).toISOString();
const j = JSON.stringify;
const user = (content: unknown, s = 5, over: object = {}): string => j({ parentUuid: null, isSidechain: false, type: 'user', timestamp: at(s), message: { role: 'user', content }, ...over });
const system = (content: string, s = 5): string => j({ parentUuid: null, type: 'system', subtype: 'local_command', content, timestamp: at(s) });
const midTurn = (prompt: unknown, over: object = {}, line: object = {}): string =>
  j({ parentUuid: null, isSidechain: false, attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' }, timestamp: at(5), humanTurn: true, ...over }, type: 'attachment', timestamp: at(5), ...line });
const command = (name: string, args?: string): string => `<command-name>${name}</command-name>\n            <command-message>${name.slice(1)}</command-message>` + (args === undefined ? '' : `\n            <command-args>${args}</command-args>`);
const landed = (jsonl: string, sent: string): number => countDeliveries(jsonl, sent, safeNeedle(sent), T0);

const MSG = 'From lead (10:00): the build is green, please start the review now';

test('#436: a message taken in the middle of a turn has arrived, and is not typed again', () => {
  const log = midTurn(MSG);
  assert.equal(landed(log, MSG), 1);
  assert.equal(verifyVerdict(0, landed(log, MSG)), 'verified');
  assert.equal(landedBeforeRetype(true, 0, landed(log, MSG)), true, 'nor after a wait on a busy target');
  assert.equal(landed(midTurn([{ type: 'text', text: MSG }]), MSG), 1, 'as text blocks');
  assert.equal(landed(midTurn(MSG, { origin: undefined }), MSG), 1, 'older versions wrote no origin');
  assert.equal(verifyVerdict(0, landed([log, user(MSG, 60)].join('\n'), MSG)), 'duplicate', 'and a second copy still reads as one');
});

test('#436: the same record from anyone else proves nothing (control: the operator\'s own counts)', () => {
  assert.equal(landed(midTurn(MSG), MSG), 1, 'control');
  assert.equal(landed(midTurn(MSG, { commandMode: 'task-notification', origin: { kind: 'task-notification' } }), MSG), 0);
  assert.equal(landed(midTurn(MSG, { commandMode: 'task-notification', origin: undefined }), MSG), 0);
  assert.equal(landed(midTurn(MSG, { origin: { kind: 'peer', from: 'a1' } }), MSG), 0);
  assert.equal(landed(midTurn(MSG, { origin: null }), MSG), 0);
  assert.equal(landed(midTurn(MSG, { isMeta: true }), MSG), 0);
  assert.equal(landed(midTurn(MSG, {}, { isMeta: true }), MSG), 0);
  assert.equal(landed(midTurn(MSG, { type: 'todo_reminder' }), MSG), 0);
  assert.equal(landed(j({ type: 'queue-operation', operation: 'enqueue', content: MSG, timestamp: at(5) }), MSG), 0, 'waiting in the queue is not taken yet');
  assert.equal(landed(midTurn(MSG, {}, { timestamp: at(-5) }), MSG), 0, 'before this send');
  assert.equal(landed(midTurn(MSG, {}, { timestamp: undefined }), MSG), 0, 'no time: not ours');
  assert.equal(landed(j({ type: 'attachment', timestamp: at(5), note: MSG }), MSG), 0, 'an attachment line without its attachment');
});

test('#414: a command with arguments has arrived when a record names it with the same ones', () => {
  const sent = '/model claude-sonnet-5-6';
  assert.equal(landed(user(command('/model', 'claude-sonnet-5-6')), sent), 1, 'a user record');
  assert.equal(landed(system(command('/model', 'claude-sonnet-5-6')), sent), 1, 'a system record');
  assert.equal(landed([user(command('/model', 'claude-sonnet-5-6')), system(command('/model', 'claude-sonnet-5-6'))].join('\n'), sent), 1, 'both kinds for one run are one');
  assert.equal(landed(user(command('/aios:ingest', 'https://example.com/a  b')), '/aios:ingest https://example.com/a b'), 1, 'spacing aside');
  assert.equal(landed(user('<command-message>aios:ingest</command-message>\n<command-name>/aios:ingest</command-name>\n<command-args>notes.md</command-args>'), '/aios:ingest notes.md'), 1, 'a plugin command names itself second');
});

test('#414: another run of the command is not this one (control: the same arguments count)', () => {
  const sent = '/model claude-sonnet-5-6';
  assert.equal(countCommandRuns(user(command('/model', 'claude-sonnet-5-6')), sent, T0), 1, 'control');
  assert.equal(landed(user(command('/model', 'claude-haiku-5-5')), sent), 0, 'other arguments');
  assert.equal(landed(system(command('/model', '')), sent), 0, 'none');
  assert.equal(landed(user(command('/model')), sent), 0, 'no arguments tag');
  assert.equal(landed(user(command('/models', 'claude-sonnet-5-6')), sent), 0, 'another command');
  assert.equal(landed(user(command('/model', 'claude-sonnet-5-6'), -5), sent), 0, 'before this send');
  assert.equal(landed(user(command('/model', 'claude-sonnet-5-6'), 5, { timestamp: undefined }), sent), 0, 'no time: not ours');
  assert.equal(landed(user(command('/model', 'claude-sonnet-5-6'), 5, { isMeta: true }), sent), 0);
  assert.equal(landed(user('it wrote ' + command('/model', 'claude-sonnet-5-6')), sent), 0, 'a message that quotes the tags');
  assert.equal(landed(j({ type: 'assistant', timestamp: at(5), message: { role: 'assistant', content: command('/model', 'claude-sonnet-5-6') } }), sent), 0);
});

test('a command sent without arguments counts as it always has', () => {
  assert.equal(landed(system(command('/remote-control', '')), '/remote-control'), 1);
  assert.equal(landed(system(command('/remote-control', 'a-name')), '/remote-control'), 1);
  assert.equal(landed(user(command('/effort', '')), '/effort'), 1);
  assert.equal(landed('', '/help'), 0, 'a command that writes no record proves nothing');
  assert.equal(countCommandRuns(user(MSG), MSG, T0), 0, 'and a message is not a command');
});

test('one rule says whose message it is, and hands it over as written', () => {
  const blocks = [{ type: 'text', text: MSG }, { type: 'image', source: {} }];
  assert.equal(midTurnMessage(JSON.parse(midTurn(MSG))), MSG);
  assert.deepEqual(midTurnMessage(JSON.parse(midTurn(blocks))), blocks);
  for (const none of [null, undefined, 7, 'text', {}, { type: 'attachment' }, { type: 'attachment', attachment: 'x' }, JSON.parse(user(MSG)), JSON.parse(midTurn(null)), JSON.parse(midTurn(7))]) assert.equal(midTurnMessage(none), null, j(none));
});
