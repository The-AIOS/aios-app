/**
 * #365: the payload files one send wrote, and the ones whose pointer it emitted. On the way out, the send removes every file
 * it wrote and never pointed to (a claim-time file replaced by a batch, or a send batched into another, superseded or
 * dead-lettered). A file whose pointer went out stays for its reader; the aging sweep removes it later.
 */
export interface SendSpills { written: string[]; pointed: Set<string> }
export function unusedSpills(s: SendSpills): string[] { return s.written.filter((f) => !s.pointed.has(f)); }
