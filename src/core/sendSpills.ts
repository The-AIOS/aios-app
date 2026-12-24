/**
 * #365: the payload files one send wrote, and the ones whose pointer it emitted. On the way out, the send removes every file
 * it wrote and never pointed to (a claim-time file replaced by a batch, or a send batched into another, superseded or
 * dead-lettered). A file whose pointer went out stays for its reader; the aging sweep removes it later.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export interface SendSpills { written: string[]; pointed: Set<string> }
export function unusedSpills(s: SendSpills): string[] { return s.written.filter((f) => !s.pointed.has(f)); }

/**
 * Write a payload file under a name no other write can share (review of #365). The name is the recipient, the time and a
 * random suffix, and the file is created with 'wx', so a name already taken is never overwritten: it fails with EEXIST and
 * the next candidate is tried. Before this, two spills to one recipient in the same millisecond shared a path, so the second
 * overwrote the first, and one send's cleanup could remove the other's live file. Returns the path, or '' after `tries`.
 */
export function writeUniquePayload(dir: string, name: string, prompt: string, now: () => number = Date.now, rand: () => string = () => crypto.randomBytes(4).toString('hex'), tries = 5): string {
  const safe = String(name || 'session').replace(/[^a-z0-9-]/gi, '-').slice(0, 40);
  for (let i = 0; i < tries; i++) {
    const file = path.join(dir, `${safe}-${now()}-${rand()}.md`);
    try {
      fs.writeFileSync(file, prompt, { mode: 0o600, flag: 'wx' });   // arbitrary prompt text: owner-only; never over another file
      return file;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') return '';
    }
  }
  return '';
}

/**
 * #361: where a fulfiller writes its bus payloads: `bus-payloads` beside the inbox it serves. For the installed App that is
 * `~/.aios/bus-payloads`, beside `~/.aios/spawn-inbox`, as always. A dev run serves its own inbox under its own user data,
 * so its payloads land beside that one and never among the operator's real ones. NOT inside the inbox: that folder is
 * watched for `*.json` requests.
 */
export function payloadDirFor(inbox: string): string {
  return path.join(path.dirname(inbox), 'bus-payloads');
}
