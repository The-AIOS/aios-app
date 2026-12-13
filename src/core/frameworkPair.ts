/**
 * THE APP AND THE FRAMEWORK, PAIRED (#259; the framework's half is The-AIOS/aios#438).
 *
 * Each App release ships against one framework release: the hooks it wires, the inbox contract it
 * stamps, the `resolve-tier` flags it passes. Two facts tie them, one in each repo:
 *
 *   - the App declares the framework it pairs with, in package.json `aios.requires.framework`
 *     (a release tag, `v0.8.22`), shipped inside the release;
 *   - each framework CHANGELOG entry may carry one `pairs:` line naming the App and Glass versions
 *     it pairs with: `` `pairs: aios-app ≥ 0.18.1 · aios-glass ≥ 0.5.19` ``.
 *
 * THE GRAMMAR IS SHARED, NOT COPIED. The framework's reader (hooks/pipeline/changelog-pairs.py) and
 * this one test against ONE fixture, the framework's tests/fixtures/changelog-pairs.cases.json, kept
 * here byte for byte and hash-pinned, so a change on one side alone fails a test. It is strict on
 * purpose: a line that does not match EXACTLY is read as absent and logged, never as a guessed
 * pairing.
 *
 * Pure: no fs, no electron. main/frameworkPair.ts reads the files and acts.
 */

/** The surfaces this reader knows. Any other surface on a line is valid syntax and ignored. */
export const PAIR_SURFACES = ['aios-app', 'aios-glass'] as const;
export type PairSurface = typeof PAIR_SURFACES[number];
export type Pairs = Partial<Record<PairSurface, string>>;

const LINE = /^`pairs: (.+)`$/;
const ITEM = /^([a-z0-9]+(?:-[a-z0-9]+)*) ≥ (\d+\.\d+\.\d+)$/;
const HEADING = /^## (?:\[?Unreleased\]?|(\d{4}-\d{2}-\d{2})\b.*)$/i;

/** One line: every surface it names (known or not), or why it is not a valid `pairs:` line. */
export function parsePairsLine(text: string): { pairs: Record<string, string> } | { why: string } {
  const m = LINE.exec(String(text).replace(/\r?\n$/, ''));
  if (!m) return { why: 'not a `pairs: …` line in backticks' };
  const body = m[1];
  if (body.includes('>=')) return { why: "uses '>=' where the grammar says '≥'" };
  const out: Record<string, string> = {};
  for (const it of body.split(' · ')) {
    const im = ITEM.exec(it);
    if (!im) return { why: `item ${JSON.stringify(it)} is not '<surface> ≥ <x.y.z>' with single spaces and a release version` };
    if (Object.prototype.hasOwnProperty.call(out, im[1])) return { why: `surface ${im[1]} is named twice` };
    out[im[1]] = im[2];
  }
  return { pairs: out };
}

/** The CHANGELOG's entries, newest first as the file lists them; `date` is null for [Unreleased]. */
function entries(text: string): Array<{ date: string | null; lines: string[] }> {
  const out: Array<{ date: string | null; lines: string[] }> = [];
  let cur: { date: string | null; lines: string[] } | null = null;
  for (const line of String(text).split(/\r?\n/)) {
    const h = HEADING.exec(line);
    if (h) { cur = { date: h[1] ?? null, lines: [] }; out.push(cur); }
    else if (line.startsWith('## ')) cur = null;
    else if (cur) cur.lines.push(line);
  }
  return out;
}

function entryPairs(lines: string[], log: (m: string) => void): Pairs | null {
  const found = lines.filter((l) => l.startsWith('`pairs:'));
  if (!found.length) return null;
  if (found.length > 1) { log('two `pairs:` lines in one entry: read as absent'); return null; }
  const p = parsePairsLine(found[0]);
  if ('why' in p) { log(`invalid \`pairs:\` line, read as absent: ${p.why}`); return null; }
  const out: Pairs = {};
  for (const s of PAIR_SURFACES) if (p.pairs[s]) out[s] = p.pairs[s];
  return out;
}

/**
 * The requirement at one framework entry (null: the newest): the nearest valid `pairs:` line in
 * that entry or an older one. [Unreleased] is ignored; an invalid line is absent, so the older
 * valid one applies. {} when nothing pairs.
 */
export function resolvePairs(text: string, entry: string | null = null, log: (m: string) => void = () => {}): Pairs {
  let started = entry === null;
  for (const e of entries(text)) {
    if (e.date === null) continue;
    if (!started) { if (e.date !== entry) continue; started = true; }
    const p = entryPairs(e.lines, log);
    if (p) return p;
  }
  return {};
}

