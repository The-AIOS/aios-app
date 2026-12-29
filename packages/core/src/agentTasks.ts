/**
 * The daily note's `## Agents can handle` section: which lines are open tasks for an agent, who or what each one names, and
 * the mark a line gets once an agent has it. The App and Glass show the same count and hand out the same lines because both
 * read the section here. Pure: a note's text in, no files.
 */
export interface ParsedSuggestion { task: string; agents: string[]; command?: string; arg?: string; raw: string; }

/** Reduce a task line to its core identity for cross-section done-matching. */
export function taskIdentity(s: string): string {
  return s
    .replace(/^\s*[-*]\s*/, '')
    .replace(/\[[ xX]\]/g, '')
    .replace(/~~/g, '')
    .replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_#>]/g, '')
    .replace(/\b\d{1,2}:\d{2}\b/g, '')
    .replace(/\b\d{1,2}\s?(?:am|pm)\b/gi, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Whether a strike makes this line done: ✅ is on the line, or no live text is left beside the strike. Live text is any
 * letter or digit that remains once the bullet, the checkbox, emojis, time slots, the struck spans and the `_(…)_`
 * annotations (the route is one) are taken away. A strike with live text beside it and no ✅ is an edit or a
 * reschedule (`~~Call Bob Tue~~ → Thu`): that task is still open. The framework's rule, held by its cases file.
 */
function struckDone(line: string): boolean {
  if (!/~~[^~]+~~/.test(line)) return false;
  if (line.includes('\u2705')) return true;
  return !/[\p{L}\p{N}]/u.test(taskIdentity(line.replace(/~~[^~]+~~/g, '').replace(/_\([\s\S]*?\)_/g, '')));
}

/** Identities of every task the note marks done anywhere (`[x]`, or struck as struckDone says). */
export function doneIdentities(md: string): string[] {
  const out: string[] = [];
  for (const line of md.split(/\r?\n/)) {
    if (!(/^\s*[-*]\s*\[[xX]\]/.test(line) || struckDone(line))) continue;
    const id = taskIdentity(line);
    if ([...id].length >= 4) out.push(id);
  }
  return out;
}

const ROUTE_MARK = ' _(\u2192';

/**
 * True when a done line IS this task: the same identity, or one that contains it as whole words.
 * `Draft the deck` is done by `[x] Draft the deck for Ana`; `Review PR` is not done by
 * `[x] Review PRD`.
 */
function doneCovers(done: string, id: string): boolean {
  const word = /[\p{L}\p{N}]/u;
  for (let at = done.indexOf(id); at >= 0; at = done.indexOf(id, at + 1)) {
    const before = [...done.slice(0, at)].pop();
    const after = [...done.slice(at + id.length)][0];
    if (!(before && word.test(before)) && !(after && word.test(after))) return true;
  }
  return false;
}

/**
 * Extract the "Agents can handle" section's open, routed suggestions.
 *
 * The rule is the framework's, and its cases file (`cases/agents-can-handle.cases.json`) is what
 * holds this to it. A line's ROUTE is what follows its first
 * ` _(→`. When it has one, the agent and the command are read from the route and nowhere else:
 * the agent is the wikilink after `agent:`, never a project wikilink in the task text (that
 * dispatched a project note as if it were an agent), and a backticked command in the task text
 * never beats the one after `command:`. A line with no route is read whole, and it too needs
 * `agent:` before a wikilink: the short `→ [[name]]` form some older notes used no longer binds.
 */
export function parseAgentSection(md: string): ParsedSuggestion[] {
  const lines = md.split(/\r?\n/);
  const done = doneIdentities(md);
  const out: ParsedSuggestion[] = [];
  let inSection = false;
  for (const line of lines) {
    if (/^##\s+.*Agents can handle/i.test(line)) { inSection = true; continue; }
    if (inSection && /^##\s/.test(line)) break;
    if (!inSection) continue;
    // A routed task is ALWAYS a list item — this excludes the section's prose
    // (the count header + the `go with agents`/`/ghost` footer) that would
    // otherwise be mis-read as a task purely for mentioning a backticked
    // `/command` in passing (the over-count bug behind the bubble).
    if (!/^\s*[-*]\s/.test(line)) continue;
    if (/^\s*[-*]\s*\[[xX]\]/.test(line)) continue;             // done: checkbox form
    if (struckDone(line)) continue;                             // done: struck with ✅, or struck whole (a strike beside live text is an edit)
    if (line.includes('\u{1F680}')) continue;                  // 🚀 already spawned (in flight)
    const cut = line.indexOf(ROUTE_MARK);
    const route = cut >= 0 ? line.slice(cut + ROUTE_MARK.length) : line;
    const at = /\bagent:/i.exec(route);
    const agents = at
      ? [...route.slice(at.index + at[0].length).matchAll(/\[\[([^\]|]+?)(?:\|[^\]]+)?\]\]/g)].map((m) => m[1].trim())
      : [];
    // backticked `/aios:ingest`, optionally with its argument inside the backticks
    const cmd = route.match(/`(\/[a-z][\w:-]*)(?:[ \t]+([^`]*?))?[ \t]*`/i);
    if (!agents.length && !cmd) continue;                      // not a routed task
    // The task is the text before the route. A label that OPENS with a bold span is that span
    // (older notes: `**Task** — detail`); bold further in is part of the text.
    const label = (cut >= 0 ? line.slice(0, cut) : line).replace(/^\s*[-*]\s*(?:\u{1F916}\s*)*/u, '').trim();
    const bold = label.match(/^\*\*(.+?)\*\*/);
    const task = bold ? bold[1].trim() : label;
    // Done elsewhere? Canonical task checked/struck in another section → skip.
    const sId = taskIdentity(task);
    if ([...sId].length >= 6 && done.some((d) => doneCovers(d, sId))) continue;
    const sug: ParsedSuggestion = { task, agents, raw: line.trim() };
    if (!agents.length && cmd) {
      sug.command = cmd[1];
      const inside = (cmd[2] ?? '').trim();
      const mdLink = line.match(/\]\((https?:\/\/[^)]+)\)/);
      const arg = inside || (mdLink ? mdLink[1] : line.match(/https?:\/\/\S+/)?.[0]?.replace(/[)*_.,]+$/, ''));
      if (arg) sug.arg = arg;
    }
    out.push(sug);
  }
  return out;
}

/**
 * Stamp 🚀 on a suggestion's line: an agent has it now. `raw` is the line as the parser returned
 * it. Only a line the parser still lists is stamped, and only inside the section, so the same
 * text in another section is never touched and a line cannot be stamped twice. Returns the new
 * note, or null when there is nothing to stamp.
 */
export function stampAgentLine(md: string, raw: string): string | null {
  if (!raw || !parseAgentSection(md).some((s) => s.raw === raw)) return null;
  const parts = md.split(/(\r?\n)/);                            // lines at even indexes, their endings between
  let inSection = false;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    if (/^##\s+.*Agents can handle/i.test(line)) { inSection = true; continue; }
    if (inSection && /^##\s/.test(line)) break;
    if (!inSection || line.trim() !== raw) continue;
    parts[i] = line.replace(/\s*$/, '') + ' \u{1F680}';
    return parts.join('');
  }
  return null;
}
