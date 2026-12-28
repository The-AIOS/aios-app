/**
 * A message Claude Code took in the MIDDLE of a turn.
 *
 * It never becomes a user record. The transcript holds it as an `attachment` of type `queued_command`, and that is all the
 * evidence there is that it arrived. The same record type carries what nobody typed (a background task's notification,
 * another agent's message), so ONE rule says which of them is a person's message, and both readers use it: the bus, to
 * count a delivery, and the chat view, to draw the bubble. Written twice, the two would come to disagree about what the
 * session was told.
 *
 * Only `commandMode: "prompt"` counts, from the person at the prompt (`origin.kind: "human"`, which is also what a typed
 * bus message is; older versions wrote no origin, seen in 2.1.144), and never a meta one.
 *
 * Returns the message as Claude Code wrote it, a string or a list of content blocks, or null for any other record.
 */
export function midTurnMessage(rec: unknown): string | readonly unknown[] | null {
  if (!rec || typeof rec !== 'object') return null;
  const r = rec as { type?: unknown; isMeta?: unknown; attachment?: unknown };
  if (r.type !== 'attachment' || r.isMeta === true || !r.attachment || typeof r.attachment !== 'object') return null;
  const a = r.attachment as { type?: unknown; commandMode?: unknown; isMeta?: unknown; origin?: { kind?: unknown } | null; prompt?: unknown };
  if (a.type !== 'queued_command' || a.commandMode !== 'prompt' || a.isMeta === true) return null;
  if (a.origin !== undefined && a.origin?.kind !== 'human') return null;
  return typeof a.prompt === 'string' || Array.isArray(a.prompt) ? a.prompt : null;
}
