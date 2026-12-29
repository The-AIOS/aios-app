/**
 * The name a session was given, for the command that opens it again (#462).
 *
 * Without `--name`, a session that is opened again gets a title Claude makes up in the Claude app. A tab's label can't stand in:
 * it may be the operator's own label for the tab, or a placeholder. Claude Code writes an `agent-name` record in the transcript
 * each time a session gets a name, and the last one counts; a session nobody named has none, and starts without a name.
 *
 * Read from the end, because the last record sits close to it. When none is found within MAX_BACK the answer is '', never an
 * older name from the start of the file: with `--name`, that would rename the session.
 */
import * as fs from 'fs';
import { launchName } from '../core/sessionEnv';

const CHUNK = 256 * 1024;
const MAX_BACK = 64 * 1024 * 1024;
const LONGEST_RECORD = 4096;   // a name record is about 150 bytes; a longer line is something else

const nameIn = (line: string): string | undefined => {
  if (!line.includes('"agent-name"')) return undefined;
  try { const r = JSON.parse(line) as { type?: unknown; agentName?: unknown }; return r && r.type === 'agent-name' && typeof r.agentName === 'string' ? r.agentName : undefined; } catch { return undefined; }
};

/** The session's own name, or '' when it has none that a launch can carry (`launchName` has the rule). */
export async function ownName(file: string, chunk = CHUNK, maxBack = MAX_BACK): Promise<string> {
  const h = await fs.promises.open(file, 'r').catch(() => undefined);
  if (!h) return '';
  try {
    const { size } = await h.stat();
    let tail: Buffer = Buffer.alloc(0);   // the end of a line that starts in the part read next
    for (let end = size; end > 0 && size - end < maxBack;) {
      const from = Math.max(0, end - chunk), b = Buffer.alloc(end - from);
      const { bytesRead } = await h.read(b, 0, b.length, from);
      if (bytesRead !== b.length) return '';
      const all = Buffer.concat([b, tail]), first = from === 0 ? 0 : all.indexOf(10) + 1 || all.length;   // where the first whole line starts
      const lines = all.subarray(first).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) { const n = nameIn(lines[i]); if (n !== undefined) return launchName('claude', n); }
      tail = first > LONGEST_RECORD ? Buffer.alloc(0) : all.subarray(0, first);
      end = from;
    }
    return '';
  } catch { return ''; } finally { await h.close().catch(() => undefined); }
}