/**
 * Is a surface's running version older than a requirement? Ordered as semver orders it: a
 * pre-release (0.18.2-beta.1) sorts BELOW its release (0.18.2), so a beta never reads as satisfying
 * the release it precedes. null when either side is not a version (cannot tell is not "behind").
 */
export function versionBelow(have: string, want: string): boolean | null {
  const t = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(String(v ?? '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? 0 : 1] : null;
  };
  const a = t(have), b = t(want);
  if (!a || !b) return null;
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

/**
 * Is the vault's framework older than the release this App pairs with? Framework versions are
 * dotted numbers of any length (a point release is `0.8.20.1`); a leading `v` (the tag) is allowed
 * on either side. null when either is not such a version.
 */
export function frameworkBelow(installed: string, required: string): boolean | null {
  const t = (v: string) => {
    const s = String(v ?? '').trim().replace(/^v/, '');
    return /^\d+(?:\.\d+)+$/.test(s) ? s.split('.').map(Number) : null;
  };
  const a = t(installed), b = t(required);
  if (!a || !b) return null;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

export interface PairInput {
  /** The framework release this App declares (package.json aios.requires.framework). */
  requiredFramework: string;
  /** The vault's framework version (plugins/aios/.claude-plugin/plugin.json), or null if unreadable. */
  installedFramework: string | null;
  /** The framework check's answer: only 'available' means /aios:update has something to bring. */
  state: string;
  /** USER.md "Automatic updates". */
  autoUpdates: boolean;
  /** This App version already ran the update for its pair once (persisted per machine). */
  alreadyRan: boolean;
  /** The required framework release's tag is on the framework's remote (the update check's own ls-remote). Until it is,
   *  an update would bring something older than the pair, and spend the one automatic run on it. */
  requiredReleased: boolean;
}

/**
 * What the App does about its pair:
 *   - 'run': type `/aios:update` in the named update session, the pill's own path, ONCE per App
 *     version. Only with Automatic updates on, a framework older than the pair, and an update the
 *     check says is there to bring.
 *   - 'offer': the same, but the operator clicks (Automatic updates off, or it already ran once).
 *   - 'none': already on the pair, cannot tell, or nothing to bring yet (the framework release is not
 *     out, or the vault is on a testing branch, which an update would pull back to main).
 *
 * Neither path ever answers a question the update asks (The-AIOS/aios#347's hold): the App types the
 * command and stops. That is the caller's contract and its test.
 */
export function pairDecision(i: PairInput): 'run' | 'offer' | 'none' {
  if (i.state !== 'available') return 'none';
  if (i.requiredReleased !== true) return 'none';   // the framework release is not out yet: nothing for the pair to bring
  if (!i.installedFramework) return 'none';
  if (frameworkBelow(i.installedFramework, i.requiredFramework) !== true) return 'none';
  return i.autoUpdates && !i.alreadyRan ? 'run' : 'offer';
}

/**
 * The one command both paths type, the pill's click and the self-update's run: a NAMED session
 * (so it registers, can be resumed and found in Running) whose first prompt is `/aios:update`.
 * Nothing pre-answers it: no `-p`, no permission bypass, no input piped in. The update's own
 * questions, the hold first among them, wait in the pane for the operator.
 */
/**
 * The once-per-version run, marked only when its session OPENED (#313). Marking before the pane existed spent the run on
 * a pane the App then refused (the setup gate on a template vault, a name held outside the App): nothing opened, and the
 * version never ran again. `claim` says whether to ask for the session now: not when it already ran, and not twice in one
 * launch (a second window, the next poll, a focus), while the first ask is unanswered or after it was refused, since the
 * gate would refuse again until the vault changes. `opened` records the answer: an opened session marks the run; a
 * refused one leaves it for the next launch.
 */
export function pairRunLedger(ranFor: (appVersion: string) => boolean, markRan: (appVersion: string) => void) {
  const asked = new Set<string>();
  return {
    claim(appVersion: string): boolean {
      if (!appVersion || ranFor(appVersion) || asked.has(appVersion)) return false;
      asked.add(appVersion);
      return true;
    },
    opened(appVersion: string, ok: boolean): void {
      if (ok && asked.has(appVersion)) markRan(appVersion);
    },
  };
}

export function updateFrameworkCommand(claudeCmd: string): string {
  return `${claudeCmd} --name update '/aios:update'`;
}

/** The tag names in `git ls-remote` output (`<sha>\trefs/tags/<name>`, a peeled `^{}` folded into its tag). */
export function remoteTags(lsRemote: string): Set<string> {
  const out = new Set<string>();
  for (const line of String(lsRemote ?? '').split('\n')) {
    const m = /^[0-9a-f]{7,40}\s+refs\/tags\/(\S+?)(\^\{\})?$/.exec(line.trim());
    if (m) out.add(m[1]);
  }
  return out;
}
