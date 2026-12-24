/**
 * The limit follower's own loop (main/limitRotate), run for real over a throwaway transcript: which stopped sessions get the one
 * `continue` once the account has changed. Everything it asks the App (sessions, accounts, the inbox folder) is a stand-in.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const MAIN = path.join(__dirname, '..', 'main');
const LIMIT = { type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 1:30pm (America/New_York)" }] } };
const prompt = { type: 'user', message: { content: 'go on' } };
const toolResult = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'go on' }] } };

test('a session prompted again after its limit is not told to continue; one still stopped is, once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limit-resume-')), inbox = path.join(dir, 'inbox');
  fs.mkdirSync(inbox);
  const ids = ['prompted', 'stopped', 'again'], file = (id: string) => path.join(dir, `${id}.jsonl`);
  const add = (id: string, ...recs: unknown[]) => fs.appendFileSync(file(id), recs.map((r) => JSON.stringify(r) + '\n').join(''));
  for (const id of ids) add(id, prompt);
  let account = 'a@example.com';
  const stub = (name: string, exports: Record<string, unknown>) => {
    const id = require.resolve(path.join(MAIN, name));
    require.cache[id] = { id, filename: id, loaded: true, exports } as unknown as NodeModule;
  };
  stub('aios', {
    listRunningAgents: () => ids.map((id) => ({ sessionId: id, name: id })), inAppSessionIds: () => new Set(ids), claudeConfig: () => ({ account }), claudeConfigDir: () => dir,
    anthropicAccounts: async () => [], rotationRuleNow: () => ({ rows: [], enabled: false, pausedUntil: null }), swapAccount: async () => { throw new Error('rotation is off: nothing may switch'); },
  });
  stub('commandBus', { inboxDir: () => inbox });
  stub('transcriptSince', { transcriptPath: file });
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { tick } = require(path.join(MAIN, 'limitRotate')) as { tick: () => Promise<void> };
    const step = async () => { now += 15_000; await tick(); };
    await step();                                             // where each transcript stood
    for (const id of ids) add(id, LIMIT);
    await step();                                             // all three have stopped
    add('prompted', prompt); add('stopped', toolResult); add('again', prompt, LIMIT);
    await step();                                             // read apart from the limit, as it is in use
    account = 'b@example.com';
    await step(); await step(); await step();
    const sent = fs.readdirSync(inbox).map((f) => JSON.parse(fs.readFileSync(path.join(inbox, f), 'utf8')) as { name: string; prompt: string });
    assert.deepEqual(sent.map((s) => `${s.name}: ${s.prompt}`).sort(), ['again: continue', 'stopped: continue']);
  } finally { Date.now = real; fs.rmSync(dir, { recursive: true, force: true }); }
});
