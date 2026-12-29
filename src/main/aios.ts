import { expandHome, isFrameworkRemote, originUrl } from '../core/homePath';
import { freshness, parseLsRemote } from '@the-aios/surface-core/freshness';
import { remoteTags } from '../core/frameworkPair';
import { quoteFor, typedShellFor } from '../core/spawnShell';
import { obsidianRepairArgv } from './obsidianPin';
import { nudgeShort } from '@the-aios/surface-core/nudgeCommand';
import { asksToPlan } from '../core/dayPlanned';
import { hookCandidates, findHook } from '../core/hookPaths';
import { lidModeOf, type LidMode } from '../core/lidAwake';
import { inScope, busNamesFrom, type SessionScope } from '../core/sessionScope';
import { identityNamesIn } from '@the-aios/surface-core/sessionName';
import { identityRowsIn, choosePrimaryIdentity, type IdentityRow } from '@the-aios/surface-core/primaryIdentity';
import { routineRows, type RoutineRow } from '@the-aios/surface-core/routineHealth';
import { runDir, writePrivateFile } from './privateRun';
import { SETUP_EXECUTION_POLICY, SIGNED_SETUP_SCRIPTS, authenticodeSnippet, parseAuthenticode, setupSignatureVerdict, setupPolicyBlocks, type SetupSignatureVerdict } from '../core/setupSignature';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as os from 'os';
import {
  CLAUDE_KEYS, BUILTIN_OUTPUT_STYLES, readStore, writeStore, readValue, coerce, setAt, isSet, seedableKeys,
} from '../core/claudeConfig';
import type { CaffeinateMode } from '../core/caffeinate';
import * as path from 'path';
import { execFile, execFileSync } from 'child_process';
import { resolveBash, resolveBashAsync } from './resolveBash';
import { windowsPowerShell, windowsWhere } from '../core/windowsTools';
import { modelLabel as coreModelLabel, mergeLadder, ladderAfterRefresh } from '../core/modelLadder';
import { bashLookup } from '@the-aios/surface-core/bashResolve';
import { parseAvailability, rowsFromUserMd, canSwitchTo, rowLabel, nextDestination, type AccountRow } from '@the-aios/surface-core/accounts';
import { readSwapRule, swapOffer, readRotationSetting, readRotationAnswer, rotationSetArgs, rotationShown, type RotationShown, type SwapRule, type SwapOffer, type RotationSetting, type RotationChange } from './swapOffer';
import { parseFrontmatter } from '@the-aios/surface-core/frontmatter';
import { ttlMemo } from '@the-aios/surface-core/memo';
import { backgroundScan } from '../core/backgroundScan';
import { isRunnable, unverifiable, parsePlan, triage, diagnosticsReport, type ToolPlan, type Triage } from '../core/setupDiagnose';
import { deriveOnboarding, type OnboardingDerived } from '../core/onboarding';
import { FINISH_SETUP_IDS, needsFinishSetup, runFinishSetup, pluginRepairArgv, missingHooks, oneLine, type FinishSetupOutcome } from '../core/finishSetup';
import { pickGit } from '../core/gitResolve';
import { recordedStart, sameProcessStart } from '@the-aios/surface-core/procStart';
import { processStartMs, cachedStartMs } from './procStartProbe';
import { exportOpenMode, type ExportOpenMode } from './exportOpen';
import { normalizeNotifyLevel, sessionKey, type NotifyLevel } from '@the-aios/surface-core/attention';
import { isWritten, isPersonalized, missingEvidence, hasPlaceholders, type PersonalizationEvidence } from '../core/personalized';
import personaPersonal from './personas/personal-family.json';
import personaFounder from './personas/founder-operator.json';
import { FOLDER_SORT_KEY, MASTER_SORT_KEY, normalizeSortMode, setFolderSort, type FolderSortMap, type SortMode } from '../core/sort';
import { catalogPlace } from '../core/designer';
import { t, setLocale, normalizeLocale, normalizeLocalePref, type Locale, type LocalePref } from '../i18n';
import { claudeLanguageChoice, claudeLanguageSuggestion } from '@the-aios/surface-core/claudeLanguage';

/**
 * The shell's AIOS data layer — faithful ports of the extension's fs-only
 * logic (vault roots, discovery, running sessions, quota, nudge, learnings,
 * outputs, reports, calendar, companies). NO vscode, NO electron: pure Node,
 * unit-testable, and the second consumer that proves the logic belongs in a
 * shared package (the monorepo gate).
 *
 * Glass, not engine: everything here READS the AIOS's own files.
 */

// ── roots ────────────────────────────────────────────────────────────────────

export function frameworkRoot(): string | undefined {
  // Precedence: what the operator set in Settings → the env override → the default.
  // Settings wins because it is the surface they can actually reach; the env var stays
  // for scripted/CI runs. Read lazily each call, so editing the row takes effect without
  // a restart for everything that resolves paths on demand.
  /* #208: `~/dev/aios` is the same folder here as in Setup (core/homePath). */
  try { return fs.realpathSync(frameworkTarget()); } catch { return undefined; }
}

/** The folder the framework is meant to be in, whether or not it exists yet: what the operator set,
 *  the env override, or ~/aios. frameworkRoot() is this folder once it exists. */
export function frameworkTarget(): string {
  const configured = expandHome(storedFrameworkPath() || process.env.GLASS_FRAMEWORK_PATH || path.join(os.homedir(), 'aios'), os.homedir());
  return configured;
}

/** A path under the home folder written from `~`, as the operator typed it in Settings. */
function tildeHome(p: string): string {
  const h = os.homedir();
  return p === h || p.startsWith(h + path.sep) ? '~' + p.slice(h.length) : p;
}

/**
 * Where the framework-path override lives — machine-local, OUTSIDE the framework.
 * It cannot live in `.glass/shell.json` like every other app setting: that file is read
 * from INSIDE the framework root, so a setting that tells us where the framework is
 * would be unreachable until we already knew. Bootstrap settings need their own home.
 */
const appLocalPath = (): string => path.join(os.homedir(), '.aios', 'app.json');

/** Operator-set framework path (empty = not overridden). */
function storedFrameworkPath(): string {
  try {
    const raw = JSON.parse(fs.readFileSync(appLocalPath(), 'utf8')) as { frameworkPath?: unknown };
    return typeof raw.frameworkPath === 'string' ? raw.frameworkPath.trim() : '';
  } catch { return ''; }
}

/** Set (or clear, with '') the framework path. Empty falls back to env, then ~/aios. */
export function setFrameworkPath(value: string): void {
  const p = appLocalPath();
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* first write */ }
  const v = String(value || '').trim();
  if (v) j.frameworkPath = v; else delete j.frameworkPath;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n');
  fs.renameSync(tmp, p);
}

/** What Settings shows in the row: the override if set, else where we resolved to. */
export function frameworkPathSetting(): { value: string; resolved: string; shown: string; source: 'setting' | 'env' | 'default' } {
  const stored = storedFrameworkPath();
  const resolved = frameworkRoot() || '';
  return {
    value: stored,
    resolved,
    /* What the Settings row says: the framework's folder, or where Setup will put it while it does not exist yet. */
    shown: tildeHome(resolved || frameworkTarget()),
    source: stored ? 'setting' : process.env.GLASS_FRAMEWORK_PATH ? 'env' : 'default',
  };
}

export function vaultRoot(): string | undefined {
  const r = frameworkRoot();
  if (!r) return undefined;
  const v = path.join(r, 'vault');
  try { return fs.statSync(v).isDirectory() ? v : r; } catch { return r; }
}

/* WHO IS THE OPERATOR — and it must not depend on which language they write in.
   Reported 2026-07-30 by an operator whose `about_me.md` says "Me llamo Ignacio Indaco.": the
   panel greeted him as a brand-new vault. This function matched `my name is` and nothing else,
   so a fully personalised Spanish vault looked identical to an untouched one — while the app
   ships complete es / es-419 / pt-BR translations and actively invites operating in your own
   language. It then failed SILENTLY: no error, no hint, and the operator reasonably concludes
   their own file is malformed.
   Resolution order, most structured first — the reporter's own preference, and correct:
     1. frontmatter `aliases:` — declarative, already in the shipped template, and
        LANGUAGE-AGNOSTIC, so it needs no phrase list and cannot rot as languages are added.
     2. a quoted nickname on an identity line — an explicit "call me this" beats any parse.
     3. the word following an identity phrase, in the languages the app itself speaks.
   A regex list is a maintenance burden by nature; it is the FALLBACK precisely so that adding
   a locale does not require remembering to extend it. */
const IDENTITY_PHRASE = /(?:my name is|i am called|me llamo|mi nombre es|meu nome é|meu nome e)/i;

/** First `aliases:` value — supports a block list, an inline `[a, b]` list, and a bare scalar. */
function aliasFromFrontmatter(text: string): string {
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return '';
  const lines = fm[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^aliases:\s*(.*)$/i);
    if (!m) continue;
    const inline = m[1].trim();
    if (inline) {
      const first = inline.replace(/^\[|\]$/g, '').split(',')[0];
      return stripWrapping(first);
    }
    // block form: the following indented `- item` lines
    for (let j = i + 1; j < lines.length; j++) {
      const item = lines[j].match(/^\s*-\s+(.+)$/);
      if (item) return stripWrapping(item[1]);
      if (lines[j].trim() && !/^\s/.test(lines[j])) break;   // next top-level key
    }
  }
  return '';
}

function stripWrapping(v: string): string {
  return v.trim().replace(/^["“”'\`]+|["“”'\`]+$/g, '').trim();
}

/* DISPLAY FORM. A name reaches us from three places and only one of them is reliably cased:
   `aliases:` carries link slugs (`mari`), prose carries display names (`Mari`), and a shouty
   line can carry `MARI`. Greeting somebody by their slug reads as a bug even when the string is
   genuinely theirs, so the value is normalised before it is ever shown.
   ONLY when there is no internal casing worth keeping — an all-lowercase or all-uppercase
   string. `McDonald`, `O'Brien` and `van Gogh` already carry deliberate casing and are returned
   untouched, because "fixing" them would be the same insult in the other direction.
   Segments split on hyphen and apostrophe, so `jean-luc` → `Jean-Luc` and `o'brien` → `O'Brien`.
   Locale-aware case conversion, or accented names come back wrong (`JOSÉ` → `José`). */
function displayName(v: string): string {
  const s = v.trim();
  if (!s) return '';
  const hasLower = s !== s.toLocaleUpperCase();
  const hasUpper = s !== s.toLocaleLowerCase();
  if (hasLower && hasUpper) return s;          // already deliberately cased — leave it alone
  return s.toLocaleLowerCase().replace(/(^|[-'\u2019])(\p{L})/gu,
    (_m, sep: string, ch: string) => sep + ch.toLocaleUpperCase());
}

export function operatorName(): string {
  const v = vaultRoot();
  if (!v) return '';
  let text = '';
  try {
    text = fs.readFileSync(path.join(v, '00 - notes', 'context', 'declared', 'about_me.md'), 'utf8');
  } catch { return ''; }        // absent is fine — a vault with no about_me has no name yet

  /* CANDIDATES, best-signal first. The order was `aliases:` first, on the reasoning that it is
     structured and language-agnostic — sound in theory, wrong in practice, and one operator's
     real vault proved it within the hour: its `aliases:` were lowercase slugs, because in Obsidian
     that field exists to make LINKS resolve, so lowercase slugs are the norm there. The app
     greeted the operator in lowercase off their own link aliases while their prose said
     `My name is María "Mari" Ruiz.` (names changed)
     So: an explicit quoted nickname is the strongest "call me this", the identity phrase is next,
     and `aliases:` stays as the language-agnostic NET for a vault whose prose we cannot parse. */
  const cands: string[] = [];
  const line = text.split(/\r?\n/).find((l) => IDENTITY_PHRASE.test(l));
  if (line) {
    const nick = line.match(/["“”']([^"“”']+)["“”']/);
    if (nick) cands.push(stripWrapping(nick[1]));
    const m = line.match(new RegExp(IDENTITY_PHRASE.source + '\\s+([A-Za-zÀ-ÿ]+)', 'i'));
    if (m) cands.push(m[1]);
  }
  const alias = aliasFromFrontmatter(text);
  if (alias) cands.push(alias);

  /* DROP TEMPLATE PLACEHOLDERS — they are not names, and one of them greeted two real people.
   *
   * Reported 2026-08-15 on a Mac AND a Windows machine: the App said `{{first-Name}}` to two
   * operators on their first run. The path, reproduced exactly rather than guessed at:
   * `about_me-template.md` ships `aliases: ["{{first-name}}", "{{handle}}"]`, so
   * `aliasFromFrontmatter` hands back the placeholder as a legitimate candidate; it has no
   * whitespace so the first-word split preserves it; and `displayName` then lowercases it and
   * capitalises the letter after the hyphen — turning `{{first-name}}` into `{{first-Name}}`.
   *
   * That capital N is the fingerprint. The operator reported it with the capital and I initially
   * dismissed it as a transcription slip; it was the evidence identifying the exact code path.
   *
   * Filtered per CANDIDATE rather than per FILE on purpose: someone who has written their name
   * but left the credential and role lines templated has personalized the thing that matters, and
   * refusing to greet them would trade one wrong behaviour for another. `hasPlaceholders` already
   * existed in core/personalized for precisely this question — `operatorName` simply never asked
   * it, which is why a check that was right about a template passing as personalized could sit
   * beside a greeting that rendered one. */
  const named = cands.filter((c) => !hasPlaceholders(c));
  // First word only: a greeting wants a first name, not "Ignacio Indaco".
  const first = named.map((c) => c.split(/\s+/)[0]).filter(Boolean);
  if (!first.length) return '';
  /* Prefer something that LOOKS like a display name. A lowercase-only candidate is usually a
     slug, and greeting someone by their slug reads as a bug even when the string is technically
     theirs. But never force-capitalise: if every candidate is lowercase, that may be exactly how
     the operator writes their own name, and rewriting it would be its own insult. */
  return displayName(first.find((c) => /[A-ZÀ-Þ]/.test(c)) || first[0]);
}

/* THE GAP BETWEEN TWO READINGS OF ONE FILE. `hasIdentity()` asks "has this been written?"
   (length + no placeholders) while `operatorName()` asks "what is the name?" — and they can
   disagree. When they do, the app has a personalised vault it cannot read a name out of, which
   is NOT a brand-new vault and must not be greeted like one silently. Surfacing it is the whole
   point: the reporter spent his time diagnosing what a one-line hint would have told him. */
export function identityNameGap(): boolean {
  return hasIdentity() && !operatorName();
}

/** True when the vault already carries operator identity — about_me.md exists
 *  with a real name line. Lets first-run skip the interview for a cloned vault
 *  (identity arrives WITH the vault) while a fresh vault still gets the gate. */
export function hasIdentity(): boolean {
  const v = vaultRoot();
  if (!v) return false;
  try {
    const text = fs.readFileSync(path.join(v, '00 - notes', 'context', 'declared', 'about_me.md'), 'utf8');
    /* The template opens with `My name is {{full name}}.`, so the old test — "my name is" plus
       40 characters — passed on a vault nobody had touched. isWritten() rejects any file that
       still carries mustache placeholders. */
    return isWritten(text);
  } catch { return false; }
}

/**
 * Read the three pieces of evidence that this AIOS belongs to someone. See
 * src/core/personalized.ts for why this is read from the vault rather than recorded as a flag.
 */
export function personalization(): PersonalizationEvidence & { ok: boolean; missing: string[] } {
  const v = vaultRoot();
  let declared = false;
  if (v) {
    try { declared = isWritten(fs.readFileSync(path.join(v, '00 - notes', 'context', 'declared', 'about_me.md'), 'utf8')); }
    catch { declared = false; }
  }
  const named = !!primaryNameRaw();
  /* A remote of their own — NOT the framework repo. Someone who cloned The-AIOS/aios and never
     made their own repo has a remote, but pushing their private vault there is exactly what
     setup is supposed to prevent, so it does not count as evidence. */
  let remote = false;
  const root = frameworkRoot();
  if (root) {
    try {
      const url = execFileSync(gitBin(), ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true, timeout: 4000 }).trim();
      remote = !!url && !/[/:]The-AIOS\/aios(\.git)?$/i.test(url);
    } catch { remote = false; }
  }
  const e = { declared, named, remote };
  return { ...e, ok: isPersonalized(e), missing: missingEvidence(e) };
}

/**
 * The operator's primary-session name, or '' when USER.md does not declare one.
 *
 * Split out from primaryName() because that function falls back to 'aios' and therefore never
 * reports "unknown" — which made `!!primaryName()` unconditionally true and quietly reduced the
 * three-way personalization evidence to a single check. A default that cannot be distinguished
 * from an answer is unusable as evidence.
 */
export function primaryNameRaw(): string {
  return choosePrimaryIdentity(identityRows(), storedPrimaryIdentity()).name;
}

/** The Identity table's rows, in order (one per computer's primary when the vault spans several). */
export function identityRows(): IdentityRow[] {
  const root = frameworkRoot();
  if (!root) return [];
  try { return identityRowsIn(fs.readFileSync(path.join(root, 'USER.md'), 'utf8')); } catch { return []; }
}

/* THIS COMPUTER'S PRIMARY IDENTITY lives in ~/.aios/app.json, beside the framework path: machine-local
   on purpose. The framework (and its .glass/shell.json) syncs across the operator's computers, so a
   choice stored there would follow them from the laptop to the agent machine and both would launch
   the same identity again, which is the bug this setting exists to fix. */
function storedPrimaryIdentity(): string {
  try {
    const raw = JSON.parse(fs.readFileSync(appLocalPath(), 'utf8')) as { primaryIdentity?: unknown };
    return typeof raw.primaryIdentity === 'string' ? raw.primaryIdentity.trim() : '';
  } catch { return ''; }
}

/** Set (or clear, with '') this computer's primary identity. Only a name from the Identity table is stored. */
export function setPrimaryIdentity(value: string): { ok: boolean; name: string; stale: boolean } {
  const v = String(value || '').trim();
  const rows = identityRows();
  if (v && !rows.some((r) => r.name.toLowerCase() === v.toLowerCase())) return { ok: false, ...choosePrimaryIdentity(rows, storedPrimaryIdentity()) };
  const p = appLocalPath();
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* first write */ }
  if (v) j.primaryIdentity = v; else delete j.primaryIdentity;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n');
  fs.renameSync(tmp, p);
  return { ok: true, ...choosePrimaryIdentity(rows, v) };
}

/** What Settings shows: the rows, the effective choice, and whether a stored choice went stale. */
export function primaryIdentitySetting(): { rows: IdentityRow[]; name: string; stale: boolean; stored: string } {
  const rows = identityRows();
  const stored = storedPrimaryIdentity();
  return { rows, stored, ...choosePrimaryIdentity(rows, stored) };
}

/** As above, with the shipped default applied — for display, where something must be shown. */
export function primaryName(): string {
  return primaryNameRaw() || 'aios';
}

// ── discovery (agents / commands / skills) ──────────────────────────────────

export interface Agent { name: string; description: string; group: string; icon?: string; keywords?: string; filePath: string; }

/** Every agent, and the files under agents/ left out only because they have no `agent` tag (#488). */
function scanAgents(): { agents: Agent[]; untagged: string[] } {
  const root = frameworkRoot();
  if (!root) return { agents: [], untagged: [] };
  const base = path.join(root, 'agents');
  let rels: string[] = [];
  try { rels = fs.readdirSync(base, { recursive: true }) as string[]; } catch { return { agents: [], untagged: [] }; }
  const out: Agent[] = [], untagged: string[] = [];
  for (const rel of rels) {
    const b = path.basename(rel);
    if (!b.endsWith('.md') || b === '_index.md' || b.startsWith('_')) continue;
    const filePath = path.join(base, rel);
    try { if (!fs.statSync(filePath).isFile()) continue; } catch { continue; }
    let fm;
    try { fm = parseFrontmatter(fs.readFileSync(filePath, 'utf8')); } catch { continue; }
    if (!fm.tags.map((t) => t.toLowerCase()).includes('agent')) { if (b.toLowerCase() !== 'readme.md') untagged.push(filePath); continue; }
    const dirName = path.basename(path.dirname(rel)) || 'agents';
    out.push({ name: fm.name || b.replace(/\.md$/, ''), description: fm.description ?? '', group: dirName, icon: fm.icon, keywords: fm.keywords, filePath });
  }
  return { agents: out.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name)), untagged: untagged.sort() };
}
const agentScan = ttlMemo(scanAgents, 5000);
export const discoverAgents = (): Agent[] => agentScan().agents;

/**
 * The agent a hat line names (#109), by the framework's own rule: a file agents/**\/<name>.md exists (README and _-prefixed
 * files are not agents; no frontmatter needed). Returns what the chat shows with it: its purpose (frontmatter description,
 * else its agents/_index.md row) and its bundle folder (its colour). Null when there is no such agent, or the name is not
 * an agent name. The name is checked before it touches a path.
 */
export function hatAgent(name: string, listed?: string[]): { name: string; desc: string; group: string } | null {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name === 'none' || name === 'readme') return null;
  const root = frameworkRoot();
  if (!root) return null;
  const base = path.join(root, 'agents');
  let rels: string[] = listed ?? [];
  if (!listed) { try { rels = fs.readdirSync(base, { recursive: true }) as string[]; } catch { return null; } }
  const hits = rels.filter((r) => path.basename(r) === `${name}.md`);
  const rel = hits.find((r) => r.split(/[\\/]/)[0] === 'custom') ?? hits[0];   // custom/ overrides a bundled agent of the same name, as the framework says
  if (!rel) return null;
  const filePath = path.join(base, rel);
  let desc = '';
  try { desc = parseFrontmatter(fs.readFileSync(filePath, 'utf8')).description ?? ''; } catch { /* no frontmatter */ }
  if (!desc) {
    for (const idx of [path.join(base, 'custom', '_index.md'), path.join(base, '_index.md')]) {
      try {
        const row = fs.readFileSync(idx, 'utf8').split('\n').find((l) => l.includes(`[[${name}]]`) || l.includes(`| ${name} |`) || l.includes(`\`${name}\``));
        if (row) { const cells = row.split('|').map((c) => c.trim()).filter(Boolean); desc = cells.length > 1 ? cells[1] : ''; break; }   // | [[name]] | purpose | … |
      } catch { /* no index */ }
    }
  }
  const dir = path.basename(path.dirname(rel));
  return { name, desc: desc.replace(/\[\[([^\]|]+)(\|[^\]]+)?\]\]/g, '$1').slice(0, 300), group: dir && dir !== '.' ? dir : 'agents' };
}

/**
 * Every agent a hat line may name (#109), by the same rule as hatAgent: one entry per agent file, custom/ winning. The chat
 * reads this once, so it can draw hat lines in the order they arrive instead of waiting on a lookup per name (a reload
 * replays a transcript in one go, and per-name lookups landed out of order).
 */
export function hatAgents(): Array<{ name: string; desc: string; group: string }> {
  const root = frameworkRoot();
  if (!root) return [];
  let rels: string[] = [];
  try { rels = fs.readdirSync(path.join(root, 'agents'), { recursive: true }) as string[]; } catch { return []; }
  const names = new Set<string>();
  for (const r of rels) {
    const b = path.basename(r);
    if (!b.endsWith('.md') || b.startsWith('_')) continue;
    const n = b.slice(0, -3);
    if (/^[a-z0-9][a-z0-9-]*$/.test(n) && n !== 'none' && n !== 'readme') names.add(n);
  }
  const out: Array<{ name: string; desc: string; group: string }> = [];
  for (const n of names) { const a = hatAgent(n, rels); if (a) out.push(a); }   // one directory read for all of them
  return out;
}

export interface AiosCommand { name: string; description: string; argumentHint?: string; filePath: string; }

function discoverCommandsUncached(): AiosCommand[] {
  const root = frameworkRoot();
  if (!root) return [];
  const dir = path.join(root, 'plugins', 'aios', 'commands');
  let entries: string[] = [];
  try { entries = fs.readdirSync(dir); } catch { return []; }
  const out: AiosCommand[] = [];
  for (const e of entries) {
    if (!e.endsWith('.md') || e === '_index.md') continue;
    const filePath = path.join(dir, e);
    try {
      const fm = parseFrontmatter(fs.readFileSync(filePath, 'utf8'));
      out.push({ name: e.replace(/\.md$/, ''), description: fm.description ?? '', argumentHint: fm.argumentHint, filePath });
    } catch { out.push({ name: e.replace(/\.md$/, ''), description: '', filePath }); }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
export const discoverCommands = ttlMemo(discoverCommandsUncached, 5000);

export interface Skill { name: string; description: string; group: string; filePath: string; }

function discoverSkillsUncached(): Skill[] {
  const root = frameworkRoot();
  if (!root) return [];
  const base = path.join(root, 'skills');
  let groups: string[] = [];
  try { groups = fs.readdirSync(base).filter((d) => { try { return fs.statSync(path.join(base, d)).isDirectory(); } catch { return false; } }); } catch { return []; }
  const out: Skill[] = [];
  for (const g of groups) {
    let names: string[] = [];
    try { names = fs.readdirSync(path.join(base, g)); } catch { continue; }
    for (const n of names) {
      const sk = path.join(base, g, n, 'SKILL.md');
      try {
        if (!fs.statSync(sk).isFile()) continue;
        const fm = parseFrontmatter(fs.readFileSync(sk, 'utf8'));
        out.push({ name: fm.name || n, description: fm.description ?? '', group: g, filePath: sk });
      } catch { /* not a skill dir */ }
    }
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}
export const discoverSkills = ttlMemo(discoverSkillsUncached, 5000);

export function countNotes(kind: 'declared' | 'observed' | 'projects'): number {
  const v = vaultRoot();
  if (!v) return 0;
  const dir = kind === 'projects'
    ? path.join(v, '00 - notes', 'projects')
    : path.join(v, '00 - notes', 'context', kind);
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== '_index.md').length;
  } catch { return 0; }
}

// ── running sessions (Claude Code's own registry) ───────────────────────────

/* `status` is one of Claude Code's four registry values — busy | shell | idle | waiting —
   verified against the 2.1.270 binary's own union, not inferred from what happened to be on
   disk. `waitingFor` rides ALONGSIDE status 'waiting' and is absent otherwise (the writer
   returns `{status:'waiting', waitingFor:<what>}` or `{status:'busy'|'idle', waitingFor:undefined}`),
   which is why it is invisible on a machine whose sessions are all idle — that absence is the
   field working, not the field missing. `statusUpdatedAt` is when the CURRENT status was
   entered, so it answers "blocked longest" without us having to remember anything. */
export interface RunningAgent { pid: number; name: string; status: string; sessionId: string; cwd: string; startedAt: number; updatedAt: number; waitingFor?: string; statusUpdatedAt?: number; kind: string; entrypoint: string; formerNames?: string[]; version?: string; remoteControl?: true; }

/** app#65: `formerNames` as the registry writes it — strings, or `{ name }` objects; anything else ignored. */
export function formerNamesOf(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' && typeof (x as { name?: unknown }).name === 'string' ? (x as { name: string }).name : ''))
    .map((s) => s.trim()).filter(Boolean);
}

/** Claude Code's config folder. It honours CLAUDE_CONFIG_DIR, so the App reads where Claude Code
 *  actually writes (the registry, transcripts, settings). Unset — every Finder launch — it is ~/.claude. */
export const claudeConfigDir = (): string => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
/** ~/.claude.json, or $CLAUDE_CONFIG_DIR/.claude.json when that is set (Claude Code's own rule). */
export const claudeJsonDefault = (): string => (process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json'));

export function listRunningAgents(): RunningAgent[] {
  const dir = path.join(claudeConfigDir(), 'sessions');
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const out: RunningAgent[] = [];
  for (const f of files) {
    let d: { pid?: number; name?: string; status?: string; sessionId?: string; cwd?: string; startedAt?: number; updatedAt?: number; waitingFor?: string; statusUpdatedAt?: number; kind?: string; entrypoint?: string; formerNames?: unknown; procStart?: unknown; procStartFt?: unknown; version?: unknown; bridgeSessionId?: unknown };
    try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const pid = Number(d?.pid ?? path.basename(f, '.json'));
    if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) continue;
    /* #78 — A REUSED PID IS NOT THE SESSION. The registry file outlives its process, and once the
       OS hands that pid to something else (Windows does so quickly) the entry read as a live
       session and `resume` had nothing to reopen. The entry records when ITS process started; a
       cached start time that disagrees means the pid belongs to another process now. Never
       waits: an uncached pid starts a probe and keeps the old answer until the next poll. */
    const recorded = recordedStart(d);
    if (recorded !== undefined) {
      const actual = cachedStartMs(pid);
      if (actual === undefined) void processStartMs(pid);
      else if (!sameProcessStart(recorded, actual)) continue;
    }
    out.push({
      pid,
      name: String(d?.name ?? '').trim() || '(unnamed)',
      status: String(d?.status ?? '').trim(),
      sessionId: String(d?.sessionId ?? ''),
      cwd: String(d?.cwd ?? ''),
      startedAt: Number(d?.startedAt) || 0,
      updatedAt: Number(d?.updatedAt) || 0,
      ...(typeof d?.waitingFor === 'string' && d.waitingFor.trim() ? { waitingFor: d.waitingFor.trim() } : {}),
      ...(Number(d?.statusUpdatedAt) > 0 ? { statusUpdatedAt: Number(d.statusUpdatedAt) } : {}),
      // Missing = an older CLI that predates the field; those were all terminal sessions.
      kind: String(d?.kind ?? '').trim() || 'interactive',
      entrypoint: String(d?.entrypoint ?? '').trim(),
      ...(formerNamesOf(d?.formerNames).length ? { formerNames: formerNamesOf(d?.formerNames) } : {}),
      ...(typeof d?.version === 'string' && d.version.trim() ? { version: (d.version as string).trim() } : {}),   // the Claude Code running it
      /* #288: Remote Control is attached while the entry holds a bridgeSessionId. Only that it is there is kept, never the id. */
      ...(typeof d?.bridgeSessionId === 'string' && d.bridgeSessionId.trim() ? { remoteControl: true as const } : {}),
    });
  }
  const seen = new Set<number>();
  return out.filter((a) => (seen.has(a.pid) ? false : (seen.add(a.pid), true)));
}

/**
 * The sessions the OPERATOR is running, for everything that shows or alerts.
 *
 * Claude Code's background daemon keeps a pool of pre-started spare sessions so a background
 * agent opens instantly. Each spare registers like any other session, but has no name, so the
 * panel listed them under their session ids ("7a6c1978"), and closing one made the daemon start
 * a replacement: phantom sessions that kept coming back (operator-reported 2026-09-24).
 *
 * The registry already says which is which. Measured in the 2.1.282 binary: the writer sets
 * `kind = <launch kind> ?? "interactive"`, and a spare is `kind === "bg" && CLAUDE_BG_SOURCE ===
 * "spare"`. Claude Code's own FleetView lists only `kind === "interactive"`, so this is the same
 * rule. Background agents started on purpose are `bg` too and are hidden as well (operator's call:
 * Claude Code's own background list shows them).
 *
 * listRunningAgents() still returns everything, on purpose: the spawn-inbox must still find a named
 * background agent to `send` to or `kill`, and keep-awake should count any busy session.
 */
/* The second half of the rule, found in operator testing the same day: `kind` only marks the
   DAEMON's sessions (it comes from CLAUDE_CODE_SESSION_KIND: bg | daemon | daemon-worker), so a
   headless SDK run registers as `interactive` too. A security-review plugin that starts a short
   `sdk-py` session after each commit showed up in the panel as a working "aios-app-5e"
   (2026-09-25). What tells them apart is `entrypoint`: a person's session is `cli`,
   `claude-desktop`, `claude-vscode`, `remote`…; a program's is `sdk-cli` (`claude -p`),
   `sdk-py` or `sdk-ts` (values measured in the 2.1.282 binary). */
export function isOperatorSession(a: { kind: string; entrypoint: string }): boolean {
  return a.kind === 'interactive' && !/^sdk-/i.test(a.entrypoint);
}
export function listOperatorSessions(): RunningAgent[] {
  const all = listRunningAgents().filter(isOperatorSession);
  const base = sessionScope();
  /* Review blocker 6: pane membership is decided HERE, from the process tree, not from the
     renderer's report. The renderer only learns a pane's session id after the panel has listed
     it — and a session outside the framework/workspace folders was never listed, so it never
     got an id, so it was never listed: every pulse declared it "(ended)". Main owns the ptys,
     so "is this session a descendant of one of my panes?" has an exact answer without waiting. */
  const ids = new Set(base.paneSessionIds);
  for (const id of paneSessionIdsFromTree(all)) ids.add(id);
  const scope = { ...base, paneSessionIds: ids };
  return all.filter((a) => inScope({ ...a, cwd: realOr(a.cwd || '') }, scope));
}

/** Session ids open in this App's panes: the renderer's report plus the process tree. */
export function inAppSessionIds(all: RunningAgent[]): Set<string> {
  const ids = new Set(paneSessionIds);
  for (const id of paneSessionIdsFromTree(all)) ids.add(id);
  return ids;
}

/* The App's pty pids, registered by main.ts (which owns the `ptys` map). */
let ptyPidSource: () => number[] = () => [];
export function setPtyPidSource(fn: () => number[]): void { ptyPidSource = fn; }
/* pty pid → the pane handle the renderer knows that pty by. Registered by main.ts, which owns `ptys`. */
let ptyPaneLookup: (ptyPid: number) => number | undefined = () => undefined;
export function setPtyPaneLookup(fn: (ptyPid: number) => number | undefined): void { ptyPaneLookup = fn; }
type TreeWalk = { ids: Set<string>; ptyOf: Map<string, number>; pidUnder: Map<number, number> };
let treeCache: { at: number; key: string; walk: TreeWalk } | undefined;
/* ONE walk answers both questions: is this session in a pane (the side panel's membership), and in WHICH pane (the tab's
   binding, #223). They used to be answered separately, and a session typed by hand into a plain terminal tab was in the
   panel but in no tab. Memoized briefly: one `ps`. */
function walkTree(running: RunningAgent[], procTable?: string): TreeWalk {
  const ptyPids = ptyPidSource().filter((n) => Number.isInteger(n) && n > 0);
  if (!ptyPids.length || !running.length) return { ids: new Set(), ptyOf: new Map(), pidUnder: new Map() };
  /* Keyed by pid AND session id: `/clear` and `/resume` put a new session id on the same pid, and a walk remembered by pid
     alone kept answering the id that no longer exists until it expired. */
  const key = `${ptyPids.join(',')}|${running.map((a) => `${a.pid}:${a.sessionId}`).join(',')}`;
  /* Not on Windows: the table there is already a background read held in memory (winProcTable), so there is no `ps` to save,
     and a walk remembered from the table before it would outlive the fresher one. */
  const memo = !procTable && process.platform !== 'win32';
  if (memo && treeCache && treeCache.key === key && Date.now() - treeCache.at < 1500) return treeCache.walk;
  const map = sessionPidsUnder(ptyPids, running.map((a) => a.pid), procTable);
  const byPid = new Map(running.map((a) => [a.pid, a.sessionId]));
  const walk: TreeWalk = { ids: new Set(), ptyOf: new Map(), pidUnder: new Map() };
  for (const [pty, pid] of Object.entries(map)) {
    const id = byPid.get(pid);
    if (id) { walk.ids.add(id); walk.ptyOf.set(id, Number(pty)); walk.pidUnder.set(Number(pty), pid); }
  }
  if (memo) treeCache = { at: Date.now(), key, walk };
  return walk;
}
/** Session ids whose process descends from one of this App's ptys. */
export function paneSessionIdsFromTree(running: RunningAgent[], procTable?: string): Set<string> {
  return walkTree(running, procTable).ids;
}
/** Session id → the pane it runs under, from the same walk as paneSessionIdsFromTree(). */
export function paneOfSessions(running: RunningAgent[], procTable?: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, pty] of walkTree(running, procTable).ptyOf) {
    const pane = ptyPaneLookup(pty);
    if (pane !== undefined) out.set(id, pane);
  }
  return out;
}

/** Pane handle → the operator session running under it: `session:under`'s answer, read from the SAME walk as the panel's rows.
 *  It used to be a second method (its own `ps`, over every registered session), so a session that started a headless
 *  `claude -p` had two registered pids under its pty: the panel's walk, which counts operator sessions only, said "this pane",
 *  and this said nothing, which the tab reads as "the session ended". Same input as the panel, so the memoized walk is reused. */
export function sessionsUnderPanes(paneIds: number[], running: RunningAgent[] = listRunningAgents(), procTable?: string): Record<number, { name: string; id: string; pid: number }> {
  const wanted = new Set(paneIds);
  const ops = running.filter(isOperatorSession);
  const byPid = new Map(ops.map((a) => [a.pid, a]));
  const out: Record<number, { name: string; id: string; pid: number }> = {};
  /* By PID, as the registry is keyed: two processes can carry one session id (a resume of a session still live in another
     pane), and each pane must get the process under ITS pty. */
  for (const [pty, pid] of walkTree(ops, procTable).pidUnder) {
    const pane = ptyPaneLookup(pty), a = byPid.get(pid);
    if (a && pane !== undefined && wanted.has(pane)) out[pane] = { name: a.name, id: a.sessionId, pid: a.pid };
  }
  return out;
}

/* The sessions open in this App's panes, reported by the renderer every pulse. */
let paneSessionIds: ReadonlySet<string> = new Set();
export function setPaneSessionIds(ids: unknown): void {
  paneSessionIds = new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && !!x) : []);
}
/** Every name in USER.md's Identity table (a primary session), lowercased. */
export function primaryNames(): Set<string> {
  const root = frameworkRoot();
  if (!root) return new Set();
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'USER.md'), 'utf8'); } catch { return new Set(); }   // no USER.md
  const out = primaryNamesIn(text);
  /* Review should-fix 13: this used to key ONLY on the `## Identity` heading, so renaming it emptied
     the set silently and every primary session vanished from the panel. The table is now also found
     by its header row; when neither is there it is said once, rather than read as "no primaries". */
  if (!out.size && !warnedNoIdentity) { warnedNoIdentity = true; console.log('[scope] USER.md has no Identity table (Name | Role | Greeting style) — primary sessions are not recognised by name'); }
  return out;
}
let warnedNoIdentity = false;
/** Pure: names from the Identity table, found under `## Identity` OR by its header row anywhere.
 *  The parser moved to the shared core (Glass reads the same table for app#66). */
export function primaryNamesIn(text: string): Set<string> { return identityNamesIn(text); }
const realOr = (p: string): string => { try { return fs.realpathSync(p); } catch { return p; } };
let scopeCache: { at: number; key: string; scope: SessionScope } | undefined;
export function sessionScope(): SessionScope {
  const fw = frameworkRoot();
  const logPath = process.env.AIOS_BUS_LOG || path.join(os.homedir(), '.aios', 'bus-sent.jsonl');
  const key = `${fw ?? ''}|${logPath}`;
  if (scopeCache && scopeCache.key === key && Date.now() - scopeCache.at < 1500) return { ...scopeCache.scope, paneSessionIds };
  const roots = [...(fw ? [fw] : []), ...workspaceFolders()].map(realOr);
  let busNames = new Set<string>();
  try { busNames = busNamesFrom(fs.readFileSync(logPath, 'utf8'), Math.floor(Date.now() / 1000)); } catch { /* none yet */ }
  const scope: SessionScope = { paneSessionIds, primaries: primaryNames(), busNames, roots, caseInsensitive: process.platform !== 'linux' };
  scopeCache = { at: Date.now(), key, scope };
  return scope;
}

/** #78, awaited: is the registry entry for `pid` still that process? Unknown → true (old behaviour). */
export async function registryPidIsSession(pid: number): Promise<boolean> {
  let d: { procStart?: unknown; procStartFt?: unknown } = {};
  try { d = JSON.parse(fs.readFileSync(path.join(claudeConfigDir(), 'sessions', `${pid}.json`), 'utf8')); } catch { return true; }
  const recorded = recordedStart(d);
  return recorded === undefined ? true : sameProcessStart(recorded, await processStartMs(pid));
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * The Windows stand-in for `ps`. Win32_Process carries the same three fields (pid, ppid, RSS in
 * bytes), printed in the same `pid ppid kb` shape, so the tree walk below is shared and only the
 * harvest differs — without it the whole call threw ENOENT and every session showed no memory.
 *
 * A BACKGROUND READING, never a wait (issue #131). It used to be a 4 s TTL memo over
 * execFileSync, so every panel poll past 4 s started a PowerShell and blocked the main thread on
 * it. On a machine under memory pressure a CIM scan slows down: the App froze for up to the 8 s
 * timeout each cycle, every new PowerShell added load, and without `windowsHide` each one opened
 * a blank console. Reported from a 16 GB Windows 11 machine that had to be powered off.
 * Now: callers get the last finished table at once, a scan never overlaps another, the gap
 * between scans grows with how long a scan took, and the console stays hidden. The first
 * read returns '' (no table yet), which every caller already treats as "nothing known".
 */
const winScanOnce = (): Promise<string> => new Promise<string>((res, rej) => {
  execFile(windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $([math]::Round($_.WorkingSetSize/1024))" }'],
  { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
  (err, out) => (err ? rej(err) : res(String(out))));
});
const winScan = backgroundScan({
  run: winScanOnce,
  minIntervalMs: 4_000,
  maxIntervalMs: 60_000,
  slowFactor: 5,
});
const winProcTable = (): string => winScan.read();
/** Settles when a fresh Windows process table is in (a no-op elsewhere, where `ps` is read on demand).
 *  For tests that must see a process they just started: `read()` never waits, by design. */
export function refreshProcTable(): Promise<void> {
  return process.platform === 'win32' ? winScan.refresh() : Promise.resolve();
}

/** Process-tree RSS (MB) for each given pid — one `ps` scan, summed over each
 *  session's descendants (the Glass "… ready 1h · 1.6 GB" token). Best-effort. */
export function sessionMemoryMB(pids: number[]): Record<number, number> {
  const out: Record<number, number> = {};
  if (!pids.length) return out;
  try {
    const txt = process.platform === 'win32'
      ? winProcTable()
      : execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8', timeout: 4000 });
    const rss = new Map<number, number>();
    const kids = new Map<number, number[]>();
    for (const line of txt.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
      if (!m) continue;
      const pid = Number(m[1]), ppid = Number(m[2]), r = Number(m[3]);
      rss.set(pid, r);
      (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)!).push(pid);
    }
    for (const root of pids) {
      let total = 0;
      const stack = [root];
      const seen = new Set<number>();
      while (stack.length) {
        const p = stack.pop() as number;
        if (seen.has(p)) continue;
        seen.add(p);
        total += rss.get(p) ?? 0;
        for (const c of kids.get(p) ?? []) stack.push(c);
      }
      if (total > 0) out[root] = Math.round(total / 1024); // KB → MB
    }
  } catch { /* ps unavailable */ }
  return out;
}

/**
 * The process table read NOW, for a decision that cannot rest on an old one: null when it cannot be
 * read. On Windows that is one PowerShell scan started for this question, not the background reading
 * (which may be a minute old, and keeps its previous table when a scan fails). Asked rarely: before
 * closing a tab a finished session left.
 */
let tableNowInFlight: Promise<string | null> | null = null;
export function processTableNow(): Promise<string | null> {
  /* Shared while one is running: a burst of kills starts one PowerShell, not one each (issue #131). */
  if (tableNowInFlight) return tableNowInFlight;
  tableNowInFlight = (async () => {
    try {
      const txt = process.platform === 'win32'
        ? await winScanOnce()
        : execFileSync('ps', ['-axo', JOB_COLUMNS], { encoding: 'utf8', timeout: 4000 });
      return txt.trim() ? txt : null;
    } catch { return null; }
  })().finally(() => { tableNowInFlight = null; });
  return tableNowInFlight;
}

/** POSIX columns for the busy check: each process's controlling terminal. */
const JOB_COLUMNS = 'pid=,ppid=,tty=';

/**
 * For each of these pids (a pane's shell), one of the commands running in it (the lowest pid), 0 when
 * the shell is idle at its prompt, or -1 when the table does not list the shell; null when the process
 * table cannot be read.
 *
 * A command is a direct child of the shell. On POSIX it must also be on the shell's own terminal:
 * zsh-async prompts (Pure, anything built on zpty) keep a worker under an idle shell, on a pty of its
 * own, and "has a child" read that as busy, so a kill for an ended session never closed its tab.
 * Everything the operator runs stays on the shell's terminal and keeps counting: a foreground
 * command, a command substitution, a job stopped with Ctrl-Z, a job sent to the background with &.
 * Measured with an interactive zsh in a pty: shell on ttys020, its zpty worker on ttys021, and
 * `x=$(sleep)`, a stopped `sleep` and `sleep &` all on ttys020. Windows (`pid ppid rss`, no terminal
 * column) and a shell with no terminal keep the plain child rule.
 */
export function firstChildOf(
  pids: number[],
  /** Raw process table: `pid ppid rss` (Windows) or `pid ppid tty` (POSIX). Injected by tests; read from the OS when absent. */
  procTable?: string,
): Record<number, number> | null {
  const out: Record<number, number> = {};
  for (const p of pids) out[p] = 0;
  if (!pids.length) return out;
  let txt: string;
  try {
    txt = procTable ?? (process.platform === 'win32'
      ? winProcTable()
      : execFileSync('ps', ['-axo', JOB_COLUMNS], { encoding: 'utf8', timeout: 4000 }));
  } catch { return null; }
  type Row = { pid: number; ppid: number; tty?: string };
  const rows: Row[] = [];
  for (const line of txt.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)(?:\s+(\S+))?$/);
    if (!m) continue;
    /* A third column of digits is Windows' rss; anything else is a terminal name (ttys020, pts/3, ?). */
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), tty: m[3] && !/^\d+$/.test(m[3]) ? m[3] : undefined });
  }
  if (!rows.length) return null;   // an empty table is "could not read", never "nothing is running"
  const ttyOf = new Map(rows.map((r) => [r.pid, r.tty]));
  const onTerminal = (t: string | undefined): t is string => !!t && !/^\?+$/.test(t);
  for (const p of pids) {
    /* A shell the table does not list cannot be called idle: -1, "unknown", and the caller keeps the tab. */
    if (!ttyOf.has(p)) { out[p] = -1; continue; }
    const own = ttyOf.get(p);
    let first = 0;
    for (const r of rows) {
      if (r.ppid !== p) continue;
      if (onTerminal(own) && r.tty !== own) continue;   // not on the shell's terminal: a prompt's worker, not a command
      if (first === 0 || r.pid < first) first = r.pid;
    }
    out[p] = first;
  }
  return out;
}

/**
 * Which live session runs UNDER each pty — the only exact answer to "which session is this
 * pane", and the fix for a class of bug a name can never solve.
 *
 * A pane learns its identity from the tty title the session announces, then looked that name
 * up in the registry with `.find()`. Names are not unique (the registry is one file per PID, so
 * `spawn ingest` twice gives two live `ingest` sessions), so BOTH panes matched the same entry
 * and were handed the SAME sessionId — after which every per-session display mirrored one
 * session onto two tabs. Operator-reported 2026-09-14 with two sessions of one name: one
 * working, one idle, both tabs animating.
 *
 * The process tree answers it exactly. The pty is a login shell whose descendant is the actual
 * `claude` process, and the registry is keyed by THAT pid — so the session under a pane is the
 * registry pid found beneath the pane's pty. No titles, no names, no guessing.
 *
 * Same `ps`/Win32_Process walk `sessionMemoryMB` already does, and the same cross-platform
 * shape, so this adds a query rather than a mechanism.
 */
export function sessionPidsUnder(
  ptyPids: number[],
  sessionPids: number[],
  /** Raw `pid ppid …` table. Injected by tests; read from the OS when absent. */
  procTable?: string,
): Record<number, number> {
  const out: Record<number, number> = {};
  if (!ptyPids.length || !sessionPids.length) return out;
  const wanted = new Set(sessionPids);
  try {
    const txt = procTable ?? (process.platform === 'win32'
      ? winProcTable()
      : execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8', timeout: 4000 }));
    const kids = new Map<number, number[]>();
    for (const line of txt.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)(?:\s+\d+)?$/);
      if (!m) continue;
      const pid = Number(m[1]), ppid = Number(m[2]);
      (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)!).push(pid);
    }
    for (const root of ptyPids) {
      const found: number[] = [];
      const stack = [root];
      const seen = new Set<number>();
      while (stack.length) {
        const q = stack.pop() as number;
        if (seen.has(q)) continue;
        seen.add(q);
        /* The root itself is never the session — a pty is the login shell — so only something
           BENEATH it counts. */
        if (q !== root && wanted.has(q)) found.push(q);
        for (const c of kids.get(q) ?? []) stack.push(c);
      }
      /* EXACTLY ONE, or no answer. A pane's pty has one `claude` beneath it, so two means the
         root given was not a pty but a shared ancestor — the App itself, or launchd, under
         which every session lives. Answering with the first would be the same guess this
         function exists to eliminate, just made deeper in the tree. */
      if (found.length === 1) out[root] = found[0];
    }
  } catch { /* ps unavailable — callers fall back to the name, ambiguity and all */ }
  return out;
}

// ── quota (statusline cache) ────────────────────────────────────────────────

export interface RateLimit { fiveHourPct: number; sevenDayPct: number; fiveHourResetsAt: number; sevenDayResetsAt: number; }

export function rateLimit(): RateLimit | undefined {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(claudeConfigDir(), 'rate-limit-cache.json'), 'utf8'));
    return {
      fiveHourPct: Number(d.five_hour_pct) || 0,
      sevenDayPct: Number(d.seven_day_pct) || 0,
      fiveHourResetsAt: Number(d.five_hour_resets_at) || 0,
      sevenDayResetsAt: Number(d.seven_day_resets_at) || 0,
    };
  } catch { return undefined; }
}

// ── daily note + nudge (ported incl. the 0.1.7 today-cap fix) ───────────────

function todayLocalIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function latestDailyNote(): string | undefined {
  const v = vaultRoot();
  if (!v) return undefined;
  const cal = path.join(v, '01 - calendar');
  const today = todayLocalIso();
  try {
    const months = fs.readdirSync(cal).filter((d) => /^\d{4}-\d{2}$/.test(d)).sort();
    for (const mo of months.reverse()) {
      if (mo > today.slice(0, 7)) continue;
      const files = fs.readdirSync(path.join(cal, mo))
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f) && f.slice(0, 10) <= today)
        .sort();
      if (files.length) return path.join(cal, mo, files[files.length - 1]);
    }
  } catch { /* ignore */ }
  return undefined;
}

/**
 * Whether a daily note is closed: it carries the `## Close of Day` heading /aios:close-day writes. The same
 * line /aios:today's precondition greps for (`^## Close of Day`), so the nudge and the morning guard cannot
 * disagree about one note. Only the heading counts: a task or a tip that mentions closing the day is not it.
 */
export function isDayClosed(md: string): boolean {
  return /(?:^|\n)## Close of Day/.test(md);   // a line starts after \n only, as it does for grep
}

export interface Nudge { kind: string; icon: string; label: string; command?: string; cmdLabel?: string; }

function suggestedRitual(md: string): { command: string; short: string; desc: string } | null {
  for (const line of md.split(/\r?\n/)) {
    if (!/^\s*>?\s*💡/.test(line)) continue;
    if (/~~|✅/.test(line)) continue;
    const m = line.match(/`(\/[^`]+)`/);
    if (!m) continue;
    const command = m[1].trim();
    if (/close-?day|close-?session/i.test(command)) continue;
    const short = nudgeShort(command);   // keeps an agent's name: "Run /agent explainer", never "Run /agent"
    let desc = '';
    for (const im of line.matchAll(/_([^_]+)_/g)) {
      const cand = im[1].trim();
      if (/^\(?\s*suggested\s*\)?$/i.test(cand)) continue;
      desc = cand;
      break;
    }
    return { command, short, desc };
  }
  return null;
}

function isoWeek(d: Date): { year: number; week: number } {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  date.setUTCDate(date.getUTCDate() + 3 - ((date.getUTCDay() + 6) % 7));
  const week1 = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((date.getTime() - week1.getTime()) / 86400000 - 3 + ((week1.getUTCDay() + 6) % 7)) / 7);
  return { year: date.getUTCFullYear(), week };
}

function weeklyPlanExists(): boolean {
  const v = vaultRoot();
  if (!v) return false;
  const { year, week } = isoWeek(new Date());
  const name = `${year}-W${String(week).padStart(2, '0')}-plan.md`;
  const cal = path.join(v, '01 - calendar');
  try {
    for (const mo of fs.readdirSync(cal).filter((d) => /^\d{4}-\d{2}$/.test(d))) {
      if (fs.existsSync(path.join(cal, mo, name))) return true;
    }
  } catch { /* ignore */ }
  return false;
}

export function nudgeState(hour: number, weekday: number, runningCount: number): Nudge | null {
  const note = latestDailyNote();
  const isToday = !!note && path.basename(note, '.md') === todayLocalIso();
  const plan: Nudge = { kind: 'plan', icon: '☀️', label: t('nudge.plan'), command: '/aios:today' };
  if (!isToday) return plan;
  let md = '';
  try { md = fs.readFileSync(note as string, 'utf8'); } catch { return null; }
  const isClosed = isDayClosed(md);
  /* A note that exists is not a planned day: a /close-session block, a close-day or Glass's
     harvested post-its each create it. core/asksToPlan decides, the same rule as Glass's. */
  if (asksToPlan(md, hour, isClosed)) return plan;
  if (hour >= 17 && !isClosed) {
    /* NOT ALWAYS CLOSE-DAY. This branch owned every evening hour, so from 17:00 until the day
       was closed the whisper said the same sentence — and a nudge that never varies stops being
       read at all, which is the one failure mode a nudge cannot survive. Operator-reported.
       The note itself knows better: `suggestedRitual` reads what today actually still wants, so
       offer that first and keep close-day as what it really is — the last thing, once nothing
       more specific is outstanding, and not before the evening is genuinely under way. */
    const r = suggestedRitual(md);
    if (r && hour < 20) {
      const label = r.desc ? r.desc.charAt(0).toUpperCase() + r.desc.slice(1) : '';
      return { kind: 'plan', icon: '💡', cmdLabel: t('nudge.runCmd', { short: r.short }), label, command: r.command };
    }
    return { kind: 'close', icon: '🌙', label: t('nudge.closeDay'), command: '/aios:close-day' };
  }
  if ((weekday === 1 || weekday === 2) && hour >= 6 && hour < 17 && !weeklyPlanExists()) {
    const r = suggestedRitual(md);
    // command-frontmatter desc stays as authored (vault content); the static fallback is localized
    const desc = r && r.short.split(' ')[0] === '7plan' && r.desc ? r.desc.charAt(0).toUpperCase() + r.desc.slice(1) : t(weekday === 1 ? 'nudge.planWeekMon' : 'nudge.planWeekTue');
    return { kind: 'week', icon: '🗓️', cmdLabel: t('nudge.runCmd', { short: '7plan' }), label: desc, command: '/aios:7plan' };
  }
  if (hour < 12) {
    const r = suggestedRitual(md);
    if (r) {
      const label = r.desc ? r.desc.charAt(0).toUpperCase() + r.desc.slice(1) : '';
      return { kind: 'plan', icon: '💡', cmdLabel: t('nudge.runCmd', { short: r.short }), label, command: r.command };
    }
  }
  /* From mid-afternoon only: closing sessions is an end-of-work act, and a nudge shown at 10am whenever anything runs
     is one the operator learns to ignore (operator, 0.17). */
  if (hour >= 15 && hour < 17 && runningCount > 0) {
    return { kind: 'sessions', icon: '💬', label: t('nudge.sessions'), command: '/aios:close-session' };
  }
  return null;
}

// ── learnings / outputs / reports ───────────────────────────────────────────

export interface Learning { title: string; date: string; source: string; file: string; line: number; }

const SOURCES = [
  { file: 'session-insights.md', label: 'noticed' },
  { file: 'growth.md', label: 'growth' },
  { file: 'antifragile.md', label: 'rule' },
];

export function observedDirPath(): string | undefined {
  const v = vaultRoot();
  return v ? path.join(v, '00 - notes', 'context', 'observed') : undefined;
}

export function recentLearnings(limit = 4): Learning[] {
  const dir = observedDirPath();
  if (!dir) return [];
  const out: Learning[] = [];
  for (const s of SOURCES) {
    const fpath = path.join(dir, s.file);
    let md: string;
    try { md = fs.readFileSync(fpath, 'utf8'); } catch { continue; }
    md.split(/\r?\n/).forEach((line, idx) => {
      const m = line.match(/^###\s+(.+)$/);
      if (!m) return;
      const dates = m[1].match(/20\d\d-\d\d-\d\d/g);
      if (!dates) return;
      const date = dates.slice().sort()[dates.length - 1];
      const title = m[1].replace(/^\d+\.\s*/, '').replace(/\s*\((?:new[^)]*|[^)]*20\d\d[^)]*)\)\s*$/i, '').replace(/[#*_`]/g, '').trim();
      if (title) out.push({ title: title.slice(0, 96), date, source: s.label, file: fpath, line: idx });
    });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, limit);
}

export interface OutputFile { name: string; group: string; path: string; mtime: number; }

export function recentOutputs(limit = 6): OutputFile[] {
  const v = vaultRoot();
  if (!v) return [];
  const root = path.join(v, '03 - export');
  const out: OutputFile[] = [];
  const walk = (dir: string, group: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === '_index.md') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 2) walk(p, group || e.name, depth + 1); continue; }
      let m = 0;
      try { m = fs.statSync(p).mtimeMs; } catch { /* ignore */ }
      if (m > 0) out.push({ name: e.name, group: group || 'export', path: p, mtime: m });
    }
  };
  walk(root, '', 0);
  return out.sort((a, b) => b.mtime - a.mtime).slice(0, limit).sort((a, b) => b.name.localeCompare(a.name));
}

export interface ReportFile { name: string; path: string; }

export function recentReports(limit = 5): ReportFile[] {
  const v = vaultRoot();
  if (!v) return [];
  const dir = path.join(v, '03 - export', 'reports');
  const out: { name: string; path: string; mtime: number }[] = [];
  const walk = (d: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === '_index.md') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 1) walk(p, depth + 1); continue; }
      let m = 0;
      try { m = fs.statSync(p).mtimeMs; } catch { /* ignore */ }
      out.push({ name: e.name, path: p, mtime: m });
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => b.mtime - a.mtime).slice(0, limit).sort((a, b) => b.name.localeCompare(a.name)).map((o) => ({ name: o.name, path: o.path }));
}

// ── go-with-agents parsing (Glass-parity: pure, list-item guarded) ──────────
//
// Ported from aios-glass `src/tasks/agentParse.ts`. This copy is now held to the framework's
// rule by its shared cases file (see parseAgentSection); Glass still carries the older text
// until the parser moves into the surfaces' shared package. Both the bubble
// and the picker (both listAgentSuggestions) derive from this
// ONE parser, so they can no longer disagree, and both inherit the two guards the
// desktop was missing: the list-item guard (a routed task is always a `- `/`* `
// line — so the section's prose count-header/footer no longer over-count just for
// mentioning a backticked `/command`) and cross-section done-matching (a
// suggestion whose canonical task is checked/struck elsewhere drops out).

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
 * The rule is the framework's, and `src/test/fixtures/agents-can-handle.cases.json` (a copy of
 * the framework's cases file) is what holds this to it. A line's ROUTE is what follows its first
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

/** Today's note, or undefined. The badge, the picker, the card (#221) and the stamp all read this one: an older note's tasks are
 *  not today's, and with no note for today there is nothing to hand out. */
function todaysNote(): string | undefined {
  const n = latestDailyNote();
  return n && path.basename(n) === `${todayLocalIso()}.md` ? n : undefined;
}

/** Stamp a dispatched suggestion in today's note. False when its line is not open there. */
export function stampAgentSuggestion(raw: string): boolean {
  const note = todaysNote();
  if (!note) return false;
  try {
    const next = stampAgentLine(fs.readFileSync(note, 'utf8'), String(raw ?? ''));
    if (next === null) return false;
    fs.writeFileSync(note, next);
    return true;
  } catch { return false; }
}

// ── glass state (.glass/state.json — the App-owned glass-UI namespace) ──────
// Roams via git with the vault, shared with the Glass extension.

function glassState(): Record<string, unknown> {
  const r = frameworkRoot();
  if (!r) return {};
  try {
    const st = JSON.parse(fs.readFileSync(path.join(r, '.glass', 'state.json'), 'utf8'));
    return st && typeof st === 'object' ? st : {};
  } catch { return {}; }
}

function setGlassState(key: string, value: unknown): void {
  const r = frameworkRoot();
  if (!r) return;
  const p = path.join(r, '.glass', 'state.json');
  const cur = glassState();
  cur[key] = value;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 2) + '\n');
  fs.renameSync(tmp, p);
}

// ── session post-its (Glass parity — .glass/state.json → sessionNotes, keyed by
//    session name; roams with the vault, shared with the Glass extension). The
//    human jots "what did I want to do here next" on a live session. ──
export interface SessionNote { t: string; ts: number; }
function notesMap(): Record<string, unknown> {
  const raw = glassState().sessionNotes;
  return raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : {};
}
export function sessionNotes(name: string): SessionNote[] {
  const arr = notesMap()[name];
  if (!Array.isArray(arr)) return [];
  return arr
    .map((n) => (typeof n === 'string'
      ? { t: n, ts: 0 }
      : (n && typeof n === 'object'
        ? { t: String((n as { t?: unknown }).t ?? ''), ts: Number((n as { ts?: unknown }).ts ?? 0) }
        : { t: '', ts: 0 })))
    .filter((x) => x.t.trim().length > 0);
}
/**
 * Rename the PRIMARY session in USER.md's `## Identity` table (the first data row's
 * backticked Name cell) — the same cell primaryName() reads, so the setting and the
 * reader can never disagree. Everything downstream (the Launch button, runInPrimary,
 * close-all's spare-the-primary rule, the panel greeting) resolves through
 * primaryName(), so this one edit moves them all. Only the name cell is touched; the
 * row's Role/Greeting prose is preserved.
 */
export function setPrimaryName(name: string): { ok: boolean; name: string } {
  const root = frameworkRoot();
  const clean = String(name || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  if (!root || !clean) return { ok: false, name: primaryName() };
  const p = path.join(root, 'USER.md');
  let lines: string[];
  try { lines = fs.readFileSync(p, 'utf8').split(/\r?\n/); } catch { return { ok: false, name: primaryName() }; }
  let inSection = false, done = false;
  for (let i = 0; i < lines.length && !done; i++) {
    const line = lines[i];
    if (/^##\s+Identity/.test(line)) { inSection = true; continue; }
    if (inSection && /^##\s/.test(line)) break;
    if (!inSection || !line.startsWith('|')) continue;
    const cells = line.split('|');
    const raw = (cells[1] ?? '').replace(/`/g, '').trim();
    if (!raw || raw === 'Name' || /^[ -]+$/.test(raw)) continue; // header + separator
    cells[1] = ` \`${clean}\` `;
    lines[i] = cells.join('|');
    done = true;
  }
  if (!done) return { ok: false, name: primaryName() };
  const tmp = p + '.tmp';
  try {
    fs.writeFileSync(tmp, lines.join('\n'));
    fs.renameSync(tmp, p);
  } catch { return { ok: false, name: primaryName() }; }
  return { ok: true, name: clean };
}

// ── Anthropic accounts (#32 — quota rotation, Glass launchAccountSwap parity) ──
// Glass over the framework: `claude-identity.sh` owns the list, who can take you (read through
// core/accounts.ts) and the swap. Never reimplement any of the three here.
export interface AnthropicAccount {
  email: string; label: string; note: string; state: string; current: boolean; canSwitch: boolean;
}
export interface AccountsAnswer { accounts: AnthropicAccount[]; error: string; }

function runIdentity(args: string[]): Promise<{ ok: boolean; out: string; message: string }> {
  const r = frameworkRoot();
  if (!r) return Promise.resolve({ ok: false, out: '', message: 'framework path not found' });
  /* The script runs under Git Bash on Windows, and the bare word `bash` can be WSL's, with
     another home and other credentials: a swap there would READ like it ran. Refuse by name. */
  const bash = resolveBash();
  if (!bash) return Promise.resolve({ ok: false, out: '', message: 'Git Bash not found. Install Git for Windows.' });
  const script = path.join(r, 'hooks', 'claude-identity', 'claude-identity.sh');
  return new Promise((res) => {
    execFile(bash, [script, ...args], { timeout: 20000, windowsHide: true }, (err, out, stderr) => {
      res(err ? { ok: false, out: '', message: String(stderr || err.message).trim().slice(0, 300) } : { ok: true, out: String(out), message: '' });
    });
  });
}

/* The last account answer, for the running card's swap button, which is drawn every 2 s and must
   never wait on the script. Asked again in the background once it is a minute old (Glass's cadence). */
const SWAP_CACHE_MAX_AGE_MS = 60_000;
let swapCache: { rows: AccountRow[]; rule: SwapRule | null; at: number } = { rows: [], rule: null, at: 0 };
let swapAsking = false;
/* When the script was last ASKED, answer or not: gating on the last good answer alone re-ran a failing
   script on every 2 s tick (review). */
let swapTriedAt = 0;

/** The swap button for the current usage, from the last answer; a stale answer asks for a new one. */
export function swapOfferNow(fiveHour: number, sevenDay: number): SwapOffer & { ruleKnown: boolean; accounts: number } {
  if (frameworkRoot() && !swapAsking && Date.now() - swapTriedAt > SWAP_CACHE_MAX_AGE_MS) {
    swapAsking = true;
    swapTriedAt = Date.now();
    void anthropicAccounts().catch(() => undefined).finally(() => { swapAsking = false; });
  }
  const { rows, rule } = swapCache;
  const o = swapOffer({ fiveHour, sevenDay, accounts: rows.length, rule, next: nextDestination(rows, claudeConfig().account || '') });
  return { ...o, ruleKnown: !!rule, accounts: rows.length };
}

/* The stored rotation setting (#430), from the same answer as the rows. null: the framework does not send it, and so has
   no `rotation` command to send it to either. */
let rotationCache: RotationSetting | null = null;
/* What Settings shows (#293): the setting, or why there is none. Follows rotationCache; a failed ask after a good one keeps
   the good one, as the cache does. */
let rotationView: RotationShown = { state: 'unread' };
/* Bumped by every write to the setting. An `--availability` answer started before a write is older than it and must not put
   the old numbers back into the caches (review: the swap button would then follow the old threshold for up to a minute). */
let rotationEpoch = 0;

/** The rotation setting in force, asked fresh, or why there is none (#293). */
export async function rotationSetting(): Promise<RotationShown> {
  await anthropicAccounts().catch(() => { if (!rotationCache) rotationView = { state: 'unread' }; });
  return rotationView;
}

/** Change the rotation setting through the framework's own command; the App writes nothing itself. */
export async function setRotation(change: RotationChange): Promise<{ ok: boolean; setting: RotationSetting | null; message: string }> {
  const built = rotationSetArgs(change, rotationCache);
  if ('error' in built) return { ok: false, setting: rotationCache, message: built.error };
  const ans = await runIdentity(['rotation', '--set', ...built.args]);
  /* The script's own words name files and paths: they go to the log, and the screen says only that it failed. */
  if (!ans.ok) { console.warn('[rotation] rotation --set failed:', ans.message); return { ok: false, setting: rotationCache, message: ans.message }; }
  const next = readRotationAnswer(ans.out);
  rotationEpoch++;
  if (next) { rotationCache = next; rotationView = next; }
  swapTriedAt = 0;   // the swap button follows the new numbers on the next tick, not in a minute
  return next ? { ok: true, setting: next, message: '' } : { ok: false, setting: rotationCache, message: 'unreadable answer' };
}

/** #357: what the limit rule reads, from the last account answer (anthropicAccounts refreshes it): the rows, the stored
 *  rotation setting's `enabled` (null when the framework does not send it) and the watcher's pause. */
export function rotationRuleNow(): { rows: AccountRow[]; enabled: boolean | null; pausedUntil: number | null } {
  return { rows: swapCache.rows, enabled: rotationCache ? rotationCache.enabled.value : null, pausedUntil: swapCache.rule ? swapCache.rule.pausedUntil : null };
}

export async function anthropicAccounts(): Promise<AccountsAnswer> {
  const r = frameworkRoot();
  if (!r) return { accounts: [], error: '' };
  const active = claudeConfig().account || '';
  let rows: AccountRow[] | null;
  let error = '';
  /* Checked by file and never by trying: an older script reads an unknown flag as an email to
     switch to, and captures the seat on the way. */
  if (fs.existsSync(path.join(r, 'hooks', 'claude-identity', '_accounts.py'))) {
    const epoch = rotationEpoch;
    const ans = await runIdentity(['switch', '--availability']);
    rows = ans.ok ? parseAvailability(ans.out) : null;
    /* A malformed list must be seen. It never falls back to USER.md, which may be older. */
    if (!rows) { error = ans.message || 'unreadable answer'; rows = []; if (!rotationCache) rotationView = { state: 'unread' }; }
    /* A failed ask keeps the last good answer for the running card: a hiccup must not hide the button. */
    else if (epoch === rotationEpoch) { swapCache = { rows, rule: readSwapRule(ans.out), at: Date.now() }; rotationCache = readRotationSetting(ans.out); rotationView = rotationShown(ans.out); }
  } else {
    try { rows = rowsFromUserMd(fs.readFileSync(path.join(r, 'USER.md'), 'utf8'), active); } catch { rows = []; }
    swapCache = { rows, rule: null, at: Date.now() };   // an older framework: no thresholds to read
    rotationCache = null;
    rotationView = { state: 'update' };
  }
  return {
    error,
    accounts: rows.map((row) => ({
      email: row.email, label: rowLabel(row), note: row.detail, state: row.state,
      current: !!active && row.email === active, canSwitch: canSwitchTo(row),
    })),
  };
}

export async function swapAccount(email: string): Promise<{ ok: boolean; message: string }> {
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return { ok: false, message: 'invalid email' };
  const { accounts, error } = await anthropicAccounts();
  if (error) return { ok: false, message: error };
  const acct = accounts.find((a) => a.email === email);
  if (!acct) return { ok: false, message: 'not a listed account' }; // never pass arbitrary input to the script
  if (!acct.canSwitch && !acct.current) return { ok: false, message: acct.note || acct.state };
  const ans = await runIdentity(['switch', email]);
  /* The cached answer names the old seat as active, so the card would read "no account available" until
     the next ask: ask on the next tick instead. */
  if (ans.ok) swapTriedAt = 0;
  return ans.ok ? { ok: true, message: email } : { ok: false, message: ans.message };
}

/** Per-session note counts — the Running card shows a persistent badge (Glass parity). */
export function sessionNoteCounts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of Object.keys(notesMap())) { const n = sessionNotes(name).length; if (n) out[name] = n; }
  return out;
}
export function addSessionNote(name: string, note: string): SessionNote[] {
  const text = (note || '').trim();
  if (!name || !text) return sessionNotes(name);
  const map = notesMap();
  const arr = Array.isArray(map[name]) ? (map[name] as unknown[]).slice() : [];
  arr.push({ t: text, ts: Date.now() });
  map[name] = arr;
  setGlassState('sessionNotes', map);
  return sessionNotes(name);
}
export function deleteSessionNote(name: string, index: number): SessionNote[] {
  const map = notesMap();
  const arr = Array.isArray(map[name]) ? (map[name] as unknown[]).slice() : [];
  if (Number.isInteger(index) && index >= 0 && index < arr.length) {
    arr.splice(index, 1);
    if (arr.length) map[name] = arr; else delete map[name];
    setGlassState('sessionNotes', map);
  }
  return sessionNotes(name);
}

// ── explorer sort prefs (shared shape with Glass via src/core/sort) ──

/** The persisted per-folder sort map (`.glass/state.json` → `filesFolderSort`). */
export function folderSorts(): FolderSortMap {
  const raw = glassState()[FOLDER_SORT_KEY];
  return raw && typeof raw === 'object' ? (raw as FolderSortMap) : {};
}

/** The global default sort — folders without a per-folder override follow it. */
export function masterSort(): SortMode {
  return normalizeSortMode(glassState()[MASTER_SORT_KEY]);
}

/** Per-folder override at ANY depth (closest-ancestor wins in the renderer). */
export function setFolderSortPref(folder: string, mode: unknown): { master: SortMode; overrides: FolderSortMap } {
  setGlassState(FOLDER_SORT_KEY, setFolderSort(folderSorts(), folder, normalizeSortMode(mode)));
  return { master: masterSort(), overrides: folderSorts() };
}

/** The master default: set it AND clear every per-folder override — "make them
 *  all sort this way" (Glass setMaster contract). */
export function setMasterSortPref(mode: unknown): { master: SortMode; overrides: FolderSortMap } {
  setGlassState(MASTER_SORT_KEY, normalizeSortMode(mode));
  setGlassState(FOLDER_SORT_KEY, {});
  return { master: masterSort(), overrides: folderSorts() };
}

// ── frequent tasks count ────────────────────────────────────────────────────

/** The Home badge: how many tasks the picker shows. One list, frequentTasks(): the badge once
 *  counted a list of 16 (Glass's defaults) above a picker of 8, so a fresh vault said 16. */
export function frequentTaskCount(): number {
  return frequentTasks().length;
}

// ── companies / collab / framework status ───────────────────────────────────

export interface Company { name: string; substrate: string; source: string; lastSync: string; }

export function readCompanies(): Company[] {
  const root = frameworkRoot();
  if (!root) return [];
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'USER.md'), 'utf8'); } catch { return []; }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Companies \(mounted\)/.test(l));
  if (start < 0) return [];
  const out: Company[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s/.test(line)) break;
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((s) => s.trim().replace(/^`|`$/g, '').trim());
    if (cells.length < 5) continue;
    const [company, substrate, source, , lastSync] = cells;
    if (!company || company.toLowerCase() === 'company' || /^-+$/.test(company)) continue;
    out.push({ name: company, substrate, source, lastSync });
  }
  return out;
}

export interface CollabSpace { name: string; filePath: string; }

export function readCollabSpaces(): CollabSpace[] {
  const v = vaultRoot();
  if (!v) return [];
  const dir = path.join(v, '00 - notes', 'projects');
  let entries: string[] = [];
  try { entries = fs.readdirSync(dir); } catch { return []; }
  return entries
    .filter((f) => f.startsWith('space-') && f.endsWith('.md'))
    .map((f) => ({ name: f.replace(/^space-/, '').replace(/\.md$/, ''), filePath: path.join(dir, f) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface FrameworkStatus { repo: string; hash: string; synced: string; ref: string; }

export function readFrameworkStatus(): FrameworkStatus | undefined {
  const root = frameworkRoot();
  if (!root) return undefined;
  let text = '';
  try { text = fs.readFileSync(path.join(root, '.aios-update'), 'utf8'); } catch { return undefined; }
  const kv: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([a-z]+)=(.*)$/i);
    if (m) kv[m[1]] = m[2].trim();
  }
  return { repo: kv.repo ?? '', hash: kv.hash ?? '', synced: kv.synced ?? '', ref: kv.ref ?? '' };
}

/* THE GIT BINARY, resolved once and remembered. A packaged app's PATH finds the Xcode shim,
   which exists and fails until its licence is accepted — see core/gitResolve.ts. Memoised
   because this runs on every explorer refresh, not just at boot. */
let GIT_BIN: string | undefined;
export function gitBin(): string {
  if (GIT_BIN) return GIT_BIN;
  let pathHit: string | undefined;
  try {
    pathHit = execFileSync(process.platform === 'win32' ? windowsWhere(process.env) : 'which', ['git'],
      { encoding: 'utf8', windowsHide: true, timeout: 3000 }).split('\n')[0].trim() || undefined;
  } catch { /* nothing on PATH */ }
  GIT_BIN = pickGit({
    platform: process.platform,
    pathHit,
    works: (p) => {
      try { execFileSync(p, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }); return true; }
      catch { return false; }
    },
  });
  return GIT_BIN;
}

/** Is there anything to compare against? A tracker with a repo and a commit-shaped hash. When
 *  this is true, an `unknown` from checkForUpdates means the NETWORK check failed — the one kind
 *  of unknown that a retry can fix. One rule, used by the check and by its retry, so the two can
 *  never disagree about which unknowns are worth another attempt. */
export function frameworkCheckable(status: { repo?: string; hash?: string } | null | undefined): boolean {
  return !!status && !!status.repo && !!status.hash && /^[0-9a-f]{7,40}$/i.test(status.hash);
}

/** How long to wait before retrying a failed check: 5s, 10s, 20s… capped at the regular poll.
 *  Starts short because the commonest failure is a network that has only just come back. */
export function updateRetryDelay(failures: number, capMs: number): number {
  const n = Math.max(1, Math.floor(failures));
  return Math.min(5_000 * 2 ** (n - 1), capMs);
}

/* TESTING (canonical freshness-probe.sh, release/2026-10-11): the vault is on a non-default branch,
   ahead of main — never offer or run an update for it. The branch of the last check is kept here
   so the status post can name it. */
let lastTestingBranch = '';
export function testingBranch(): string { return lastTestingBranch; }

/** How long the framework check may take before it counts as "no answer". Over HTTPS,
 *  `git ls-remote` makes two round trips (the ref advertisement, then `ls-refs`). When GitHub's
 *  git endpoint is slow but working, each one has been measured at about 5 s, so a successful
 *  check took 9-10 s. The old 8 s limit killed every one of them, and the pill sat on
 *  "retrying…" on a vault that was up to date (issue #132). The check runs in the background
 *  and never blocks the UI, so waiting longer costs nothing visible; a real failure is still
 *  reported, only later. */
export const FRAMEWORK_CHECK_TIMEOUT_MS = 20_000;

/** The framework remote's tags as of the last successful check, or null before one has answered. */
let lastRemoteTags: Set<string> | null = null;
export function frameworkTagPublished(tag: string): boolean | null { return lastRemoteTags ? lastRemoteTags.has(tag) : null; }

export function checkForUpdates(): Promise<'up-to-date' | 'available' | 'unknown' | 'testing'> {
  const status = readFrameworkStatus();
  if (!status || !status.repo || !status.hash) return Promise.resolve('unknown');
  /* The hash must LOOK like a commit before it is compared. A freshly written tracker can carry
     a placeholder (`hash=initial`) until the first real sync fills it in, and
     `remote.startsWith('initial')` is false — which reported "update available" on a vault that
     had just synced, then silently corrected itself when the real sha landed. Observed exactly
     that. An unusable hash means "cannot tell", not "you are behind": a false alarm that
     resolves on its own teaches the operator to ignore the pill. */
  if (!frameworkCheckable(status)) return Promise.resolve('unknown');   // the SAME rule the retry uses
  return new Promise((resolve) => {
    // SSH remotes need an agent the GUI process may not have — public repo, use https
    const url = status.repo.replace(/^git@github\.com:/, 'https://github.com/');
    /* Every branch head, not just HEAD: a vault on a release branch is AHEAD of main, and
       comparing it with HEAD alone read it as "update available" — an offer that would pull it back
       to main. `--symref` names the default branch. The decision is shared core (core/freshness). */
    execFile(gitBin(), ['ls-remote', '--symref', url], { windowsHide: true, timeout: FRAMEWORK_CHECK_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve('unknown');
      lastRemoteTags = remoteTags(stdout);   // #259: has the framework release this App pairs with been published?
      const f = freshness({ hash: status.hash, ref: status.ref }, parseLsRemote(stdout));
      lastTestingBranch = f.state === 'testing' ? f.branch : '';
      resolve(f.state);
    });
  });
}

// ── calendar grid (ported verbatim semantics) ───────────────────────────────

export interface DayCell { date: string | null; day: number | null; hasNote: boolean; isToday: boolean; }
/** `weekNums` — ISO 8601 week number per week row (parallel to `weeks`). */
export interface MonthData { year: number; month: number; label: string; weekdays: string[]; weeks: DayCell[][]; weekNums: number[]; }

export function getMonthData(year: number, month: number): MonthData {
  const v = vaultRoot();
  const notes = new Set<string>();
  if (v) {
    try {
      const dir = path.join(v, '01 - calendar', `${year}-${String(month).padStart(2, '0')}`);
      for (const f of fs.readdirSync(dir)) {
        const m = f.match(/^(\d{4}-\d{2}-\d{2})\.md$/);
        if (m) notes.add(m[1]);
      }
    } catch { /* month dir may not exist */ }
  }
  const today = todayLocalIso();
  const daysInMonth = new Date(year, month, 0).getDate();
  const lead = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const cells: DayCell[] = [];
  for (let i = 0; i < lead; i++) cells.push({ date: null, day: null, hasNote: false, isToday: false });
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({ date: iso, day: d, hasNote: notes.has(iso), isToday: iso === today });
  }
  while (cells.length % 7 !== 0) cells.push({ date: null, day: null, hasNote: false, isToday: false });
  const weeks: DayCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  // ISO week number per row — reuse the same isoWeek the weekly-plan nudge uses
  const weekNums = weeks.map((w) => {
    const c = w.find((x) => x.date);
    if (!c || !c.date) return 0;
    const [y2, m2, d2] = c.date.split('-').map(Number);
    return isoWeek(new Date(y2, m2 - 1, d2)).week;
  });
  const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => t('weekday.' + d));
  return { year, month, label: `${t('month.' + month)} ${year}`, weekdays, weeks, weekNums };
}

export function dailyNotePath(iso: string): string | undefined {
  const v = vaultRoot();
  if (!v) return undefined;
  return path.join(v, '01 - calendar', iso.slice(0, 7), `${iso}.md`);
}

// ── shell settings (.glass/shell.json — synced beside state.json) ───────────

/** How Claude sessions are shown: the conversation as chat, or the raw terminal. ONE choice for every session. */
export type ClaudeView = 'chat' | 'terminal';

/**
 * The stored `claudeView`, with the old `chatViewDefault` folded in.
 *
 * Why the migration exists: before this setting, "open Claude sessions as chat" was a checkbox
 * (`chatViewDefault`) next to a per-tab switch. The switch is gone and the choice is now a selector
 * that also moves the sessions already open, so an operator who had ticked the box must still land
 * in chat, and everyone else on the terminal they know. Rules, in order:
 *   1. a stored 'chat' or 'terminal' wins (the operator chose it with the new control);
 *   2. otherwise the old key decides, and only a literal `true` means chat. A hand-edit, an older
 *      file or a missing key lands on the terminal, exactly as the checkbox did when unticked.
 * The old key is never rewritten or deleted here: the first save of `claudeView` supersedes it,
 * and a downgrade to an older app still finds the value it knows.
 */
export function normalizeClaudeView(raw: { claudeView?: unknown; chatViewDefault?: unknown }, fresh = false): ClaudeView {
  if (raw.claudeView === 'chat' || raw.claudeView === 'terminal') return raw.claudeView;
  if (raw.chatViewDefault === true) return 'chat';
  /* A newcomer (no settings file yet) starts in chat (0.14.0, operator's call); an operator with settings keeps the terminal
     they have been using until they switch. Claude Code's own first run (login, theme) still shows in the terminal: the
     renderer hands a pane to the terminal while those screens are up (chatSkinFirstRun). */
  return fresh ? 'chat' : 'terminal';
}

export interface ShellSettings { claudeCmd: string; showHints: boolean; showNudges: boolean; showMemory: boolean; theme: string; termFontSize: number; chatFontFamily: string; chatFontSize: number; chatStyle: 'bubbles' | 'plain'; oneTapAnswers: boolean; claudeView: ClaudeView; appFontSize: number; hiddenCards: string[]; showHidden: boolean; fileIcons: boolean; autoReveal: boolean; openExports: ExportOpenMode; showWeekNumbers: boolean; killBehavior: 'ask' | 'kill' | 'capture'; terminalMode: 'auto' | 'ask'; caffeinate: CaffeinateMode; lidAwake: LidMode; lidAsked: boolean; openNotesIn: 'rendered' | 'source'; tabSizing: 'scroll' | 'shrink'; ignorePaths: string[]; locale: LocalePref; attention: NotifyLevel; busFocus: 'stay' | 'follow'; menuBar: boolean; quickBarShortcut: string; chatBubble: string; }

/** Operator-defined names/globs the explorer hides AND git status ignores
 *  (no pending-commit bubble) — the desktop analog of VS Code's `files.exclude`
 *  that aios-glass reads. Seeded with the common scratch-folder convention. */
const DEFAULT_IGNORE_PATHS = ['_archive', '_workspaces'];

export function shellSettings(): ShellSettings {
  const r = frameworkRoot();
  let raw: Partial<ShellSettings> = {};
  /* No settings file in a REAL framework is a newcomer (normalizeClaudeView). No framework at all is not: such an App
     never had anywhere to keep a setting, so "fresh" would pin it to chat with no way back (review, 0.14.0). */
  let fresh = false;
  if (r) {
    try { raw = JSON.parse(fs.readFileSync(path.join(r, '.glass', 'shell.json'), 'utf8')); fresh = false; } catch { fresh = !fs.existsSync(path.join(r, '.glass', 'shell.json')); }
  }
  return {
    claudeCmd: typeof raw.claudeCmd === 'string' && raw.claudeCmd.trim() ? raw.claudeCmd.trim() : 'claude',
    showHints: raw.showHints !== false,
    showNudges: raw.showNudges !== false,
    /* How a session blocked on the operator reaches them outside the panel: off | badge |
       banner. Defaults to banner — the whole point of the counter is that you find out
       without looking, and an operator who prefers silence can say so. */
    attention: normalizeNotifyLevel(raw.attention),
    showMemory: raw.showMemory !== false,     // default on (Sessions card shows process-tree RAM)
    // what a command-bus spawn/send does to the screen: 'stay' (default) keeps the operator where
    // they are and marks the target tab; 'follow' is the old behaviour (switch to it)
    busFocus: raw.busFocus === 'follow' ? 'follow' : 'stay',
    /* Absent means FOLLOW THE SYSTEM, the way `locale: 'auto'` does. An exec on a
       light-everywhere Mac was greeted by a dark first frame and only relaxed on finding the
       sun button. A stored 'light'/'dark' is the operator's own pick and is kept as is. */
    theme: raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : 'system',
    termFontSize: Number(raw.termFontSize) || 12.5,
    // the chat view's own type: '' = inherit the app's font (so an operator who never opens Settings
    // gets the same face as the rest of the interface); the size clamp keeps a typo from making the
    // conversation unreadable or the composer overflow
    chatFontFamily: typeof raw.chatFontFamily === 'string' ? raw.chatFontFamily.trim().slice(0, 200) : '',
    chatFontSize: Math.min(28, Math.max(10, Number(raw.chatFontSize) || 14)),
    /* The operator's chat message colour: a palette id the renderer knows, 'coral' when unset or unknown. */
    chatBubble: typeof (raw as { chatBubble?: unknown }).chatBubble === 'string' && /^[a-z]{3,12}$/.test((raw as { chatBubble: string }).chatBubble) ? (raw as { chatBubble: string }).chatBubble : 'coral',
    chatStyle: (raw as { chatStyle?: unknown }).chatStyle === 'plain' ? 'plain' : 'bubbles',   // #356
    oneTapAnswers: (raw as { oneTapAnswers?: unknown }).oneTapAnswers !== false,   // #222: on unless switched off
    claudeView: normalizeClaudeView(raw, fresh),
    // interface scale, in the same "font size" language as the terminal's — 13 is 100%.
    // Applied as a real zoom factor (crisp text) rather than restyling every rule.
    appFontSize: Math.min(18, Math.max(10, Number(raw.appFontSize) || 13)),
    // pulse cards the operator switched off (ids: pDaily, pCal, …) — hidden, not deleted
    hiddenCards: Array.isArray(raw.hiddenCards) ? raw.hiddenCards.filter((x): x is string => typeof x === 'string') : [],
    showHidden: raw.showHidden === true,      // default off
    fileIcons: raw.fileIcons !== false,       // default on (enhanced)
    autoReveal: raw.autoReveal !== false,     // default on
    // what a NEW file in 03 - export/ does — open a tab, a quiet badge (default), or
    // nothing. A saved autoOpenExports:false stays off. See exportOpen.ts.
    openExports: exportOpenMode(raw),
    showWeekNumbers: raw.showWeekNumbers !== false, // default on (Glass parity)
    ignorePaths: Array.isArray(raw.ignorePaths)
      ? raw.ignorePaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
      : DEFAULT_IGNORE_PATHS,                 // absent → seed defaults; [] → operator cleared it
    locale: normalizeLocalePref(raw.locale),  // 'auto' (default) | 'en' | 'es' | 'pt-br' | 'el' | 'fr'
    killBehavior: raw.killBehavior === 'kill' || raw.killBehavior === 'capture' ? raw.killBehavior : 'ask', // Glass parity; default confirm
    terminalMode: raw.terminalMode === 'auto' ? 'auto' : 'ask', // #6: ask where to run (only when live sessions exist); auto = primary/new
    /* `auto` is the default and absent-means-default costs nothing here: the blocker dies
       with the app, so a fresh machine that never opens Settings gets the behaviour an operator
       would have chosen, and no state survives to be wrong later. Only the literal 'manual' opts
       out — anything else (a typo, a hand-edit, an older file) lands on auto rather than silently
       disabling the feature. */
    caffeinate: raw.caffeinate === 'manual' ? 'manual' : 'auto',
    /* Keep-awake with the lid closed (macOS). OFF unless the operator turns it on: unlike the
       blocker it needs a one-time administrator install, and a laptop that stays awake in a bag
       is a choice someone has to make, never a default. */
    lidAwake: lidModeOf((raw as { lidAwake?: unknown }).lidAwake),   // 'always' | 'plugged' | 'off' (0.15.0); an old boolean still reads
    lidAsked: (raw as { lidAsked?: unknown }).lidAsked === true,   // the one-time lid question was answered
    /* The menu-bar icon (macOS). ON unless the operator turned it off: it only reads what the panel already
       shows, and an operator who never opens Settings is exactly the one who benefits from seeing a waiting
       session without bringing the App forward. Only a literal `false` opts out. */
    menuBar: raw.menuBar !== false,
    /* The quick bar's global shortcut (docs/rfcs/menu-bar.md § 3.4). OFF until the operator picks one: a global
       shortcut takes its keys from every other app, and ⇧⌘A is already Slack's *All unreads* and Finder's
       *Applications*. Inside the App, the Ask panel has the same destinations, and ⇧⌘A stays *Launch agent*. */
    quickBarShortcut: typeof raw.quickBarShortcut === 'string' ? raw.quickBarShortcut.trim() : '',
    tabSizing: raw.tabSizing === 'shrink' ? 'shrink' : 'scroll', // 0.17.1: tabs as wide as their names and the strip scrolls (default, as before 0.17), or Chrome-style shrinking
    openNotesIn: raw.openNotesIn === 'source' ? 'source' : 'rendered', // Glass "Open files in": rendered preview (default) or raw source
  };
}

// ── ignore matching (explorer hide + git-status skip; Glass files.exclude parity) ──

/** Compile ignore patterns (basename globs: `_archive`, `*.tmp`, `**​/x`) to matchers. */
function ignoreMatchers(patterns: string[]): RegExp[] {
  const res: RegExp[] = [];
  for (const raw of patterns) {
    let g = raw.trim().replace(/^(\*\*\/)+/, '').replace(/\/+$/, '');
    if (g.includes('/')) g = g.split('/').pop() || g; // approximate path globs by basename
    if (!g) continue;
    const src = '^' + [...g].map((c) => (c === '*' ? '[^/]*' : c === '?' ? '.' : '.+^${}()|[]\\'.includes(c) ? '\\' + c : c)).join('') + '$';
    try { res.push(new RegExp(src)); } catch { /* skip an unparseable glob */ }
  }
  return res;
}

/** True if an entry name matches any operator ignore pattern (explorer hide). */
export function isIgnoredName(name: string): boolean {
  return ignoreMatchers(shellSettings().ignorePaths).some((re) => re.test(name));
}

// The OS display language, captured once at boot from Electron's `app.getLocale()`
// (only the main process can read it). `auto` resolves against this.
let _systemLocale: Locale = 'en';

/** Record the OS display language. Call once at activation, before applyLocale(). */
export function setSystemLocale(tag: string | undefined): Locale {
  _systemLocale = normalizeLocale(tag);
  return _systemLocale;
}

/** The concrete locale the UI should render in — resolves `auto` to the OS language. */
export function resolvedLocale(): Locale {
  const pref = shellSettings().locale;
  return pref === 'auto' ? _systemLocale : pref;
}

/** Load the resolved UI locale into the i18n module. Call on boot + on change. */
export function applyLocale(): Locale {
  return setLocale(resolvedLocale());
}

/**
 * Claude's language, as the operator chose it in Settings (core/claudeLanguage.ts). `local` is the vault's own value,
 * the one the App writes and every session launched from the vault reads first; `elsewhere` is a value in Claude's
 * project or user settings, which applies when there is no local one. Never throws.
 */
export function getClaudeLanguage(): { local: string | null; elsewhere: string | null; suggest: { value: string | null } | null } {
  try {
    const [global, , project, local] = claudeStores();
    const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const l = s(local.language), e = s(project.language) ?? s(global.language);
    /* What matching the App's CURRENT language would write: the renderer shows it only right after the operator changed
       the App's language, as a question. */
    const sg = claudeLanguageSuggestion(resolvedLocale(), l ?? e);
    /* Back to "the language you write in" cannot be done from here when the value lives in Claude's own settings: no
       question the App cannot carry out (review). */
    return { local: l, elsewhere: e, suggest: sg && sg.value === null && !l ? null : sg };
  } catch { return { local: null, elsewhere: null, suggest: null }; }
}
/** Write the operator's choice: a language from the list, or null to remove the key (Claude then answers in the language
 *  they write in). Only ever on their pick; nothing calls it on boot or when the App's language changes. False when the
 *  value is not a choice, there is no vault, or the settings file does not parse (it is then left as it was). */
export function setClaudeLanguage(v: unknown): boolean {
  const choice = claudeLanguageChoice(v);
  if (choice === undefined) return false;
  try {
    return writeClaudeLocalSettings((j) => { if (choice === null) delete j.language; else j.language = choice; });
  } catch { return false; }
}

export function setShellSetting(key: string, value: unknown): void {
  const r = frameworkRoot();
  if (!r) return;
  const p = path.join(r, '.glass', 'shell.json');
  let cur: Record<string, unknown> = {};
  try { cur = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* fresh */ }
  cur[key] = value;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 2) + '\n');
  fs.renameSync(tmp, p);
}

// ── the doctor: repairable environment checks (setup wizard + Health card) ──
//
// Every check answers "is this wired?" with pass / warn / fail, and — when it
// knows how — carries a repair. The loop is honest by construction: run the
// check → run the fix → RE-RUN THE SAME CHECK to prove it (repairCheck below).
// Two repair grades:
//   • canRepair: true  → the doctor runs a headless, idempotent script itself
//                        (repairCheck), then re-runs the check as proof.
//   • repairCmd        → the fix needs the operator (login, tokens, interview);
//                        the renderer opens it in a VISIBLE terminal, then
//                        re-checks when that terminal exits. Never silent.
// `fail` = the AIOS can't run at all (CLI, framework, account). `warn` =
// degraded (skills, spawn wrapper, MCP, identity, gh) — amber, not red.

export interface CheckResult {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  /** One-line current state (version found, account email, count, …). */
  message: string;
  /** What the fix will run — shown as a tooltip so the operator sees everything. */
  repairHint?: string;
  /** Overrides the fix button label when the remedy is not what the button usually says. */
  repairLabel?: string;
  /** Operator-in-the-loop fix: a command the renderer opens in a visible terminal. */
  repairCmd?: string;
  /** True → repairCheck(id) can run the headless repair + prove it. */
  canRepair: boolean;
  /**
   * Set when this check's own remedy was WITHHELD because it would invoke a tool that is itself
   * missing (see setupChecks). Names that tool. A row carrying it has no runnable action by
   * design — fix what it names first.
   */
  blockedBy?: string;
}

interface DoctorCheck {
  id: string;
  severity: 'fail' | 'warn';
  run(): Promise<CheckResult>;
  /** Headless, idempotent repair (only when canRepair is true in run()'s result). */
  repair?: () => Promise<void>;
}

/** Run a snippet through a login zsh (PATH as the operator's shell sees it). */
/**
 * Single-quote a path for a shell command.
 *
 * Found by auditing for siblings of the app.asar bug — the same family: a string that looks
 * correct until a real shell touches it. `bash ${script}` is fine for every path on the machine
 * that wrote it and breaks the moment a framework lives at "/Users/Jane Doe/aios" or under a
 * Drive mount, which is exactly the newcomer we are building for. Single quotes, not
 * JSON.stringify: double quotes still expand `$`, so a path containing one would be rewritten by
 * the shell rather than read.
 */
function shq(p: string): string {
  return quoteFor(String(p), 'posix');
}

/**
 * The same job for PowerShell, which is NOT the same idiom — and reaching for shq here produces
 * a string that looks quoted and is not.
 *
 * PowerShell's escape character is the BACKTICK, not the backslash, so shq's POSIX `'\''` dance
 * emits a literal backslash and leaves the quote unbalanced: an operator named O'Brien, with a
 * framework under C:\Users\O'Brien\aios, gets an invocation that cannot parse. In PowerShell a
 * single quote is escaped by DOUBLING it, and inside single quotes nothing else expands at all —
 * which is the second thing this has to guarantee. Double quotes would leave `$` live, and these
 * strings include LOCALIZED text: a translation containing a `$` would be silently rewritten as
 * a variable (usually to empty) before the operator ever saw it.
 *
 * Single-quoted and doubled is the only form that is inert in both dimensions.
 *
 * DOUBLED FOR FIVE CHARACTERS, not one: PowerShell also ends a single-quoted string at the
 * typographic quotes U+2018 to U+201B. The French verdict reads "QUELQUE CHOSE N’A PAS ABOUTI",
 * and with `'` alone doubled done.ps1 stopped at that ’ with a ParserError (aios-app#253). The
 * rule is core/spawnShell's quoteFor, the one Glass types with too.
 */
function psq(s: string): string {
  return quoteFor(String(s), 'powershell');
}

/**
 * The POSIX shell every probe runs through. zsh on macOS, exactly as before — it is the system
 * default and always present there. On Linux zsh is an optional package most machines never
 * install, and a hardcoded `/bin/zsh` made execFile fail with ENOENT, which every probe reads as
 * "not found": git, node, gh, the Claude version and the spawn wrapper all reported missing on a
 * machine where the terminal beside them had every one of them (measured on Ubuntu 24.04 without
 * zsh: Setup showed "Git not found" while `node is already installed` scrolled past below it).
 * The operator's own $SHELL wins when it speaks POSIX (bash or zsh); fish and friends cannot run
 * these snippets, so they fall through to the same candidates main.ts uses for the terminal.
 */
export function probeShell(platform: string = process.platform, envShell: string | undefined = process.env.SHELL,
  exists: (p: string) => boolean = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }): string {
  if (platform === 'darwin') return '/bin/zsh';
  if (envShell && /\/(bash|zsh)$/.test(envShell) && exists(envShell)) return envShell;
  for (const c of ['/bin/bash', '/usr/bin/bash', '/bin/zsh', '/usr/bin/zsh']) if (exists(c)) return c;
  return '/bin/sh';
}

/**
 * The shell and rc file the spawn-wrapper installer writes to, mirrored exactly (#210):
 * install-wrappers.sh takes the base name of $SHELL (default /bin/zsh); bash means ~/.bashrc, anything
 * else ~/.zshrc. The spawn check reads the same pair, so on a bash Mac it no longer asks a zsh that
 * the installer never wrote to. Only this check uses it; every other probe keeps probeShell().
 */
export function wrapperShell(envShell: string | undefined = process.env.SHELL, home: string = os.homedir(),
  exists: (p: string) => boolean = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }): { shell: string; rc: string } {
  const base = path.basename(envShell || '/bin/zsh');
  if (base === 'bash') {
    const shell = envShell && exists(envShell) ? envShell : (['/bin/bash', '/usr/bin/bash'].find(exists) ?? '/bin/bash');
    return { shell, rc: path.join(home, '.bashrc') };
  }
  const shell = base === 'zsh' && envShell && exists(envShell) ? envShell : (['/bin/zsh', '/usr/bin/zsh'].find(exists) ?? probeShell());
  return { shell, rc: path.join(home, '.zshrc') };
}

function shellOnce(shell: string, snippet: string, flags: string): Promise<string | null> {
  return new Promise((res) => {
    execFile(shell, [flags, snippet], { timeout: 8000, windowsHide: true }, (err, out) => res(err ? null : String(out).trim()));
  });
}

function zshOnce(snippet: string, flags: string): Promise<string | null> {
  return new Promise((res) => {
    execFile(probeShell(), [flags, snippet], { timeout: 8000, windowsHide: true }, (err, out) => res(err ? null : String(out).trim()));
  });
}
/**
 * Run a probe the way the OPERATOR'S TERMINAL would resolve it — which means both a login shell
 * and an interactive one, because zsh reads ~/.zshrc only when interactive.
 *
 * This is the same trap that made the Claude check contradict the terminal beside it, and it bit
 * a second time before being generalised: `gh` was installed at /opt/homebrew/bin/gh and worked
 * perfectly in a terminal, but /opt/homebrew/bin reaches PATH through a profile line, so a
 * non-interactive probe could not see it. The doctor concluded gh was missing and offered
 * `brew install gh` — on a shared Mac where Homebrew belongs to another account and the install
 * cannot succeed. A newcomer was handed an impossible instruction for a tool they already had.
 *
 * BOTH outputs are returned, joined, so a caller can rank answers rather than trust whichever
 * shell happened to run first.
 */
async function zshOut(snippet: string, flags = '-lc'): Promise<string | null> {
  const a = await zshOnce(snippet, flags);
  const b = flags.includes('i') ? null : await zshOnce(snippet, flags.replace('-l', '-il'));
  const joined = [a, b].filter(Boolean).join('\n');
  return joined || null;
}

// ── the Windows probe lane ──────────────────────────────────────────────────
//
// Every probe above speaks POSIX to a zsh that does not exist on Windows. The
// mirror is PowerShell: `psOnce` is zshOnce's counterpart (no profile — a fast,
// predictable probe), `psProfileOnce` is the interactive-zsh counterpart for the
// one thing that genuinely lives in the operator's profile (the spawn wrapper).

/** Run a snippet through PowerShell — the Windows counterpart of zshOnce. */
function psOnce(snippet: string): Promise<string | null> {
  return new Promise((res) => {
    execFile(windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-Command', snippet], { windowsHide: true, timeout: 8000 },
      (err, out) => res(err ? null : String(out).trim() || null));
  });
}

/**
 * Same, but WITH the operator's PowerShell profile loaded — the Windows analogue of needing an
 * interactive zsh on POSIX, and for the same reason: the `spawn` wrapper is a function defined
 * in `$PROFILE`, so a profile-less probe cannot see a wrapper that is genuinely installed.
 * ExecutionPolicy is bypassed for the probe only: an unsigned profile is the normal case, and a
 * blocked profile would otherwise read as "wrapper missing".
 */
function psProfileOnce(snippet: string): Promise<string | null> {
  /* NO `-ExecutionPolicy Bypass`, and that is the fix. This probe loads the operator's profile to
     ask whether `spawn` exists — and Bypass applies to the profile it loads, so under a
     `Restricted` policy the probe loaded a profile the operator's own terminal refuses, found
     `spawn`, and reported it wired. Reported 2026-09-22 from a Windows machine whose every
     terminal opened on "running scripts is disabled on this system". A probe that bypasses the
     policy the real terminal runs under measures a machine that does not exist. */
  return new Promise((res) => {
    execFile(windowsPowerShell(process.env), ['-NonInteractive', '-Command', snippet], { windowsHide: true, timeout: 8000 },
      (err, out) => res(err ? null : String(out).trim() || null));
  });
}

/** What PowerShell will actually let the operator's terminal run, read the way that terminal
 *  reads it — `-NoProfile` so the probe cannot be broken by the thing it is diagnosing, and
 *  never `-ExecutionPolicy Bypass`. Also reports whether a group policy pins the value (then a
 *  per-user change cannot win) and what `claude` resolves to (an npm install is a `.ps1` shim). */
export interface PsPolicy { policy: string; managed: boolean; claudeType: string }
let psPolicyCache: { at: number; p: Promise<PsPolicy | null> } | null = null;
export function psPolicyProbe(): Promise<PsPolicy | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  /* One call per doctor run, shared by the three checks that need it — they must agree, and
     three PowerShell launches on a slow machine is three chances to time out differently. */
  if (psPolicyCache && Date.now() - psPolicyCache.at < 5000) return psPolicyCache.p;
  const snippet = [
    '$e = Get-ExecutionPolicy',
    "$m = @(Get-ExecutionPolicy -List | Where-Object { ($_.Scope -eq 'MachinePolicy' -or $_.Scope -eq 'UserPolicy') -and $_.ExecutionPolicy -ne 'Undefined' }).Count",
    '$c = (Get-Command claude -ErrorAction SilentlyContinue | Select-Object -First 1).CommandType',
    '"POLICY=$e|MANAGED=$m|CLAUDE=$c"',
  ].join('; ');
  const p = new Promise<PsPolicy | null>((res) => {
    execFile(windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-Command', snippet], { windowsHide: true, timeout: 8000 }, (err, out) => {
      if (err) return res(null);
      const m = /POLICY=([^|]*)\|MANAGED=(\d*)\|CLAUDE=(.*)/.exec(String(out));
      if (!m) return res(null);
      res({ policy: m[1].trim(), managed: Number(m[2] || 0) > 0, claudeType: m[3].trim() });
    });
  });
  psPolicyCache = { at: Date.now(), p };
  return p;
}

/**
 * Can the operator's terminal load an unsigned local script — their own profile, or an npm `.ps1`?
 *
 * `Restricted` (the Windows PowerShell 5.1 default on a client machine) and `AllSigned` refuse it;
 * `RemoteSigned`, `Unrestricted` and `Bypass` allow it. `Undefined` as the EFFECTIVE value means no
 * scope set one, which on a client resolves to Restricted.
 * `managed` means a group policy pins the value: a per-user change is overridden, so offering it
 * as a repair would be a button that cannot work — that case gets words, not a button.
 */
export type PsPolicyVerdict = 'ok' | 'blocked' | 'managed';
export function psPolicyVerdict(policy: string, managed: boolean): PsPolicyVerdict {
  const v = (policy || '').trim().toLowerCase();
  const blocking = v === 'restricted' || v === 'allsigned' || v === 'undefined' || v === '';
  if (!blocking) return 'ok';
  return managed ? 'managed' : 'blocked';
}

/** The repair — per user, so no admin prompt; RemoteSigned still refuses unsigned DOWNLOADED
 *  scripts, which is Microsoft's own default on Windows Server and what PowerShell 7 ships with. */
export const PS_POLICY_FIX =
  'powershell -NoProfile -Command "Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force"';

/** Where a PowerShell profile can live — both hosts, and a OneDrive-redirected Documents. */
function psProfileFiles(): string[] {
  const home = os.homedir();
  const out: string[] = [];
  for (const docs of [process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Documents') : path.join(home, 'Documents'), path.join(home, 'OneDrive', 'Documents')]) {
    for (const host of ['WindowsPowerShell', 'PowerShell']) {
      out.push(path.join(docs, host, 'Microsoft.PowerShell_profile.ps1'));
      out.push(path.join(docs, host, 'profile.ps1'));
    }
  }
  return out;
}

/**
 * "Is this command runnable, and what is its version?" — resolved the way the OPERATOR'S OWN
 * shell would. POSIX keeps the login+interactive zsh probe verbatim; Windows asks PowerShell,
 * falling back to the resolved location when the tool prints no version (a tool that answers
 * nothing is still installed, and reporting it missing sends someone to reinstall what they have).
 */
async function cmdCheck(cmd: string): Promise<string | null> {
  if (process.platform === 'win32') {
    return psOnce(`$c = Get-Command ${cmd} -ErrorAction SilentlyContinue; `
      + `if ($c) { $v = ''; try { $v = (& ${cmd} --version 2>$null | Select-Object -First 1) } catch { }; if (-not $v) { $v = $c.Source }; $v }`);
  }
  return zshOut(`command -v ${cmd} && ${cmd} --version 2>/dev/null | head -1`);
}

/** How a PowerShell repair script is invoked, verbatim — shown to the operator, and run as-is.
 *  psq, not shq: this string is handed to PowerShell, where the POSIX quote idiom is malformed. */
const psRunHint = (script: string): string => `powershell -NoProfile -ExecutionPolicy Bypass -File ${psq(script)}`;
/** The App's own two setup scripts (#265): signed and checked by the App before this runs, so never Bypass. */
const psSetupRun = (script: string): string => `powershell -NoProfile -ExecutionPolicy ${SETUP_EXECUTION_POLICY} -File ${psq(script)}`;

/** Run a repair script headless (bash, generous timeout, output discarded). */
function runScript(script: string, cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    /* Windows has no bash, so a `.ps1` goes through PowerShell with the policy bypassed — the
       framework's own installers are unsigned, and the default policy would refuse them. `.sh`
       keeps the POSIX path exactly; on win32 a `.sh` never reaches here (see repairScript). */
    const isPs = process.platform === 'win32' && /\.ps1$/i.test(script);
    const bin = isPs ? windowsPowerShell(process.env) : 'bash';
    const args = isPs ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script] : [script];   // the framework's own scripts, not the App's (#265 covers the App's two)
    execFile(bin, args, { windowsHide: true, timeout: 120000, cwd }, (err, stdout, stderr) =>
      (err ? reject(Object.assign(err, { output: `${String(stdout || '')}\n${String(stderr || '')}` })) : resolve()));
  });
}

/** execFile as a promise that rejects on a non-zero exit, carrying what the tool printed — the
 *  doctor's re-check is the real proof; the output is only there to say WHY when it is not green. */
function execFileP(bin: string, args: string[], cwd?: string, timeout = 120000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, cwd, windowsHide: true }, (err, stdout, stderr) =>
      (err ? reject(Object.assign(err, { output: `${String(stdout || '')}\n${String(stderr || '')}` })) : resolve()));
  });
}

/** The last thing a failed tool said, as one short line — "plugin: not installed" alone does not
 *  tell the operator whether the network, a policy or a missing file was in the way. */
function failureLine(e: unknown): string {
  const out = String((e as { output?: string })?.output || '');
  const line = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || String((e as Error)?.message || '').split(/\r?\n/)[0];
  return line.length > 200 ? line.slice(0, 197) + '…' : line;
}

/**
 * Run `claude <args>` headless, as argv — never through a shell string.
 *
 * Resolved through claudeLocation(), not by bare name: the App captured its PATH at launch, and on
 * a first install that is BEFORE Claude Code was installed (the same trap connectors.ts documents).
 * On Windows only a `.exe` can be handed to execFile directly: Node refuses to spawn a `.cmd`/`.bat`
 * without a shell since the CVE-2024-27980 fix, and an npm `.ps1` shim needs the policy bypassed.
 * PowerShell's call operator runs all three, with EVERY argument single-quoted (psq) so a path
 * with a space or an apostrophe is inert — still one argv per call, still no `&&`.
 */
function runClaude(args: string[], cwd?: string): Promise<void> {
  const loc = claudeLocation();
  const bin = loc.bin || shellSettings().claudeCmd;
  if (process.platform === 'win32' && !/\.exe$/i.test(bin)) {
    const line = `& ${psq(bin)} ${args.map(psq).join(' ')}; exit $LASTEXITCODE`;
    return execFileP(windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', line], cwd, 180000);
  }
  return execFileP(bin, args, cwd, 180000);
}

/**
 * How to run a framework Python script, or undefined when nothing safe is available.
 *
 * `uv` FIRST, exactly as the framework runs its own hooks (`uv run …/context-floor.py`), and for
 * the framework's reason: on Windows the name `python3` (and often `python`) is the Microsoft Store
 * alias, which prints an installer notice, runs nothing and exits non-zero. Step 1 of setup
 * installs uv, and `hooks/install/install-settings.py` (v0.8.19; `hooks/` before) is stdlib-only, so `uv run` needs no environment.
 * Searched in the persisted PATH and in uv's own install folders as well as this process's PATH,
 * because the App's PATH predates the install. Fallbacks: `python3` on POSIX, the `py`
 * launcher on Windows (it lives in C:\Windows, never a Store alias). Never a bare `python` there.
 */
export function pythonRunner(): { bin: string; args: string[]; onPath: boolean } | undefined {
  const home = os.homedir();
  const win = process.platform === 'win32';
  const envDirs = (process.env.Path || process.env.PATH || '').split(path.delimiter).map((d) => d.trim()).filter(Boolean);
  const pathDirs = win ? [...winPersistedPath(), ...envDirs] : envDirs;
  const isFile = (p: string): boolean => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const find = (name: string, extra: string[]): { bin: string; onPath: boolean } | undefined => {
    for (const d of pathDirs) { const p = path.join(d, name); if (isFile(p)) return { bin: p, onPath: true }; }
    for (const d of extra) { const p = path.join(d, name); if (isFile(p)) return { bin: p, onPath: false }; }
    return undefined;
  };
  const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const uv = win
    ? find('uv.exe', [path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin'), path.join(localApp, 'Microsoft', 'WinGet', 'Links'), path.join(home, 'scoop', 'shims')])
    : find('uv', [path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']);
  if (uv) return { bin: uv.bin, args: ['run', '--no-project'], onPath: uv.onPath };
  if (win) {
    const py = find('py.exe', [process.env.SystemRoot || 'C:' + path.sep + 'Windows']);
    return py ? { bin: py.bin, args: ['-3'], onPath: py.onPath } : undefined;
  }
  const py3 = find('python3', ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']);
  return py3 ? { bin: py3.bin, args: [], onPath: py3.onPath } : undefined;
}

/** The hooks installer as ONE line the operator could type into their own terminal — PowerShell on
 *  Windows (a quoted program path needs the `&` call operator there), POSIX elsewhere. */
function hooksCmdLine(py: { bin: string; args: string[]; onPath: boolean }, script: string): string {
  const win = process.platform === 'win32';
  const q = win ? psq : shq;
  const exe = py.onPath ? path.basename(py.bin).replace(/\.exe$/i, '') : (win ? `& ${psq(py.bin)}` : shq(py.bin));
  return [exe, ...py.args, q(script), '--apply'].join(' ');
}

/**
 * On Windows, "not found" and "installed, but I cannot see it yet" are the same string.
 *
 * Measured 2026-08-15 on a clean Windows machine: the wizard installed Claude Code correctly and
 * the very next check reported it missing. The App captured its environment when it launched, so a
 * tool installed afterwards is invisible to it until the process restarts. git survived because
 * its installer writes the SYSTEM PATH; Claude lands in npm's user prefix, the newest and least
 * propagated entry.
 *
 * NOT OUR DEFECT, and that shaped the fix: the Claude desktop app required the same
 * open-close-open on the same machine, so this is how Windows propagates environment changes to
 * running processes. Re-reading PATH at check time would make us behave differently from the
 * Claude app sitting beside us and would still leave every already-spawned terminal stale. So the
 * honest fix is to say so — this arrives right after a SmartScreen warning and two elevation
 * prompts, at the moment the operator expects success, and "it failed" is the wrong reading.
 *
 * Appended unconditionally on win32 rather than gated on "did we just install it": the sentence is
 * true either way, and tracking install state would add machinery to earn a marginally quieter
 * message on the one platform where the confusion is guaranteed.
 */
function winRestartNote(): string {
  return process.platform === 'win32' ? ' ' + t('setupCheck.winRestartHint') : '';
}

/**
 * The git install command for THIS platform — never another platform's.
 *
 * Linux was the hole. It returned undefined, and the renderer's Advanced lane filled the gap with
 * a literal `xcode-select --install` fallback: a macOS command offered on Linux. That is the same
 * impossible instruction the gh check learned not to give, and it is live rather than theoretical —
 * `AIOS-amd64.deb` and `AIOS-x86_64.AppImage` are both published release assets.
 *
 * The Linux line detects the package manager instead of assuming one, because the .deb implies apt
 * while the AppImage implies nothing at all. It ends in a plain sentence rather than a failure when
 * no manager is recognised — a newcomer reading "install git with your package manager" is better
 * served than one watching an unknown command error out.
 */
function installGitCmd(): string | undefined {
  /* The installer ladder first: it tries every way this machine allows (see installToolCmd). The
     single commands below remain only for a build that somehow lacks the bundled script. */
  const ladder = installToolCmd('git');
  if (ladder) return ladder;
  if (process.platform === 'darwin') return 'xcode-select --install';
  if (process.platform === 'win32') return 'winget install --id Git.Git -e --source winget';
  return 'if command -v apt-get >/dev/null 2>&1; then sudo apt-get update && sudo apt-get install -y git; '
    + 'elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y git; '
    + 'elif command -v pacman >/dev/null 2>&1; then sudo pacman -S --noconfirm git; '
    + 'else echo "Install git with your package manager, then re-check."; fi';
}

/**
 * Node's remedy. The one-shot Phase 1 script installs it on macOS and Windows, so this exists for
 * the Advanced lane and for Linux, which Phase 1 does not cover at all (that script is Homebrew +
 * Xcode CLT — "make this Mac capable" in its own words).
 */
function installNodeCmd(): string | undefined {
  // the ladder first (Homebrew is only its first rung now); the lines below are the no-script fallback
  const ladder = installToolCmd('node');
  if (ladder) return ladder;
  if (process.platform === 'darwin') return 'brew install node';
  if (process.platform === 'win32') return 'winget install --id OpenJS.NodeJS.LTS -e --source winget';
  return 'if command -v apt-get >/dev/null 2>&1; then sudo apt-get update && sudo apt-get install -y nodejs npm; '
    + 'elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y nodejs; '
    + 'elif command -v pacman >/dev/null 2>&1; then sudo pacman -S --noconfirm nodejs npm; '
    + 'else echo "Install Node with your package manager, then re-check."; fi';
}

function whichCheck(id: string, cmd: string, severity: 'fail' | 'warn', missingKey: string, repairCmd?: string): DoctorCheck {
  return {
    id, severity,
    run: async (): Promise<CheckResult> => {
      const d = await cmdCheck(cmd);
      return d
        ? { id, label: t('setupCheck.' + id), status: 'pass', message: d.split('\n').pop() || '', canRepair: false }
        : { id, label: t('setupCheck.' + id), status: severity, message: t(missingKey) + winRestartNote(), repairCmd, repairHint: repairCmd, canRepair: false };
    },
  };
}

/**
 * The gh probe, POSIX lane. Exported so a test can run it against a fake `gh`.
 *
 * "Installed" means `gh --version` RUNS, not that `command -v gh` answers — the same definition
 * install-tool.sh uses (`works`). `command -v` alone said yes on a Mac where the terminal said
 * "command not found: gh": the row read "not authenticated", Connect GitHub ran `gh auth login`
 * into the error, and Re-check kept the same verdict, so the operator had no way forward from
 * inside the app.
 */
export const GH_PROBE_POSIX =
  'gh_runs() { command -v gh >/dev/null 2>&1 && gh --version >/dev/null 2>&1; }; ' +
  'if gh_runs && gh auth status >/dev/null 2>&1; then echo AUTHED; ' +
  "elif grep -qs 'github\\.com' \"$HOME/.git-credentials\"; then echo PATOK; " +
  /* #50: on macOS a stored token lives in Keychain (osxkeychain), which this probe must not read —
     a `git credential fill` on the 5-second poll raised an endless loop of Keychain modals. The
     token lane verifies the token ONCE, on the operator's own click, and leaves this marker. */
  /* PATMARK, not PATOK: whether the marker still counts (the token's own expiry, a 90-day re-verify
     cap) is decided in Node by patMarkerValid — dates do not parse portably in sh. */
  'elif [ -f "$HOME/.aios/github-pat-verified" ]; then echo PATMARK; ' +
  'elif gh_runs; then echo NOAUTH; else echo NOGH; fi';

/**
 * gh is here but signed out. The login still goes THROUGH the installer ladder, never straight to
 * `gh auth login`: the probe and the terminal that runs the login are two different shells, and
 * when they disagree about where gh is, a bare login dies on "command not found: gh". The ladder
 * settles it inside the terminal itself — gh already runs there, it says so and logs in; it does
 * not, it installs gh first and then logs in. Same command either way, so a wrong verdict here
 * can no longer strand anyone. The bare login is only the fallback for a build without the ladder.
 */
function ghNoAuth(loginCmd: string): CheckResult {
  const cmd = installToolCmd('gh', loginCmd) || loginCmd;
  return { id: 'gh', label: t('setupCheck.gh'), status: 'warn', message: t('setupCheck.ghNoAuth'), repairCmd: cmd, repairHint: cmd, canRepair: false };
}

/**
 * The gh check, Windows lane — same four verdicts as the POSIX one (authed / stored-token /
 * installed-but-not-authed / absent), reached with tools that exist here.
 *
 * It inherits the POSIX rule that a probe must NEVER be able to interrupt the operator: this
 * runs on a 5-second poll while Setup is open, so no `git credential fill` (Git Credential
 * Manager can raise a browser/consent window). `cmdkey /list:` reads Credential Manager without
 * prompting, and ~/.git-credentials covers the plain `store` helper — the two places a PAT can
 * actually be on Windows.
 * TODO(windows): 'ghWinNotInstalled' / 'ghWinNoWinget' have no i18n key yet (locales are outside
 * this change's scope), and a missing key renders as the key itself.
 */
/* A github.com credential in Windows' Credential Manager, read per line of `cmdkey /list:git:https://github.com`. The header
   ("Currently stored credentials for git:https://github.com:") names github.com whether or not anything is stored, so matching
   "github" anywhere passed every machine with no login at all (0.18.1 hand test, a fresh Windows user). Only an indented
   Target line ending in the address is a stored credential; the header ends in a colon and "* NONE *" names nothing. No
   word of the output is matched, so a Windows in another language reads the same. */
export const CMDKEY_GITHUB_TARGET = '^\\s+\\S.*git:https://github\\.com\\s*$';
async function ghCheckWin(): Promise<CheckResult> {
  /* `gh --version` as well as Get-Command, for the same reason as GH_PROBE_POSIX: a gh that is
     found but does not run is not installed. */
  const probe = 'if ((Get-Command gh -ErrorAction SilentlyContinue) -and (gh --version 2>$null)) { '
    + 'gh auth status *> $null; if ($?) { "AUTHED" } '
    + 'elseif ((cmdkey /list:git:https://github.com 2>$null) -match "' + CMDKEY_GITHUB_TARGET + '") { "PATOK" } '
    + 'elseif ((Test-Path "$HOME\\.git-credentials") -and (Select-String -Quiet -Path "$HOME\\.git-credentials" -Pattern "github.com")) { "PATOK" } '
    + 'else { "NOAUTH" } } '
    + 'elseif ((cmdkey /list:git:https://github.com 2>$null) -match "' + CMDKEY_GITHUB_TARGET + '") { "PATOK" } '
    + 'else { "NOGH" }';
  const out = await psOnce(probe);
  const loginCmd = 'gh auth login --web --git-protocol https';
  if (out?.includes('AUTHED')) return { id: 'gh', label: t('setupCheck.gh'), status: 'pass', message: t('setupCheck.ghOk'), canRepair: false };
  if (out?.includes('PATOK')) return { id: 'gh', label: t('setupCheck.gh'), status: 'pass', message: t('setupCheck.ghPat'), canRepair: false };
  if (out?.includes('NOAUTH')) return ghNoAuth(loginCmd);
  /* gh genuinely absent. This used to be winget-or-nothing, and winget-then-login in ONE pane:
     winget installed gh into a PATH that pane could not see, so the login that followed failed
     with "gh is not recognized", and a real first install ended with gh installed by hand from
     CMD. The installer ladder tries winget, Scoop, Chocolatey and then the official zip into the
     user's own folder, and runs the login itself with PATH re-read — see install-tool.ps1. */
  const install = installToolCmd('gh', loginCmd);
  if (install) {
    return { id: 'gh', label: t('setupCheck.gh'), status: 'warn', message: t('setupCheck.ghNeedsSetup') + winRestartNote(), repairCmd: install, repairHint: install, canRepair: false };
  }
  return {
    id: 'gh', label: t('setupCheck.gh'), status: 'warn',
    message: t('setupCheck.ghMissing'), repairHint: 'https://cli.github.com/', canRepair: false,
  };
}

function doctorChecks(): DoctorCheck[] {
  const claudeCmd = shellSettings().claudeCmd;
  const root = frameworkRoot();
  const scriptIf = (rel: string): string | undefined => {
    if (!root) return undefined;
    const p = path.join(root, rel);
    return fs.existsSync(p) ? p : undefined;
  };
  /* install-settings.py in its v0.8.19 folder (hooks/install/), else the old flat place, for a vault not yet updated (aios#309). */
  const installSettingsScript = (): string | undefined => {
    for (const rel of hookCandidates('install-settings.py')) { const s = scriptIf(rel); if (s) return s; }
    return undefined;
  };
  /* A headless repair on Windows may ONLY be offered when the framework ships a PowerShell
     sibling next to the `.sh` (install-wrappers.ps1 beside install-wrappers.sh). Running the
     `.sh` through bash instead is the failure mode this guards: it errors in a way that reads
     like the repair ran, and the row goes on being amber with no explanation. No sibling → no
     repair button, and the message says why. */
  const repairScript = (rel: string): string | undefined =>
    (process.platform === 'win32' ? scriptIf(rel.replace(/\.sh$/i, '.ps1')) : scriptIf(rel));
  /* TODO(windows): these strings have no i18n key yet (src/i18n/locales/*.json is outside this
     change's scope), and t() renders a missing key as the key itself — which is worse than
     English on a Spanish machine. */
  const winNoRepair = (rel: string): string => `not set up — Windows support for this repair needs ${rel} in the framework (not shipped yet)`;
  return [
    // ── the plumbing (fail = nothing runs) ──
    // git's repair is the native Xcode CLT dialog (macOS); Claude Code's is the
    // NATIVE installer — it needs neither node nor npm, which is why node is
    // demoted to warn-only (nothing in the base flow requires it anymore).
    /* Windows gets a repairCmd of its own because the RENDERER falls back to
       `xcode-select --install` when this is undefined (setup's Advanced lane) — a macOS command
       offered on Windows is exactly the impossible instruction the gh check learned not to give. */
    /* The Xcode wording is macOS-only: on Linux and Windows git comes from the package manager
       or the installer, and naming Xcode there is an instruction nobody can follow. */
    whichCheck('git', 'git', 'fail', process.platform === 'darwin' ? 'setupCheck.gitMissing' : 'setupCheck.gitMissingOther', installGitCmd()),
    whichCheck('node', 'node', 'warn', 'setupCheck.nodeMissing', installNodeCmd()),
    /* WINDOWS ONLY, and OPTIONAL in the stepper — it never blocks a step on its own. On a machine
       where setup has always worked the policy is already permissive and this passes silently, so
       nothing changes for those operators. It exists for the machine where every terminal opens
       on "running scripts is disabled": the profile AIOS wrote cannot load, `spawn` does not
       exist, and nothing said why. The blocking case — an npm `claude.ps1` — is reported by the
       `claude` check below, which IS required, because there the policy stops Claude itself. */
    ...(process.platform === 'win32' ? [{
      id: 'psPolicy', severity: 'warn' as const,
      run: async (): Promise<CheckResult> => {
        const pp = await psPolicyProbe();
        if (!pp) return { id: 'psPolicy', label: t('setupCheck.psPolicy'), status: 'warn', message: t('setupCheck.psPolicyUnknown'), canRepair: false };
        const v = psPolicyVerdict(pp.policy, pp.managed);
        if (v === 'ok') return { id: 'psPolicy', label: t('setupCheck.psPolicy'), status: 'pass', message: t('setupCheck.psPolicyOk', { policy: pp.policy }), canRepair: false };
        if (v === 'managed') return { id: 'psPolicy', label: t('setupCheck.psPolicy'), status: 'warn', message: t('setupCheck.psPolicyManaged', { policy: pp.policy }), canRepair: false };
        return {
          id: 'psPolicy', label: t('setupCheck.psPolicy'), status: 'warn',
          message: t('setupCheck.psPolicyBlocked', { policy: pp.policy }),
          repairCmd: PS_POLICY_FIX, repairHint: PS_POLICY_FIX, repairLabel: t('setup.allowPsProfile'), canRepair: false,
        };
      },
    }] : []),
    /* Three states, not two. Observed on a real newcomer machine: the official installer
       SUCCEEDS, puts the binary at ~/.local/bin/claude, and then asks the operator to add
       ~/.local/bin to PATH themselves. Reporting that as "missing" sent someone who had just
       installed Claude back to install it again, and the only way forward was pasting a shell
       line — which is exactly the knowledge this app exists to not require. */
    {
      id: 'claude', severity: 'fail',
      run: async (): Promise<CheckResult> => {
        const loc = claudeLocation();
        if (loc.where === 'path') {
          const v = process.platform === 'win32'
            ? await cmdCheck(claudeCmd)
            : await zshOut(`${claudeCmd} --version 2>/dev/null | head -1`);
          /* On the PATH is not the same as runnable. An npm install on Windows leaves a
             `claude.ps1` shim that PowerShell prefers over `claude.cmd` — and under a Restricted
             policy PowerShell refuses it, so Claude cannot start in the operator's own terminal
             while every probe here (which avoided the policy) said it was fine. That is the case
             where the operator is genuinely stuck rather than looking at noise, so it fails. */
          if (process.platform === 'win32') {
            const pp = await psPolicyProbe();
            const verdict = pp ? psPolicyVerdict(pp.policy, pp.managed) : 'ok';
            if (pp && /externalscript/i.test(pp.claudeType) && verdict !== 'ok') {
              return verdict === 'managed'
                ? { id: 'claude', label: t('setupCheck.claude'), status: 'fail', message: t('setupCheck.claudePsManaged'), canRepair: false }
                : {
                    id: 'claude', label: t('setupCheck.claude'), status: 'fail', message: t('setupCheck.claudePsBlocked'),
                    repairCmd: PS_POLICY_FIX, repairHint: PS_POLICY_FIX, repairLabel: t('setup.allowPsProfile'), canRepair: false,
                  };
            }
          }
          return { id: 'claude', label: t('setupCheck.claude'), status: 'pass', message: v || loc.bin, canRepair: false };
        }
        if (loc.where === 'disk') {
          const cmd = pathFixSnippet();
          return {
            id: 'claude', label: t('setupCheck.claude'), status: 'fail',
            /* Name the ACTUAL obstacle when we know it. "Not on your PATH" is true but useless
               when the reason is that the operator's own .zshrc aborts partway: they will keep
               pressing a PATH-fix button that appends a line the file never reaches. Naming the
               file and line turns an unfixable-looking loop into a one-line edit. */
            message: loc.rcBroken
              ? t('setupCheck.claudeRcBroken', { rc: loc.rcBroken })
              : t('setupCheck.claudeOffPath', { bin: loc.bin.replace(os.homedir(), '~') }),
            repairCmd: cmd, repairHint: t('setupCheck.claudeOffPathHint'),
            // the usual button says "Install Claude Code", which is wrong for someone who
            // just did exactly that — the button must name what it will actually do
            repairLabel: t('setup.addClaudeToPath'), canRepair: false,
          };
        }
        /* Install AND put it on PATH in one action. The official installer deliberately does
           not touch PATH, so leaving them as two steps meant the operator finished the step
           the app asked for and was told Claude was still missing.
           Windows gets Anthropic's own documented PowerShell one-liner rather than
           `npm install -g @anthropic-ai/claude-code`, for the same reason the POSIX branch
           prefers the native installer: it needs neither node nor npm — which is precisely why
           the node check is only a warning — and the setup pane it runs in IS a PowerShell. */
        /* The LADDER first, for the reason every other tool got one (#18): a single route is a
           dead end on exactly the machines newcomers bring. Claude has two — Anthropic's own
           installer (no admin, no Node) and npm — and the ladder also does the PATH write the
           installer deliberately skips, which is what used to leave an operator who had just
           installed Claude being told Claude was still missing. The single commands below remain
           only for a build that somehow lacks the bundled script. */
        const ladder = installToolCmd('claude');
        return {
          id: 'claude', label: t('setupCheck.claude'), status: 'fail',
          message: t('setupCheck.claudeMissing') + winRestartNote(),
          repairCmd: ladder || (process.platform === 'win32'
            ? `irm https://claude.ai/install.ps1 | iex\n${pathFixSnippet()}`
            : `curl -fsSL https://claude.ai/install.sh | bash\n${pathFixSnippet()}`),
          repairHint: t('setupCheck.claudeInstallHint'), canRepair: false,
        };
      },
    },
    {
      id: 'framework', severity: 'fail',
      run: async (): Promise<CheckResult> => {
        const ok = !!root && fs.existsSync(path.join(root, 'CLAUDE.md'));
        return ok
          ? { id: 'framework', label: t('setupCheck.framework'), status: 'pass', message: root as string, canRepair: false }
          : { id: 'framework', label: t('setupCheck.framework'), status: 'fail', message: t('setupCheck.frameworkMissing', { dir: tildeHome(frameworkTarget()) }), canRepair: false };
      },
    },
    {
      id: 'vault', severity: 'fail',
      run: async (): Promise<CheckResult> => {
        const v = vaultRoot();
        const ok = !!v && fs.existsSync(path.join(v, '00 - notes'));
        return ok
          ? { id: 'vault', label: t('setupCheck.vault'), status: 'pass', message: v as string, canRepair: false }
          : { id: 'vault', label: t('setupCheck.vault'), status: 'fail', message: t('setupCheck.vaultMissing'), canRepair: false };
      },
    },
    {
      // THE auth check, fixed: ~/.claude existing is NOT "signed in" (the old
      // false positive — the dir appears on first launch, before any login).
      // The real signal is the OAuth account Claude Code itself recorded.
      id: 'account', severity: 'fail',
      run: async (): Promise<CheckResult> => {
        const acct = claudeConfig().account;
        const onboarded = (readJson(claudeJsonPath()) as { hasCompletedOnboarding?: boolean })?.hasCompletedOnboarding === true;
        if (!acct) {
          /* PLAIN `claude` for a first run, `/login` only to switch accounts.
             `claude /login` on a machine that has never been set up asks for the login TWICE:
             the slash command runs the browser round trip, and then Claude's own first-run
             sequence starts — which opens with its login screen again. The operator authorises,
             sees the same question immediately, and reasonably wonders whether it worked.
             A bare `claude` does login and onboarding once, in one pass. `/login` is correct only
             where onboarding is already done and the operator is genuinely changing accounts. */
          const cmd = onboarded ? `${claudeCmd} /login` : claudeCmd;
          return { id: 'account', label: t('setupCheck.account'), status: 'fail', message: t('setupCheck.accountMissing'), repairCmd: cmd, repairHint: cmd, canRepair: false };
        }
        /* SIGNED IN IS NOT THE SAME AS FINISHED. Claude Code's first run has more to it than the
           browser round trip — theme, tips, the rest — and it records completion separately in
           `hasCompletedOnboarding`. An operator who authorises in the browser and closes the
           terminal has an account on file and an unfinished first run, so the NEXT session opens
           on the onboarding screen again. That is precisely what happened: login, GitHub, then
           the setup session asking to log in a second time, which reads as the app forgetting
           what it just did. The step stays open until the first run is genuinely complete. */
        if (!onboarded) {
          return {
            id: 'account', label: t('setupCheck.account'), status: 'fail',
            message: t('setupCheck.accountUnfinished', { acct }),
            repairCmd: claudeCmd, repairHint: claudeCmd, canRepair: false,
          };
        }
        return { id: 'account', label: t('setupCheck.account'), status: 'pass', message: acct, canRepair: false };
      },
    },
    // ── the wiring (warn = degraded, each row knows its fix) ──
    {
      id: 'skills', severity: 'warn',
      run: async (): Promise<CheckResult> => {
        let n = 0;
        try { n = fs.readdirSync(path.join(claudeDir(), 'skills')).filter((f) => !f.startsWith('.')).length; } catch { n = 0; }
        if (n > 0) return { id: 'skills', label: t('setupCheck.skills'), status: 'pass', message: t('setupCheck.skillsOk', { n }), canRepair: false };
        const script = repairScript(path.join('skills', 'setup.sh'));
        return {
          id: 'skills', label: t('setupCheck.skills'), status: 'warn',
          message: !script && process.platform === 'win32' ? winNoRepair('skills/setup.ps1') : t('setupCheck.skillsMissing'),
          repairHint: script && (/\.ps1$/i.test(script) ? psRunHint(script) : `bash ${shq(script)}`),
          canRepair: !!script,
        };
      },
      repair: async () => {
        const script = repairScript(path.join('skills', 'setup.sh'));
        if (script) await runScript(script, root);
      },
    },
    {
      id: 'plugin', severity: 'warn',
      run: async (): Promise<CheckResult> => {
        const p = installedPlugins().find((x) => x.name === 'aios');
        if (p) return { id: 'plugin', label: t('setupCheck.plugin'), status: 'pass', message: t('setupCheck.pluginOk', { v: p.version !== 'unknown' ? 'v' + p.version : '@' + p.marketplace }), canRepair: false };
        // the marketplace source is the local framework checkout (directory
        // source) — the vault the operator just cloned IS the marketplace
        const src = root ?? path.join(os.homedir(), 'aios');
        /* HEADLESS NOW, and as argv (pluginRepair below). This was one string,
           `claude plugin marketplace add '…' && claude plugin install …`, opened in a terminal —
           and on Windows that terminal is PowerShell 5.1, which has no `&&`, so the repair failed
           before Claude ran. The command below is kept only as the visible fallback (triage, the
           Next steps page), written in the dialect of the shell it will actually be typed into:
           `;` and doubled single quotes for PowerShell, `&&` and POSIX quotes everywhere else. */
        const cmd = process.platform === 'win32'
          ? `${claudeCmd} plugin marketplace add ${psq(src)}; ${claudeCmd} plugin install aios@the-aios`
          : `${claudeCmd} plugin marketplace add ${shq(src)} && ${claudeCmd} plugin install aios@the-aios`;
        return { id: 'plugin', label: t('setupCheck.plugin'), status: 'warn', message: t('setupCheck.pluginMissing'), repairCmd: cmd, repairHint: cmd, canRepair: !!root };
      },
      repair: async () => {
        if (!root) return;
        const known = knownMarketplaces().some((m) => m.name === 'the-aios');
        // two calls, in order; the re-check that follows is the proof, so a failed first call
        // simply leaves the row amber instead of being reported as success
        for (const argv of pluginRepairArgv(root, known)) await runClaude(argv, root);
      },
    },
    {
      id: 'spawn', severity: 'warn',
      run: async (): Promise<CheckResult> => {
        // `type spawn` needs an INTERACTIVE shell, the one the installer wrote its rc file for
        // (wrapperShell: bash → ~/.bashrc, else ~/.zshrc); fall back to reading that rc file when -ic is blocked (no tty).
        /* On Windows the same wrapper is a PowerShell FUNCTION in the operator's $PROFILE, so
           the probe has to load that profile (psProfileOnce) and the fallback reads the profile
           files instead of ~/.zshrc — same two-step shape, different shell. */
        let ok = process.platform === 'win32'
          ? !!(await psProfileOnce('if (Get-Command spawn -ErrorAction SilentlyContinue) { "HAVESPAWN" }'))?.includes('HAVESPAWN')
          : !!(await shellOnce(wrapperShell().shell, 'type spawn >/dev/null 2>&1 && echo HAVESPAWN', '-ic'))?.includes('HAVESPAWN');   // #210: the shell the installer wrote to
        if (!ok && process.platform === 'win32') {
          const written = psProfileFiles().some((f) => {
            try { return /(^|\n)\s*function\s+spawn\b/i.test(fs.readFileSync(f, 'utf8')); } catch { return false; }
          });
          /* THE FALSE PASS THIS REPLACES: the function being in the file was read as the function
             being callable. It is only callable if PowerShell will load the file — so when the
             live probe failed AND the policy refuses scripts, say so, instead of passing. When
             the policy is fine, the fallback keeps its original job: a probe that failed for some
             other reason (a slow machine, a timeout) must not report a working wrapper missing. */
          if (written) {
            const pp = await psPolicyProbe();
            const v = pp ? psPolicyVerdict(pp.policy, pp.managed) : 'ok';
            if (v !== 'ok') {
              return {
                id: 'spawn', label: t('setupCheck.spawn'), status: 'warn',
                message: t(v === 'managed' ? 'setupCheck.spawnPsManaged' : 'setupCheck.spawnNotLoadable'),
                ...(v === 'blocked' ? { repairCmd: PS_POLICY_FIX, repairHint: PS_POLICY_FIX, repairLabel: t('setup.allowPsProfile') } : {}),
                canRepair: false,
              };
            }
            ok = true;
          }
        } else if (!ok) {
          try { ok = /(^|\n)\s*(function\s+spawn\b|spawn\s*\(\))/.test(fs.readFileSync(wrapperShell().rc, 'utf8')); } catch { /* absent */ }   // the rc file the installer wrote
        }
        if (ok) return { id: 'spawn', label: t('setupCheck.spawn'), status: 'pass', message: t('setupCheck.spawnOk'), canRepair: false };
        const script = repairScript(path.join('hooks', 'claude-identity', 'install-wrappers.sh'));
        return {
          id: 'spawn', label: t('setupCheck.spawn'), status: 'warn',
          message: !script && process.platform === 'win32' ? winNoRepair('hooks/claude-identity/install-wrappers.ps1') : t('setupCheck.spawnMissing'),
          repairHint: script && (/\.ps1$/i.test(script) ? psRunHint(script) : `bash ${shq(script)}`),
          canRepair: !!script,
        };
      },
      repair: async () => {
        const script = repairScript(path.join('hooks', 'claude-identity', 'install-wrappers.sh'));
        if (script) await runScript(script, root);
      },
    },
    {
      /* THE HOOKS — the one piece of wiring the doctor had no row for. SETUP.md's step 8 has the
         setup session run `install-settings.py --apply`, which edits ~/.claude/settings.json; auto
         mode blocks a session editing its own settings, so on an App install this was the line most
         often handed to the operator to paste. The App runs the same installer itself (it backs the
         file up, keeps every existing key, and reads its own write back). It passes when every hook
         the framework SHIPS is registered — read from the file, not by running Python on every poll. */
      id: 'hooks', severity: 'warn',
      run: async (): Promise<CheckResult> => {
        const label = t('setupCheck.hooks');
        if (!root) return { id: 'hooks', label, status: 'warn', message: t('setupCheck.hooksNoFramework'), canRepair: false };
        const missing = missingHooks(readJson(claudeSettingsPath()), (rel) => fs.existsSync(path.join(root, rel)),
          [root, '~/aios', '$HOME/aios', path.join(os.homedir(), 'aios')]);   // an old path into THIS framework is the one Repair rewrites
        if (!missing.length) return { id: 'hooks', label, status: 'pass', message: t('setupCheck.hooksOk'), canRepair: false };
        const script = installSettingsScript();
        const py = script ? pythonRunner() : undefined;
        return {
          id: 'hooks', label, status: 'warn',
          message: !script ? t('setupCheck.hooksNoInstaller') : !py ? t('setupCheck.hooksNoUv') : t('setupCheck.hooksMissing', { n: missing.length }),
          repairHint: script && py ? hooksCmdLine(py, script) : undefined,
          canRepair: !!(script && py),
        };
      },
      repair: async () => {
        const script = installSettingsScript();
        const py = script ? pythonRunner() : undefined;
        if (!script || !py) return;
        /* --settings names the file THIS check reads, so the installer and the check can never be
           looking at two different settings.json files (CLAUDE_CONFIG_DIR, a fixture home). */
        await execFileP(py.bin, [...py.args, script, '--apply', '--settings', claudeSettingsPath()], root, 300000);
      },
    },
    {
      id: 'mcpObsidian', severity: 'warn',
      run: async (): Promise<CheckResult> => {
        const cj = readJson(claudeJsonPath()) as { mcpServers?: Record<string, unknown>; projects?: Record<string, { mcpServers?: Record<string, unknown> }> };
        const names = [
          ...Object.keys(cj.mcpServers ?? {}),
          ...Object.values(cj.projects ?? {}).flatMap((p) => Object.keys(p?.mcpServers ?? {})),
        ];
        const hit = names.find((n) => /obsidian/i.test(n));
        if (hit) return { id: 'mcpObsidian', label: t('setupCheck.mcpObsidian'), status: 'pass', message: t('setupCheck.mcpObsidianOk', { name: hit }), canRepair: false };
        /* The repair used to be `bash mcps/setup.sh`, which cannot possibly fix this check:
           there is no obsidian-mcp in mcps/ — it is a published package registered directly
           with Claude (SETUP.md line 225). So the button ran a ten-MCP install (three Chrome
           downloads, a pip build that fails on this repo's own layout, several minutes) and
           the Obsidian check stayed red at the end of it. Pointing a repair at the wrong
           script is worse than having no repair, because the operator concludes the product
           is broken rather than that the button was wrong.
           This is the actual one-line registration, and it needs the vault path.
           Quoted in the dialect of the pane it is typed into: the vault path holds the user name,
           and on Windows `C:\Users\O'Brien\aios` quoted the POSIX way left PowerShell waiting at
           `>>` for a string that never closed (aios-app#253). */
        /* #255: the version comes from the framework's connector.json (its pin), never a literal here;
           an unpinned or missing manifest gets the pinned fallback, and the log says why. */
        const v = vaultRoot();
        const root = frameworkRoot();
        let cmd: string | undefined;
        if (v && root) {
          let manifest: unknown;
          try { manifest = JSON.parse(fs.readFileSync(path.join(root, 'mcps', 'obsidian-mcp', 'connector.json'), 'utf8')); } catch { manifest = undefined; }
          const reg = obsidianRepairArgv(manifest, root, v);
          if (reg.note) console.log(`[setup] obsidian repair: ${reg.note}`);
          /* Every token quoted in the pane's dialect: on PowerShell a bare word starting with @ is the splat
             operator, and the vault path holds the user name (#253). */
          cmd = `${claudeCmd} mcp add obsidian -- ${[reg.command, ...reg.args].map((a) => quoteFor(a, typedShellFor(process.platform))).join(' ')}`;
        }
        return { id: 'mcpObsidian', label: t('setupCheck.mcpObsidian'), status: 'warn', message: t('setupCheck.mcpObsidianMissingHint'), repairCmd: cmd, repairHint: cmd, canRepair: false };
      },
    },
    {
      // The starter step: has the operator picked a persona (or curated their
      // own frequent tasks)? A cloned vault whose state.json already carries
      // saved tasks passes itself — identity arrives WITH the vault.
      id: 'starter', severity: 'warn',
      run: async (): Promise<CheckResult> => {
        const st = starterPackState();
        const curated = !!glassState()['aios.frequentTasks.v1'];
        return (st || curated)
          ? { id: 'starter', label: t('setupCheck.starter'), status: 'pass', message: st ? t('setupCheck.starterOk', { id: st.id }) : t('setupCheck.starterCurated'), canRepair: false }
          : { id: 'starter', label: t('setupCheck.starter'), status: 'warn', message: t('setupCheck.starterMissing'), canRepair: false };
      },
    },
    {
      id: 'gh', severity: 'warn',
      run: async (): Promise<CheckResult> => {
        if (process.platform === 'win32') return ghCheckWin();
        // Two honest ways to be connected: `gh auth status` (the device/web
        // flow), or a stored HTTPS credential for github.com in git's own
        // credential helper (the PAT lane). The probe never prompts:
        // GIT_TERMINAL_PROMPT=0 + a no-op askpass make `credential fill`
        // answer only from what's already stored.
        /* NO `git credential fill` here. It invokes git-credential-osxkeychain, which asks macOS
           for keychain access — and this check runs on a 5-second poll while Setup is open, so it
           produced an endless stream of "git-credential-osxkeychain wants to use your confidential
           information" modals that no password would dismiss, because each poll raised a fresh
           one. A probe must never be able to interrupt the operator. The PAT lane is now detected
           from ~/.git-credentials, which the `store` helper writes in plain text and which costs
           nothing to read; an osxkeychain-only PAT will read as "not authenticated", a
           false-negative that is merely a redundant login rather than a modal loop. */
        const out = await zshOut(GH_PROBE_POSIX);
        const loginCmd = 'gh auth login --web --git-protocol https';
        // rank the answers: both shells reply, and the BEST answer wins. Without this, a
        // non-interactive "NOGH" would outrank the interactive shell's "NOAUTH" and send someone
        // to install a tool they already have.
        if (out?.includes('AUTHED')) return { id: 'gh', label: t('setupCheck.gh'), status: 'pass', message: t('setupCheck.ghOk'), canRepair: false };
        if (out?.includes('PATOK')) return { id: 'gh', label: t('setupCheck.gh'), status: 'pass', message: t('setupCheck.ghPat'), canRepair: false };
        /* Review should-fix 19: the marker used to pass forever — a token that expired or was revoked
           still read "connected". It passes only while patMarkerValid says so; after that the row
           asks to connect again, the same path as a signed-out gh. */
        if (out?.includes('PATMARK')) return patMarkerValid() ? { id: 'gh', label: t('setupCheck.gh'), status: 'pass', message: t('setupCheck.ghPat'), canRepair: false } : ghNoAuth(loginCmd);
        if (out?.includes('NOAUTH')) return ghNoAuth(loginCmd);
        /* gh genuinely absent. This branch used to ask one question — can Homebrew write? — and
           had nothing to offer when the answer was no. A Mac with no Homebrew was then told its
           Homebrew "belongs to another account", given no command, and Connect GitHub ran
           `gh auth login` into "command not found: gh"; a real first install ended with
           Homebrew installed by hand from brew.sh. The installer ladder answers every case: a
           writable Homebrew, MacPorts, bootstrapping Homebrew on an admin account, and the
           official checksum-verified download into ~/.local on an account with no admin rights
           at all. It then runs the login itself, in the process whose PATH already includes the
           new gh — see scripts/setup/install-tool.sh. */
        const install = installToolCmd('gh', loginCmd);
        if (install) {
          return { id: 'gh', label: t('setupCheck.gh'), status: 'warn', message: t('setupCheck.ghNeedsSetup'), repairCmd: install, repairHint: install, canRepair: false };
        }
        /* A build without the bundled installer: nothing here can install gh, so point at the page
           (the renderer opens it) rather than print a command that cannot work. */
        return {
          id: 'gh', label: t('setupCheck.gh'), status: 'warn',
          message: t('setupCheck.ghMissing'), repairHint: 'https://cli.github.com/', canRepair: false,
        };
      },
    },
    {
      /* The finale: has this AIOS actually become theirs?
         It used to look for a daily note — /aios:today's own artifact. That answered "was a
         command run once", which a template vault can satisfy: `/aios:today` will happily plan
         a day for a person it knows nothing about, write the note, and turn this step green.
         The honest question is whether the personalization exists, so the check reads the
         evidence (see src/core/personalized.ts) and the repair is the setup session itself. */
      id: 'personalized', severity: 'warn',
      run: async (): Promise<CheckResult> => {
        const p = personalization();
        if (p.ok) return { id: 'personalized', label: t('setupCheck.personalized'), status: 'pass', message: t('setupCheck.personalizedOk'), canRepair: false };
        const detail = p.declared ? t('setupCheck.personalizedNoOwner') : t('setupCheck.personalizedTemplate');
        return { id: 'personalized', label: t('setupCheck.personalized'), status: 'warn', message: detail, canRepair: false };
      },
    },
  ];
}

/**
 * Run every doctor check (display order), then WITHHOLD any remedy that cannot run here.
 *
 * The withholding is the generalized form of the first external setup fix (#18). That report was
 * "Connect GitHub" running `gh auth login` on a machine with no `gh` — the operator got
 * `command not found` under a banner saying the step just needed another try. It was corrected
 * for `gh` at the call site; the same mistake is available to every other check, and the login
 * step's `claude /login` is the identical shape one step along (ordering hides it in the stepper,
 * but the Health card is not ordered and shows the same rows every day).
 *
 * Doing it HERE rather than in the renderer is what makes the rule hold: every surface reads
 * these results, so a command withheld here cannot be offered by any of them, and a surface added
 * later inherits the rule instead of having to remember it. The check keeps saying what is wrong;
 * it just stops handing out an action that would fail — `blockedBy` names the tool in the way,
 * which is the sentence an operator can actually act on.
 */
export async function setupChecks(): Promise<CheckResult[]> {
  warmSetupSignatures();   // #265: the repair buttons below find the verdicts kept
  const all = await Promise.all(doctorChecks().map((c) => c.run()));
  /* A PASS that cannot be trusted is downgraded BEFORE anything reads it. `account` answers from
     the credential file alone, so with Claude missing or off PATH it reported "signed in" and the
     step drew a green tick on a machine where nothing could run — a false green, which is worse
     than a red row because it sends the operator nowhere. It becomes a warn naming what is in the
     way, which also stops the step counting as done. */
  for (const { id, needs } of unverifiable(all)) {
    const c = all.find((x) => x.id === id);
    if (!c) continue;
    c.status = 'warn';
    c.blockedBy = needs;
  }
  for (const c of all) {
    const verdict = isRunnable(c.repairCmd, all);
    if (verdict.ok) continue;
    c.blockedBy = verdict.missing;
    /* Drop the command AND the hint that quotes it: the hint is rendered as the button's tooltip
       and as a `$ …` line, so leaving it would keep telling the operator to type the thing we
       just decided must not run. */
    c.repairCmd = undefined;
    if (c.repairHint && !/^https:\/\//.test(c.repairHint)) c.repairHint = undefined;
    c.canRepair = false;
  }
  return all;
}

/* ── Setup triage — what "Having issues?" actually does ──────────────────────
   Deliberately NOT a report screen. A surface that restates what the stepper already shows adds
   a place to look and removes no friction; the operator who clicks it is not asking to be
   informed, they are asking to be unblocked. So it resolves to the single next ACTION, and in
   the common case that action is the fix itself — most operators never learn a diagnosis ran.

   The plans are what make that possible without guessing. `install-tool --plan` is non-mutating
   and machine-specific, so it can answer "which route works HERE" — the one question the checks
   cannot answer in advance, and the reason detection alone was never enough. */

/** Which installable tool proves each check, for checks a ladder can actually fix. */
const CHECK_TOOL: Readonly<Record<string, InstallableTool>> = {
  git: 'git', gh: 'gh', node: 'node', claude: 'claude',
};

/** Run one ladder in PLAN mode. Never mutates; failure is silent and simply yields no plan. */
export async function toolPlan(tool: InstallableTool): Promise<ToolPlan | undefined> {
  const script = process.platform === 'win32' ? await trustedSetupScriptAsync('install-tool.ps1') : setupScriptPath('install-tool.sh');
  if (!script) return undefined;
  const [bin, args] = process.platform === 'win32'
    ? [windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', SETUP_EXECUTION_POLICY, '-File', script, '-Tool', tool, '-Plan']]
    : ['bash', [script, tool, '--plan']];
  return new Promise((resolve) => {
    execFile(bin, args, { windowsHide: true, timeout: 20000 }, (err, stdout) => {
      if (err && !stdout) { resolve(undefined); return; }
      const plan = parsePlan(tool, String(stdout || ''));
      resolve(plan.rungs.length ? plan : undefined);
    });
  });
}

/**
 * One battery + one plan per failing tool → the next action, and the text to send when there
 * isn't one. Plans are only computed for checks that are actually failing: a plan for a passing
 * tool answers a question nobody asked, and each one spawns a shell.
 */
/* `appVersion` is passed in rather than read: this module is deliberately electron-free
   (that is what lets the tests run it headlessly), so it never reaches for `app`. */
export async function setupTriage(appVersion: string): Promise<{ items: Triage['items']; supportOnly: boolean; report: string }> {
  const checks = await setupChecks();
  const plans: Record<string, ToolPlan> = {};
  await Promise.all(checks.filter((c) => c.status !== 'pass' && CHECK_TOOL[c.id]).map(async (c) => {
    const plan = await toolPlan(CHECK_TOOL[c.id]);
    if (plan) plans[c.id] = plan;
  }));
  const t = triage(checks, plans);
  return {
    items: t.items,
    supportOnly: t.supportOnly,
    report: diagnosticsReport(checks, plans, {
      app: appVersion, platform: process.platform, arch: process.arch,
    }),
  };
}

/**
 * ONE check's own verdict, with none of the battery's cross-checking applied.
 *
 * `setupChecks` deliberately post-processes: it withholds a remedy that would invoke a missing
 * tool, and downgrades a pass it cannot vouch for. Both decisions read OTHER checks, so they
 * belong to the battery, not to any single check. That makes "what does this check say about its
 * own subject" a genuinely different question from "what should the operator be shown", and the
 * tests for each need to ask the one they mean — otherwise an assertion about the account check's
 * choice of login command quietly depends on whether Claude happens to be installed on the box
 * running it, which is how this suite went red on Linux and Windows while passing on macOS.
 */
export async function rawCheck(id: string): Promise<CheckResult | null> {
  const c = doctorChecks().find((x) => x.id === id);
  return c ? c.run() : null;
}

/** The repair loop: run the check's fix, then RE-RUN the same check as proof.
 *  Returns the re-checked result (never the optimistic assumption); a failed
 *  repair simply comes back still-warn/fail — the row stays honest. */
export async function repairCheck(id: string): Promise<CheckResult | null> {
  const check = doctorChecks().find((c) => c.id === id);
  if (!check) return null;
  if (check.repair) {
    try { await check.repair(); } catch { /* the re-run below reports the truth */ }
  }
  return check.run();
}

/**
 * "Finish setup": skills → plugin → spawn → hooks, each repaired by the App in its own lane and
 * re-checked, stopping at the first that does not come back green (see core/finishSetup.ts).
 * Starts from the BATTERY, not the raw checks, so a remedy the battery withheld (a missing tool
 * in the way) is never attempted behind the screen's back.
 */
export async function finishSetup(): Promise<FinishSetupOutcome<CheckResult>> {
  const all = await setupChecks();
  const said: Record<string, string> = {};
  const out = await runFinishSetup(all, async (id) => {
    const check = doctorChecks().find((c) => c.id === id);
    if (!check) return null;
    // repairCheck's loop, keeping the tool's own last words for the one that stops the run
    if (check.repair) {
      try { await check.repair(); } catch (e) { said[id] = failureLine(e); }
    }
    return check.run();
  });
  if (out.stoppedAt && said[out.stoppedAt]) out.reason = `${out.reason} (${said[out.stoppedAt]})`;
  return out;
}

/**
 * What is still not wired, each with the ONE line that would wire it by hand — for the Next steps
 * page, which shows these only when the App could not finish on its own. One physical line each,
 * never `!`-prefixed (oneLine): a wrapped or `!` command is what stalled first installs.
 */
export async function wiringLeft(): Promise<{ id: string; label: string; message: string; cmd?: string }[]> {
  const all = await setupChecks();
  return FINISH_SETUP_IDS
    .map((id) => all.find((c) => c.id === id))
    .filter((c): c is CheckResult => !!c && c.status !== 'pass')
    .map((c) => ({
      id: c.id, label: c.label, message: c.message,
      cmd: c.repairHint && !/^https:\/\//.test(c.repairHint) ? oneLine(c.repairHint) : undefined,
    }));
}

/** Health card (ported from aios-glass computeHealth, doctor-backed):
 *  the ongoing "is my AIOS wired?" readout — Setup is day one, this is every
 *  day after. Order = display order on the pulse card. */
export const HEALTH_IDS = ['framework', 'vault', 'account', 'skills', 'plugin', 'spawn', 'hooks', 'claude', 'gh'] as const;   // the four wiring rows sit together (release round: wiring lost after setup had no visible prompt)

/** #27 — scheduled-job health from canonical's status files ($AIOS_HEALTH_DIR or ~/.aios/health).
 *  Read only; the jobs themselves (hooks/pipeline/aios-health.py since v0.8.19) write them. No directory → no rows. */
export function routineHealth(now = Date.now()): RoutineRow[] {
  const dir = process.env.AIOS_HEALTH_DIR || path.join(os.homedir(), '.aios', 'health');
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const files = names.filter((f) => f.endsWith('.json') && !f.startsWith('.')).map((file) => {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, file), 'utf8'); } catch (e) { text = `\u0000unreadable: ${(e as Error).message}`; }
    return { file, text };
  });
  return routineRows(files, now);
}

export async function computeHealth(): Promise<CheckResult[]> {
  const all = await setupChecks();
  return HEALTH_IDS.map((id) => all.find((c) => c.id === id)).filter((c): c is CheckResult => !!c);
}

// ── the Onboarding flow (sequenced onboarding stepper — model in src/core/onboarding.ts) ──

/** One battery of doctor checks → the gated stepper (done/active/locked). */
export async function onboardingState(): Promise<OnboardingDerived<CheckResult> & { finishPending: string[] }> {
  const all = await setupChecks();
  /* Which wiring "Finish setup" would fix right now, in run order — empty when the framework is not
     there yet or nothing is amber, which is what hides the button. Decided here, from the same
     battery the stepper reads, so the renderer keeps no second list of ids to drift. */
  const finishPending = needsFinishSetup(all)
    ? FINISH_SETUP_IDS.filter((id) => all.some((c) => c.id === id && c.status !== 'pass'))
    : [];
  return { ...deriveOnboarding(all, onboardingSkipped()), finishPending };
}
/* Steps the operator passed with "Skip for now". In ~/.aios, not the framework's shell.json: the
   framework may not exist yet when GitHub is offered (it comes before the setup session). */
const skippedFile = (): string => path.join(os.homedir(), '.aios', 'onboarding-skipped.json');
export function onboardingSkipped(): Set<string> {
  try { const j = JSON.parse(fs.readFileSync(skippedFile(), 'utf8')); return new Set(Array.isArray(j) ? j.filter((x) => typeof x === 'string') : []); } catch { return new Set(); }
}
export function skipOnboardingStep(id: string): void {
  if (id !== 'github') return;   // only skippable steps; today that is GitHub alone
  const s = onboardingSkipped(); s.add(id);
  try { fs.mkdirSync(path.dirname(skippedFile()), { recursive: true }); fs.writeFileSync(skippedFile(), JSON.stringify([...s]) + '\n'); } catch { /* unwritable — the step stays offered */ }
}

/**
 * The PAT lane of the GitHub step: store a personal access token in git's OWN
 * credential machinery (`git credential approve` routes to the configured
 * helper — Keychain on macOS). Nothing is echoed to a terminal, nothing is
 * logged; the gh check's `credential fill` probe then verifies it for real.
 */
export function storeGitHubPat(pat: string): boolean {
  const token = (pat || '').trim();
  if (!token || /\s/.test(token)) return false;
  try {
    let helper = '';
    try { helper = execFileSync(gitBin(), ['config', '--get', 'credential.helper'], { encoding: 'utf8', windowsHide: true, timeout: 4000 }).trim(); } catch { helper = ''; }
    if (!helper) {
      // no helper anywhere → give git one (Keychain on macOS, plain store elsewhere)
      /* Windows has an OS credential vault too, and Git for Windows ships the helper for it, so
         `manager` (Git Credential Manager) is the honest equivalent of osxkeychain. `store`
         would write the PAT to ~/.git-credentials in PLAIN TEXT — acceptable as a last resort on
         a Linux box with no vault, never the default on a machine that has one. */
      const fallback = process.platform === 'win32' ? 'manager' : 'store';
      execFileSync(gitBin(), ['config', '--global', 'credential.helper', process.platform === 'darwin' ? 'osxkeychain' : fallback], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    }
    execFileSync(gitBin(), ['credential', 'approve'], {
      input: `protocol=https\nhost=github.com\nusername=x-access-token\npassword=${token}\n\n`,
      encoding: 'utf8', windowsHide: true, timeout: 8000,
    });
    return true;
  } catch { return false; }
}

/** #50 — the marker the gh probe reads. Holds a timestamp, never the token. */
export const githubPatMarker = (): string => path.join(os.homedir(), '.aios', 'github-pat-verified');

/**
 * #50 — check a just-stored token with GitHub ONCE, on the operator's click, and record that it
 * worked. Without this, a Mac's token (stored in Keychain) could never pass the gh check, because
 * the check reads only ~/.git-credentials. One request, the token never logged or written by us.
 */
export function verifyGitHubPat(pat: string, get: (token: string) => Promise<number | { status: number; expires?: string }> = githubUserStatus): Promise<boolean> {
  const token = (pat || '').trim();
  if (!token) return Promise.resolve(false);
  return get(token).then((r) => {
    const status = typeof r === 'number' ? r : r.status;
    if (status !== 200) return false;
    /* Review should-fix 19: record WHEN it stops being true. GitHub states a token's expiry in the
       `github-authentication-token-expiration` header; a token with none still gets re-verified
       after PAT_REVERIFY_MS, which is what catches a revoked one. */
    const exp = typeof r === 'number' ? undefined : r.expires;
    const expiresAt = exp && Number.isFinite(Date.parse(exp.replace(' UTC', 'Z').replace(' ', 'T'))) ? new Date(Date.parse(exp.replace(' UTC', 'Z').replace(' ', 'T'))).toISOString() : null;
    try {
      fs.mkdirSync(path.dirname(githubPatMarker()), { recursive: true });
      fs.writeFileSync(githubPatMarker(), JSON.stringify({ verifiedAt: new Date().toISOString(), expiresAt }) + '\n');
    } catch { return false; }
    return true;
  }, () => false);
}

/** A verified token is trusted this long before the row asks to connect again (revocation is invisible otherwise). */
export const PAT_REVERIFY_MS = 90 * 24 * 60 * 60 * 1000;
/** Does the #50 marker still count? Before the token's own expiry AND within PAT_REVERIFY_MS of its check.
 *  Reads the older plain-timestamp marker too (no expiry known → only the re-verify cap applies). */
export function patMarkerValid(now = Date.now()): boolean {
  let raw = '';
  try { raw = fs.readFileSync(githubPatMarker(), 'utf8').trim(); } catch { return false; }
  let verifiedAt = NaN, expiresAt = NaN;
  try { const j = JSON.parse(raw) as { verifiedAt?: string; expiresAt?: string | null }; verifiedAt = Date.parse(String(j.verifiedAt)); if (j.expiresAt) expiresAt = Date.parse(j.expiresAt); }
  catch { verifiedAt = Date.parse(raw); }
  if (!Number.isFinite(verifiedAt) || now - verifiedAt > PAT_REVERIFY_MS) return false;
  return !(Number.isFinite(expiresAt) && now >= expiresAt);
}

function githubUserStatus(token: string): Promise<{ status: number; expires?: string }> {
  return new Promise((resolve) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const https = require('https') as typeof import('https');
    const req = https.get('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'aios-app', Accept: 'application/vnd.github+json' },
      timeout: 8000,
    }, (res) => {
      res.resume();
      const h = res.headers['github-authentication-token-expiration'];
      resolve({ status: res.statusCode || 0, expires: typeof h === 'string' ? h : undefined });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0 }); });
    req.on('error', () => resolve({ status: 0 }));
  });
}

// ── Claude Code global config (ported from the extension — all fs-only) ─────

/** Claude Code's home dir (~/.claude) + global config (~/.claude.json).
 *  Env-overridable (GLASS_CLAUDE_HOME / GLASS_CLAUDE_JSON) so the doctor's
 *  account/skills/plugin checks are testable against a fixture, not the
 *  developer's real machine state. Production never sets these. */
export const claudeDir = () => process.env.GLASS_CLAUDE_HOME || claudeConfigDir();
const claudeSettingsPath = () => path.join(claudeDir(), 'settings.json');
const claudeJsonPath = () => process.env.GLASS_CLAUDE_JSON || claudeJsonDefault();

/* ORDERED BY CAPABILITY, STRONGEST FIRST — and that order is now load-bearing, not cosmetic.
   The setup step recommends `MODEL_OPTIONS[0]` by name as "the most capable one available here",
   so a list that is merely OFFERED stale is a small annoyance while a list that is RECOMMENDED
   stale is the app confidently pointing a newcomer at a superseded model for the one
   conversation that writes the context every future session reads.
   Refreshed to the 5 family 2026-09-14, verified against the ids the installed `claude` binary
   actually advertises (2.1.270 carries claude-opus-5, claude-opus-5[1m], claude-sonnet-5) rather
   than from memory. It had been a generation behind — topping out at Opus 4.8 while the operator
   was running Opus 5.
   0.11.0: it WENT stale again — a generation behind MODEL_LADDER, which is what the
   picker actually shows. It is now derived from the ladder, so there is one list to refresh. */
export const MODEL_OPTIONS: { label: string; value: string }[] = [];   // filled below, from MODEL_LADDER
export const MODE_OPTIONS = ['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions'];

function readJson(p: string): Record<string, unknown> {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return {}; }
}
/* For a WRITER: an absent file is {} (start fresh), but a file that exists and does not parse is null, so the writer
   refuses rather than replace it, and with it every permission rule the operator had (0.17.0 review: a trailing comma
   in settings.local.json would have been rewritten on boot as {"language": …}). */
function readJsonForWrite(p: string): Record<string, unknown> | null {
  let raw: string;
  try { raw = fs.readFileSync(p, 'utf8'); } catch { return {}; }
  if (!raw.trim()) return {};   // an empty file holds nothing to lose
  try { const j = JSON.parse(raw); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; }
}
/* The framework root's own Claude stores. `<root>/.claude/settings.json` is COMMITTED, so it is
   read and never written — a personal preference does not belong in a shared repo.
   `<root>/.claude/settings.local.json` is machine-local, and it is what `/config` writes and what
   every session launched from the vault reads FIRST. */
function claudeProjectSettingsPath(): string | null {
  const r = frameworkRoot();
  return r ? path.join(r, '.claude', 'settings.json') : null;
}
function claudeLocalSettingsPath(): string | null {
  const r = frameworkRoot();
  return r ? path.join(r, '.claude', 'settings.local.json') : null;
}

/** All four stores, in one read, so every consumer resolves the same chain. */
function claudeStores(): [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>] {
  const pp = claudeProjectSettingsPath();
  const lp = claudeLocalSettingsPath();
  return [readJson(claudeSettingsPath()), readJson(claudeJsonPath()), pp ? readJson(pp) : {}, lp ? readJson(lp) : {}];
}

function writeClaudeLocalSettings(mutate: (j: Record<string, unknown>) => void): boolean {
  const p = claudeLocalSettingsPath();
  if (!p) return false;
  const j = readJsonForWrite(p);
  if (!j) { console.warn('[claude-settings] not writing', p, ': it does not parse, and rewriting it would drop what it holds'); return false; }
  mutate(j);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n');
  fs.renameSync(tmp, p);
  return true;
}

function writeClaudeSettings(mutate: (j: Record<string, unknown>) => void): boolean {
  const p = claudeSettingsPath();
  const j = readJsonForWrite(p);
  if (!j) { console.warn('[claude-settings] not writing', p, ': it does not parse, and rewriting it would drop what it holds'); return false; }
  mutate(j);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n');
  fs.renameSync(tmp, p);
  return true;
}

/**
 * ~/.claude.json is LARGE and live Claude sessions write it too, so a read-modify-write
 * races them. Mitigations: re-read immediately before mutating (shrinking the window to
 * the mutate itself), and write atomically via tmp+rename so a crash can't truncate the
 * operator's session state. A lost update is still possible in principle — which is why
 * only the two keys that genuinely live here are written here.
 */
function writeClaudeUserJson(mutate: (j: Record<string, unknown>) => void): void {
  const p = claudeJsonPath();
  const j = readJson(p);
  if (!Object.keys(j).length) return;   // absent/unparseable: never replace it with a stub
  mutate(j);
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n');
  fs.renameSync(tmp, p);
}

/**
 * The model picker's options. A hardcoded list goes stale the moment Anthropic ships a
 * model — Fable was missing here while Claude itself already offered it. So: our curated
 * base, PLUS whatever Claude has cached as additional options (that is where Fable lives),
 * PLUS the configured value if it is none of those, so opening Settings can never silently
 * reset a model set elsewhere or newer than this build.
 */
/* The standard ladder, STRONGEST FIRST. Separate from `modelOptions()` because that list also
   carries account extras and the operator's own pinned value, neither of which can be ranked —
   and one caller needs a ranking. */
const MODEL_LADDER = [
  /* The current generation. An id Claude Code cannot run is refused outright rather than falling
     back, so each one is VERIFIED before it is listed: claude-opus-5-6, claude-opus-5-6[1m],
     claude-sonnet-5-6 and claude-sonnet-5-6[1m] each answered a real request (2026-12-21, Claude
     Code 2.1.354); claude-haiku-5-5 is in the model catalog of 2.1.296.
     Ordered as MODEL-ROUTING's ladder (frontier → judgment → scale → fast); the setup step does
     not read index 0 (it recommends an alias, RECOMMENDED_SETUP_MODEL), so Fable at the top is a
     ranking, not a recommendation. Fable has no 1M variant in the catalog. The previous generation
     stays at the bottom so an operator pinned to it sees a name, not a raw id. */
  /* #211, from the review: a FALLBACK for the current frontier model, so the first picker after launch, before the
     framework has answered, still offers it. The framework's list decides (mergeLadder): once it names a newer one,
     this entry drops to the previous generations. */
  { label: 'Fable 5.2', value: 'claude-fable-5-2' },
  { label: 'Opus 5.6 — 1M context', value: 'claude-opus-5-6[1m]' },
  { label: 'Opus 5.6', value: 'claude-opus-5-6' },
  { label: 'Sonnet 5.6 — 1M context', value: 'claude-sonnet-5-6[1m]' },
  { label: 'Sonnet 5.6', value: 'claude-sonnet-5-6' },
  { label: 'Haiku 5.5', value: 'claude-haiku-5-5' },
  /* #211: the current frontier model is the framework's (the fallback at the top only stands in until it answers);
     Fable 5.1 stays only as a previous generation, so an operator pinned to it sees a name. */
  { label: 'Fable 5.1', value: 'claude-fable-5-1' },
  /* With a framework that still names 5.5, mergeLadder keeps these current and lists 5.6 after them. */
  { label: 'Opus 5.5 — 1M context', value: 'claude-opus-5-5[1m]' },
  { label: 'Opus 5.5', value: 'claude-opus-5-5' },
  { label: 'Sonnet 5.5 — 1M context', value: 'claude-sonnet-5-5[1m]' },
  { label: 'Sonnet 5.5', value: 'claude-sonnet-5-5' },
  { label: 'Opus 5 — 1M context', value: 'claude-opus-5[1m]' },
  { label: 'Opus 5', value: 'claude-opus-5' },
  { label: 'Sonnet 5', value: 'claude-sonnet-5' },
  { label: 'Haiku 4.5', value: 'claude-haiku-4-5-20251001' },
];
MODEL_OPTIONS.push(...MODEL_LADDER, { label: 'Default (clear the override)', value: '' });

/** Claude Code's persisted effort levels (`effortLevel` in settings; verified in the
 *  2.1.296 schema: low · medium · high · xhigh — `max` exists for a session, never persisted). */
export const EFFORT_OPTIONS = ['low', 'medium', 'high', 'xhigh'] as const;

/* Claude Code accepts ALIASES — `opus`, `opus[1m]`, `sonnet` — each meaning "the latest of that
   family". They are not ids, so they never match the ladder, and an unlabelled alias surfaced in
   the picker as the raw string `opus[1m]` sitting above the real names. Naming them says what
   they actually mean, which is also why an operator would choose one: it follows the family
   rather than pinning a generation. */
const MODEL_ALIASES: Record<string, string> = {
  'opus[1m]': 'Opus (latest) — 1M context',
  opus: 'Opus (latest)',
  'sonnet[1m]': 'Sonnet (latest) — 1M context',
  sonnet: 'Sonnet (latest)',
  haiku: 'Haiku (latest)',
};

/**
 * What the guided setup should run on — AN ALIAS, on purpose.
 *
 * `opus[1m]` means "the latest Opus, 1M context" and is resolved by Claude Code itself, so it
 * cannot go stale. A pinned generation can, and the failure is not graceful: measured against
 * the real CLI, an id the catalog does not know prints `[claude-code:unrecognized_model]` and
 * refuses to start — "It may not exist or you may not have access to it". So the day a
 * generation is retired, a pinned id would hand a NEWCOMER a hard error in the one conversation
 * that writes the context every later session reads. The alias is proven on this machine:
 * operators run `"model": "opus[1m]"` in their own settings every day.
 *
 * MODEL_LADDER keeps the exact ids because the PICKER must offer specific generations — a
 * person choosing a model wants to name one. Ranking and recommending are different jobs.
 */
export const RECOMMENDED_SETUP_MODEL = { label: 'Opus (latest) — 1M context', value: 'opus[1m]' };

export function recommendedModel(): { label: string; value: string } {
  return { ...RECOMMENDED_SETUP_MODEL };
}

/**
 * How strong is the operator's pinned model, on the only scale we can defend: its FAMILY.
 *
 * `'stronger-or-equal'` and `'weaker'` are answers; `'unknown'` is a real third one and the most
 * important. An account extra (Fable carries its own quota and is described as most capable for
 * the hardest tasks) or a provider id is a DELIBERATE specialist choice we cannot rank — and
 * overriding one with a generic recommendation is worse than the problem being fixed. Absent is
 * NOT unknown: nothing pinned means the newcomer never chose, which is exactly who the
 * recommendation is for.
 */
export type PinRank = 'absent' | 'weaker' | 'stronger-or-equal' | 'unknown';

export function rankPinnedModel(pinned: string): PinRank {
  const v = (pinned || '').trim().toLowerCase();
  if (!v) return 'absent';
  /* Family, from either an alias (`opus`, `sonnet[1m]`) or a ladder id (`claude-sonnet-5`).
     Substring rather than an exact table so a new generation of a KNOWN family still ranks. */
  if (v.includes('opus')) return 'stronger-or-equal';
  if (v.includes('sonnet') || v.includes('haiku')) return 'weaker';
  return 'unknown';
}

/* #211: the framework's ladder (resolve-tier), read in the background and cached, so the picker never
   waits on a script; until the first answer, and with a framework that cannot answer, the App's own
   list stands alone, as before. */
const FW_LADDER_MAX_AGE_MS = 5 * 60_000;
let fwLadder: { models: { label: string; value: string }[]; at: number } = { models: [], at: 0 };
let fwLadderAsking = false;
/* #289: found once per run, asked again while not found (Setup installs Git Bash while the App runs). The lookup is
   asynchronous, so the picker never waits on Windows' `where bash`. */
const ladderBash = bashLookup(resolveBashAsync);
function refreshFrameworkLadder(): void {
  if (fwLadderAsking || Date.now() - fwLadder.at < FW_LADDER_MAX_AGE_MS) return;
  const root = frameworkRoot();
  const rel = root ? findHook('resolve-tier', (r) => fs.existsSync(path.join(root, r))) : undefined;
  /* Every failure keeps what the menu already shows (ladderAfterRefresh); nothing here empties it. */
  if (!root || !rel) { fwLadder = { models: fwLadder.models, at: Date.now() }; return; }
  fwLadderAsking = true;
  const hook = path.join(root, rel);
  void (async () => {
    const bash = await ladderBash();
    if (!bash) { fwLadder = { models: fwLadder.models, at: Date.now() }; return; }
    const run = (args: string[]) => new Promise<string | null>((res) =>
      execFile(bash, [hook, ...args], { timeout: 8000, windowsHide: true }, (err, out) => res(err ? null : String(out))));
    const list = await run(['--list']);
    const judgment = list === null ? null : await run(['--launch-model', 'judgment']);
    fwLadder = { models: ladderAfterRefresh(fwLadder.models, list, judgment), at: Date.now() };
  })().catch(() => { fwLadder = { models: fwLadder.models, at: Date.now() }; }).finally(() => { fwLadderAsking = false; });
}

export function modelOptions(): { label: string; value: string }[] {
  refreshFrameworkLadder();
  /* The framework's current models and their variants, ranked as the ladder ranks, then the App's names for the
     previous generations (core/modelLadder mergeLadder, the rule Glass uses too). */
  const out = mergeLadder(fwLadder.models, MODEL_LADDER);
  const cj = readJson(claudeJsonPath()) as { additionalModelOptionsCache?: unknown };
  const extra = Array.isArray(cj.additionalModelOptionsCache) ? cj.additionalModelOptionsCache : [];
  for (const o of extra) {
    const v = (o as { value?: unknown }).value;
    const l = (o as { label?: unknown }).label;
    if (typeof v === 'string' && !out.some((m) => m.value === v)) {
      out.push({ label: typeof l === 'string' && l ? `${l} — ${v.includes('[1m]') ? '1M context' : v}` : v, value: v });
    }
  }
  /* The operator's own setting, so the picker can show what is actually in force. It goes LAST,
     not first: prepending it put an unrankable value at index 0, and the setup step reads index 0
     as "the strongest model available here". Anything that needs a ranking calls
     strongestModel(); this list is for choosing from, not for ranking. */
  const current = String(readValue('model', readJson(claudeSettingsPath()), cj as Record<string, unknown>) || '');
  if (current && !out.some((m) => m.value === current)) {
    out.push({ label: MODEL_ALIASES[current] ?? current, value: current });
  }
  return out;
}

/**
 * Permission modes Claude currently accepts. All five are real (confirmed in Claude's own
 * binary), but bypassPermissions can be switched OFF server-side — offering a mode the
 * operator's account cannot use is worse than not listing it.
 */
export function permissionModes(): string[] {
  const modes = ['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions'];
  const cj = readJson(claudeJsonPath()) as { cachedStatsigGates?: Record<string, unknown> };
  if (cj.cachedStatsigGates?.tengu_disable_bypass_permissions_mode === true) {
    return modes.filter((m) => m !== 'bypassPermissions');
  }
  return modes;
}

/** The output styles the picker offers: Claude's built-ins + the operator's own. */
export function outputStyleOptions(): string[] {
  const own: string[] = [];
  try {
    for (const f of fs.readdirSync(path.join(claudeDir(), 'output-styles'))) {
      if (f.endsWith('.md')) own.push(f.replace(/\.md$/, ''));
    }
  } catch { /* none defined */ }
  return [...BUILTIN_OUTPUT_STYLES, ...own.filter((o) => !BUILTIN_OUTPUT_STYLES.includes(o))];
}

export interface ClaudeConfig {
  account: string; model: string; mode: string; remoteControl: boolean; autoUpdates: boolean;
  effort: string;            // effortLevel ('' = Claude's default for the model)
  // Claude-owned toggles surfaced in Settings (see src/core/claudeConfig.ts for the stores)
  outputStyle: string; reduceMotion: boolean; switchModelsOnFlag: boolean;
  claudeInChrome: boolean; copyOnSelect: boolean; diffPanel: boolean;
  agentPushNotif: boolean; inputNeededNotif: boolean; awaySummary: boolean; autoCompact: boolean;
}

export function claudeConfig(): ClaudeConfig {
  const st = readJson(claudeSettingsPath());
  const cj = readJson(claudeJsonPath()) as { oauthAccount?: { emailAddress?: string } };
  let autoUpdates = true;
  const r = frameworkRoot();
  if (r) {
    try {
      const md = fs.readFileSync(path.join(r, 'USER.md'), 'utf8');
      const m = md.match(/automatic updates:\s*\**\s*(yes|no|on|off|true|false)/i);
      if (m) autoUpdates = /^(yes|on|true)$/i.test(m[1]);
    } catch { /* default */ }
  }
  const user = cj as unknown as Record<string, unknown>;
  /* ALL FOUR STORES. These helpers read two, which was invisible for every key that lives in only
     one place — and wrong for the single key that lives in two. `prefersReducedMotion` exists in
     BOTH the global store and the vault's local one, so reading the wrong file was the only case
     where the wrong file gave a different answer. Everything else agreed by accident.
     The symptom was surgical: one row that would not follow `/config`, while `readStore` reported
     'local' correctly right beside it — the resolver and the reader disagreeing inside one
     module. */
  const [, , pj, lc] = claudeStores();
  const str = (id: string): string => String(readValue(id, st, user, pj, lc));
  const bool = (id: string): boolean => readValue(id, st, user, pj, lc) === true;
  return {
    account: cj?.oauthAccount?.emailAddress || '',
    // every one of these reads through the registry, so the row and the file agree
    model: str('model'),
    effort: str('effort'),
    mode: str('mode'),
    remoteControl: bool('remoteControl'),
    outputStyle: str('outputStyle'),
    reduceMotion: bool('reduceMotion'),
    switchModelsOnFlag: bool('switchModelsOnFlag'),
    claudeInChrome: bool('claudeInChrome'),
    copyOnSelect: bool('copyOnSelect'),
    diffPanel: bool('diffPanel'),
    agentPushNotif: bool('agentPushNotif'),
    inputNeededNotif: bool('inputNeededNotif'),
    awaySummary: bool('awaySummary'),
    autoCompact: bool('autoCompact'),
    autoUpdates,
  };
}

export type ClaudeConfigKey = keyof typeof CLAUDE_KEYS;

/**
 * SEED CLAUDE'S CONFIG ONCE, at first install. Never on update.
 *
 * The App's Settings panel is a MIRROR of Claude's own config — it reads Claude's files and writes
 * them back. That model only tells the truth when the keys exist: Claude writes a key only once
 * you change it, so a fresh machine has almost none of them, and anything the UI displayed for an
 * absent key was an assertion nobody had verified. That is how the Remote Control toggle showed a
 * tick over a `false` config for every operator who never touched it (2026-07-31).
 *
 * So the App states its opinion ONCE, in writing, and from then on only mirrors. After seeding
 * there is no "absent" case left to guess about for any key we seed.
 *
 * NOT ON UPDATE, and the marker is what guarantees it: re-seeding every launch would silently
 * undo the operator's own choices — turning Remote Control off would come back on at the next
 * start, which is worse than the bug this fixes. The marker lives in OUR settings, never in
 * Claude's: Claude's files belong to Claude, and a flag of ours in there would be a foreign key
 * in someone else's schema.
 */
export function seedClaudeDefaults(): { seeded: string[]; already: boolean } {
  /* The marker is read RAW from .glass/shell.json rather than through shellSettings(), which
     normalises to a typed shape and would drop a key it does not declare. */
  const r = frameworkRoot();
  let raw: Record<string, unknown> = {};
  if (r) { try { raw = JSON.parse(fs.readFileSync(path.join(r, '.glass', 'shell.json'), 'utf8')); } catch { raw = {}; } }
  /* Keys added AFTER a framework was first seeded get their own one-time pass, under the same rule
     (only when nothing is on disk): otherwise every existing install would never receive them. */
  if (raw.claudeDefaultsSeeded) {
    const late: string[] = [];
    if (!raw.claudeDefaultsSeededDiffPanel && seedDiffPanelOnce()) late.push('diffPanel');
    return { seeded: late, already: true };
  }
  /* The newcomer decision is written down the moment it is made (review, 0.14.0): the marker below creates
     shell.json, after which nothing could tell a newcomer from anyone else, and the first setting saved of any
     kind would have landed them back on the terminal. 0.13 seeded the same marker, so an upgrader has the
     file already and keeps the terminal they know. */
  const newcomer = !!r && !fs.existsSync(path.join(r, '.glass', 'shell.json'));
  if (newcomer) setShellSetting('claudeView', 'chat');
  const [settings, user, project, local] = claudeStores();
  const seeded: string[] = [];
  for (const id of seedableKeys()) {
    // Only keys with NOTHING on disk. An existing value is the operator's (or Claude's) and is
    // never overwritten — seeding fills gaps, it does not impose.
    if (isSet(id, settings, user, project, local)) continue;
    try { setClaudeConfig(id as ClaudeConfigKey, CLAUDE_KEYS[id].seed); seeded.push(id); } catch { /* skip */ }
  }
  setShellSetting('claudeDefaultsSeeded', true);
  if (seeded.includes('diffPanel') && isSet('diffPanel', ...claudeStores())) setShellSetting('claudeDefaultsSeededDiffPanel', true);
  return { seeded, already: false };
}
/* The diff panel's own one-time pass. The marker is set only once a value is really ON DISK — the
   writer refuses an empty or missing ~/.claude.json (a fresh machine before the Claude sign-in), and
   marking that as done would mean the default never lands. Returns whether it wrote. */
function seedDiffPanelOnce(): boolean {
  if (isSet('diffPanel', ...claudeStores())) { setShellSetting('claudeDefaultsSeededDiffPanel', true); return false; }   // already chosen
  try { setClaudeConfig('diffPanel' as ClaudeConfigKey, false); } catch { return false; }
  if (!isSet('diffPanel', ...claudeStores())) return false;   // not written yet — retried next launch
  setShellSetting('claudeDefaultsSeededDiffPanel', true);
  return true;
}

/** Which Claude keys are actually PRESENT on disk. The UI needs this to tell "the operator chose
 *  this" from "nobody has chosen" — a distinction that vanished when a seeded key was later RESET
 *  by `/config`, putting the App back to displaying a value it had never read. */
export function claudeConfigSetKeys(): Record<string, boolean> {
  const [settings, user, project, local] = claudeStores();
  const out: Record<string, boolean> = {};
  for (const id of Object.keys(CLAUDE_KEYS)) out[id] = isSet(id, settings, user, project, local);
  return out;
}

/** Which store each value is resolved FROM. The operator needs this: a value set for this vault
 *  behaves differently from a global one, and without saying so a global change that gets
 *  overridden locally looks like a broken toggle — which is exactly how this was discovered. */
export function claudeConfigStores(): Record<string, string> {
  const [settings, user, project, local] = claudeStores();
  const out: Record<string, string> = {};
  for (const id of Object.keys(CLAUDE_KEYS)) {
    out[id] = isSet(id, settings, user, project, local) ? readStore(id, settings, user, project, local) : '';
  }
  return out;
}

export function setClaudeConfig(key: ClaudeConfigKey, value: unknown): void {
  const spec = CLAUDE_KEYS[key as string];
  if (spec) {
    // Write to whichever store already holds the key, so an inferred store self-corrects
    // once Claude has written the value itself.
    /* Write where the value ACTUALLY lives, across all four stores — otherwise a change can be
       silently overridden by a higher-precedence store and the toggle appears to do nothing. */
    const [st, uj, pj, lc] = claudeStores();
    const store = writeStore(key as string, st, uj, pj, lc);
    const v = coerce(key as string, value);
    const mutate = (j: Record<string, unknown>) => setAt(j, spec.path, v);
    if (store === 'local') writeClaudeLocalSettings(mutate);
    else if (store === 'user') writeClaudeUserJson(mutate);
    else writeClaudeSettings(mutate);
    return;
  }
  // 'autoUpdates' is NOT Claude's — see setAutoUpdates below.
}

/**
 * Mark a directory as trusted for Claude Code, so a session launched there opens on its composer
 * instead of "Do you trust the files in this folder?".
 *
 * That dialog is why the handover looked broken. A positional prompt IS submitted when the session
 * opens straight onto its composer — but a first-run screen swallows it, and the operator lands on
 * an idle-looking session with their instruction gone. Theirs was the diagnostic detail: pressing
 * ↑ then Enter brought it back, so it had been typed into a dialog rather than sent. Nobody
 * non-technical discovers that.
 *
 * I tried watching the terminal for the composer instead, and stopped: it is a regex against
 * another product's UI, it read scrollback as if it were current state, and I could not simulate
 * it faithfully enough to trust the result. Removing the screen is deterministic where guessing at
 * it is not.
 *
 * NARROW ON PURPOSE. This is a security prompt, and it is only pre-accepted for the ONE directory
 * the operator just asked us to set up, at the moment they click the button — their own vault,
 * created by this flow. Nothing else is trusted on their behalf, and nothing happens without the
 * click.
 */
/**
 * The directory the setup session should open in, created and trusted.
 *
 * On a machine that already has a framework this is that framework, unchanged. On a VIRGIN one —
 * the case this whole flow exists for — `frameworkRoot()` is undefined, so the old guard
 * (`if (roots?.framework) trustDir(...)`) granted nothing at all, the pty fell back to `$HOME`,
 * and Claude Code asked "do you trust this folder?" for the operator's entire home directory.
 * With **"No, exit" pre-selected**, so a newcomer pressing Enter kills their own setup.
 *
 * So: create the default install path and trust THAT. Narrow (one directory, not `$HOME`), and it
 * is where `SETUP.md` clones anyway — `git clone` into an existing empty directory is fine. An
 * empty `~/aios` still reports `framework: false` from readiness (it has no `CLAUDE.md`), so Setup
 * correctly stays open.
 */
/** `partialClone`: the folder holds an interrupted clone of the framework (#290), so the setup session continues it. */
export type SetupCwdPlan = { dir: string; partialClone?: true } | { refused: string };

/**
 * Where Setup runs, decided before anything is created (#208). Two guards:
 *  - A framework path set on purpose (Settings, or GLASS_FRAMEWORK_PATH) is where Setup goes, created
 *    if missing. It never falls back to ~/aios: a copy of the App pointed at a missing framework, on a
 *    machine that already has a vault, would otherwise "set up" the operator's real vault.
 *  - Fail closed: Setup runs only in a folder that is missing, empty, or a real AIOS framework (its
 *    CLAUDE.md AND a file only the framework has: hooks/context/whoami or .claude-plugin/marketplace.json;
 *    many Obsidian vaults keep a CLAUDE.md of their own). Any other non-empty folder is refused, with one
 *    plain sentence: a notes folder needs no .obsidian to be someone's vault. The framework is never
 *    refused: Setup's later steps (GitHub help, the handover) run there.
 * Pure: the file system is passed in, so both guards are tested without touching a disk.
 */
export function planSetupCwd(o: {
  configured: string | undefined; home: string;
  isDir: (p: string) => boolean; exists: (p: string) => boolean; entries: (p: string) => number;
  /** A file's text, or undefined (read for `.git/config`). */ readText?: (p: string) => string | undefined;
  /** A folder's entry names (`.DS_Store` aside). */ names?: (p: string) => string[];
}): SetupCwdPlan {
  const c = (o.configured ?? '').trim();
  const target = c ? expandHome(c, o.home) : path.join(o.home, 'aios');
  if (o.exists(target) && !o.isDir(target)) return { refused: t('setup.refusedNotFolder', { dir: target }) };   // a file, or a path that will not stat as a folder
  if (!o.isDir(target) || o.entries(target) === 0) return { dir: target };
  const isFramework = o.exists(path.join(target, 'CLAUDE.md'))
    && (o.exists(path.join(target, 'hooks', 'context', 'whoami')) || o.exists(path.join(target, '.claude-plugin', 'marketplace.json')));
  if (isFramework) return { dir: target };
  const leftover = setupLeftover(target, o);
  if (leftover === 'clone') return { dir: target, partialClone: true };
  return leftover === 'claude' ? { dir: target } : { refused: t('setup.refusedVault', { dir: target }) };
}

/* #208, from the review: an interrupted first Setup must not leave a folder that refuses the retry. Two leftovers are
   Setup's own and safe to resume in: a clone of the framework that stopped before its files arrived (a `.git` whose
   origin is The-AIOS/aios), and a folder holding only `.claude/` (an "allow always" answered before the clone). */
function setupLeftover(target: string, o: { readText?: (p: string) => string | undefined; names?: (p: string) => string[] }): 'clone' | 'claude' | undefined {
  if (isFrameworkRemote(originUrl(o.readText?.(path.join(target, '.git', 'config')) ?? ''))) return 'clone';
  const names = o.names?.(target) ?? [];
  return names.length > 0 && names.every((n) => n === '.claude') ? 'claude' : undefined;
}

export function prepareSetupCwd(): { dir: string; partialClone: boolean } | { refused: string } {
  const plan = planSetupCwd({
    configured: storedFrameworkPath() || process.env.GLASS_FRAMEWORK_PATH, home: os.homedir(),
    isDir: (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } },
    exists: (p) => fs.existsSync(p),
    entries: (p) => { try { return fs.readdirSync(p).filter((f) => f !== '.DS_Store').length; } catch { return 1; } },   // unreadable is not empty: fail closed
    readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } },
    names: (p) => { try { return fs.readdirSync(p).filter((f) => f !== '.DS_Store'); } catch { return ['(unreadable)']; } },
  });
  if ('refused' in plan) return plan;
  try { fs.mkdirSync(plan.dir, { recursive: true }); } catch { /* fall through — trust it regardless */ }
  let real = plan.dir;
  try { real = fs.realpathSync(plan.dir); } catch { /* the literal path is the best we have */ }
  trustDirForClaude(real);
  return { dir: real, partialClone: plan.partialClone === true };
}

export function trustDirForClaude(dir: string): void {
  if (!dir) return;
  writeClaudeUserJson((j) => {
    const projects = (j.projects && typeof j.projects === 'object' ? j.projects : {}) as Record<string, Record<string, unknown>>;
    const entry = (projects[dir] && typeof projects[dir] === 'object' ? projects[dir] : {}) as Record<string, unknown>;
    entry.hasTrustDialogAccepted = true;
    projects[dir] = entry;
    j.projects = projects;
  });
}

/**
 * Automatic framework updates — an AIOS setting, written to USER.md → ## Settings, which
 * `/today` and `/close-day` read to decide whether to auto-pull when the vault is behind.
 * Nothing to do with Claude's config, which is why it is not in the CLAUDE_KEYS registry.
 *
 * The block matches what the Glass extension writes, including inserting BEFORE
 * `## Session cascade`: both surfaces edit this same file, and whichever one creates the
 * section first decides what the operator reads there forever.
 */
export function setAutoUpdates(on: boolean): void {
  const r = frameworkRoot();
  if (!r) return;
  const p = path.join(r, 'USER.md');
  let md = '';
  try { md = fs.readFileSync(p, 'utf8'); } catch { return; }
  const val = on ? 'yes' : 'no';
  if (/automatic updates:/i.test(md)) {
    md = md.replace(/(automatic updates:\**\s*)(yes|no|on|off|true|false)/i, `$1${val}`);
  } else {
    const block = `## Settings\n\n> Operator preferences Claude and AIOS read every session. Toggle them from the app's Settings.\n\n- **Automatic updates:** ${val} — when \`yes\`, \`/today\` and \`/close-day\` auto-pull framework updates when your vault is BEHIND; \`no\` = nudge only.\n\n`;
    if (/^## Session cascade/m.test(md)) md = md.replace(/^## Session cascade/m, block + '## Session cascade');
    else md = md.replace(/\s*$/, '\n') + '\n' + block;
  }
  fs.writeFileSync(p, md);
}

export function modelLabel(value: string): string {
  /* A model only the framework names (#211: Fable 5.2 before any App list knew it) is named from its id. */
  return MODEL_OPTIONS.find((m) => m.value === value)?.label ?? fwLadder.models.find((m) => m.value === value)?.label
    ?? (value ? coreModelLabel(value) : 'Default');
}

// ── workspace folders (operator-added roots beside the vault) ───────────────

/**
 * A folder too broad to be a workspace folder, and why — or null when it is fine.
 *
 * Every workspace folder gets a RECURSIVE fs.watch (the explorer's live refresh), and it also
 * widens what the App's viewer may read. With `/` in the list the main process received every
 * file event on the machine: 30–70% CPU at idle, typing lag, frozen frames (a team member's App,
 * 2026-09-23 — `/` in .glass/shell.json; removing it dropped the App to ~1%). It also let the
 * viewer open any file on the disk. The drop flow could produce it by itself: dropping a file
 * that lives directly in home or at the disk root added its PARENT as a workspace folder.
 *
 * Refused: a filesystem root, the home folder, anything above home (`/Users`), a mounted volume's
 * root, and macOS's data-volume root. A project folder INSIDE any of those is fine.
 */
export type BroadReason = 'root' | 'home' | 'aboveHome' | 'volume' | 'temporary';
export function tooBroadFolder(p: string, home: string = os.homedir(), platform: NodeJS.Platform = process.platform): BroadReason | null {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  let abs = p;
  // Resolve symlinks only on the platform we are running on (a link to `/` is still `/`).
  if (platform === process.platform) { try { abs = fs.realpathSync(p); } catch { /* keep as given */ } }
  const fold = (x: string) => {
    const r = pathMod.resolve(x);
    const trimmed = r.length > pathMod.parse(r).root.length ? r.replace(/[\\/]+$/, '') : r;
    return platform === 'win32' || platform === 'darwin' ? trimmed.toLowerCase() : trimmed;   // case-insensitive file systems
  };
  const a = fold(abs), h = fold(home);
  if (a === fold(pathMod.parse(pathMod.resolve(abs)).root)) return 'root';
  if (platform === 'darwin' && a === '/system/volumes/data') return 'root';
  if (a === h) return 'home';
  if (h.startsWith(a + pathMod.sep)) return 'aboveHome';
  if (platform === 'darwin' && /^\/volumes\/[^/]+$/.test(a)) return 'volume';
  /* A system temp folder is never a workspace: its contents vanish, and it is where a browser
     image dropped on the App lands (operator-reported 2026-09-28). */
  const temps = [os.tmpdir(), '/tmp', '/private/tmp', '/private/var/folders', '/var/folders'].map(fold);
  if (platform !== 'win32' && temps.some((t) => a === t || a.startsWith(t + pathMod.sep))) return 'temporary';
  if (platform === 'win32' && platform === process.platform && (a === fold(os.tmpdir()) || a.startsWith(fold(os.tmpdir()) + pathMod.sep))) return 'temporary';
  return null;
}

function rawWorkspaceFolders(): string[] {
  const r = frameworkRoot();
  if (!r) return [];
  try {
    const j = JSON.parse(fs.readFileSync(path.join(r, '.glass', 'shell.json'), 'utf8'));
    const arr = Array.isArray(j.workspaceFolders) ? j.workspaceFolders : [];
    return arr.filter((p: unknown): p is string => typeof p === 'string');
  } catch { return []; }
}

/** The folders in use. A too-broad entry already in the config is never watched or readable,
 *  whether or not the one-time cleanup below has run yet — this filter is the protection. */
export function workspaceFolders(): string[] {
  return rawWorkspaceFolders().filter((p) => fs.existsSync(p) && !tooBroadFolder(p));
}

/** Adds the folder, or returns why it was refused. */
export function addWorkspaceFolder(p: string): BroadReason | null {
  const why = tooBroadFolder(p);
  if (why) return why;
  const cur = workspaceFolders();
  if (!cur.includes(p)) setShellSetting('workspaceFolders' as never, [...cur, p] as never);
  return null;
}

/** Removes too-broad entries a config already carries (written before this check existed) and
 *  returns them, so the operator can be told once. Never touches anything else in the list. */
export function pruneBroadWorkspaceFolders(): string[] {
  const all = rawWorkspaceFolders();
  const broad = all.filter((p) => tooBroadFolder(p));
  if (broad.length) setShellSetting('workspaceFolders' as never, all.filter((p) => !broad.includes(p)) as never);
  return broad;
}
export function removeWorkspaceFolder(p: string): void {
  setShellSetting('workspaceFolders' as never, workspaceFolders().filter((x) => x !== p) as never);
}

/**
 * Is the app ready to RUN something? Cheap enough to call before every action — a PATH probe
 * plus three existence checks, memoized for a few seconds — because the full doctor pass is
 * far too heavy for a button click.
 *
 * This exists because an action whose prerequisite is missing used to fail in a terminal:
 * "Launch AIOS" spawned `claude …` on a machine with no Claude, and the operator got
 * `command not found` instead of being taken somewhere that could fix it.
 */
export interface Readiness {
  claude: boolean; framework: boolean; vault: boolean; signedIn: boolean; ready: boolean;
  /** 'disk' means installed but unreachable — a different problem from 'none'. */
  claudeWhere: 'path' | 'disk' | 'none';
  /** Evidence that this vault is someone's, not the shipped template. */
  personalized: boolean;
}

/** Phase 1 lives in the bundle, so a dmg install carries it. */
/**
 * Materialise the completion-banner helper and return its path.
 *
 * The banner used to be inlined into every command, so the operator's terminal opened with a
 * 700-character wall of `printf '\n\033[32m%s…'` before anything ran. It worked, and it looked
 * alarming — "intimidating" was the word, and a newcomer deciding whether to trust this thing is
 * reading that wall. A command they can recognise (`gh auth login --web`) followed by one short
 * tail is the same behaviour without the intimidation.
 */
export function bannerScript(ok: string, okSub: string, fail: string, failSub: string): string {
  const bar = '='.repeat(58);
  if (process.platform === 'win32') {
    /* No shebang and no 0o700: Windows has neither, and a `#!` line would be executed as a
       comment at best. Unlike POSIX this returns a full INVOCATION rather than a path: there is
       no `bash` to prefix it with, and a bare `.ps1` path is not universally runnable under the
       default execution policy.

       THE ARGUMENT CONTRACT, and it differs from POSIX by dialect, not by accident. The renderer
       emits `<cmd> ; <this invocation> $?` on win32 (sequential `;`, no `{ }` grouping — a brace
       group in PowerShell defines a script block and runs nothing). PowerShell's `$?` is a
       BOOLEAN, not an exit code, so the first positional argument arrives as the string 'True'
       or 'False' — never '0'. Success is therefore 'True' and everything else is failure, which
       also makes a missing or malformed argument fail safe rather than announcing a false
       victory. Boolean.ToString() is culture-invariant, so 'True' holds on a Spanish machine
       too, and PowerShell's `-eq` on strings is case-insensitive, so 'true' passes as well.
       POSIX's done.sh keeps reading `$1` as the numeric exit code, unchanged.
       The renderer half of this contract is owned elsewhere (renderer/app.js:withDoneBanner);
       this side owns the script body and its argument parsing. */
    /* psq, never JSON.stringify. These four strings are LOCALIZED and therefore adversarial in
       two separate ways, both of which a JSON double-quoted literal gets wrong: a translation
       containing `$` would be variable-expanded by PowerShell (silently, usually to nothing),
       and JSON's `\"` escaping is meaningless here — PowerShell escapes with a backtick, so an
       embedded quote would close the string early and the banner would fail to parse. Single
       quotes with the quote doubled are inert against both. */
    const psBody = `# Written by AIOS. Prints the verdict of the step that just ran.
# $Ok is PowerShell's $? for that step: 'True' when it succeeded, 'False' otherwise.
# Declared as a param so it binds the FIRST POSITIONAL ARGUMENT; do not read $args here,
# which a param block leaves empty. Defaults to 'False' so a missing verdict fails safe.
param([string]$Ok = 'False')
$bar = ${psq(bar)}
if ($Ok -eq 'True') {
  Write-Host ""; Write-Host $bar -ForegroundColor Green; Write-Host ""
  Write-Host ('   ' + ${psq(ok)}) -ForegroundColor Green; Write-Host ""
  Write-Host ('   ' + ${psq(okSub)}) -ForegroundColor Green
  Write-Host $bar -ForegroundColor Green; Write-Host ""
} else {
  Write-Host ""; Write-Host $bar -ForegroundColor Yellow; Write-Host ""
  Write-Host ('   ' + ${psq(fail)}) -ForegroundColor Yellow; Write-Host ""
  Write-Host ('   ' + ${psq(failSub)}) -ForegroundColor Yellow
  Write-Host $bar -ForegroundColor Yellow; Write-Host ""
}
`;
    try {
      const dir = runDir('setup');   // private: this file is EXECUTED (privateRun)
      /* A BOM, and it is load-bearing. These four strings are LOCALIZED, so they carry em
         dashes and accents the moment the operator is on Spanish or Portuguese — and Windows
         PowerShell 5.1 decodes a BOM-less file as the ANSI codepage, where an em dash's third
         UTF-8 byte (0x94) becomes CP1252's RIGHT DOUBLE QUOTATION MARK, which PowerShell honours
         as a string DELIMITER. Without the BOM a Spanish banner does not merely look wrong, it
         fails to parse, and the operator's step ends in a red wall instead of a verdict. */
      const out = writePrivateFile(dir, 'done.ps1', String.fromCharCode(0xFEFF) + psBody);
      return psRunHint(out);
    } catch { return ''; }
  }
  const body = `#!/bin/bash
# Written by AIOS. Prints the verdict of the step that just ran; \$1 is its exit code.
if [ "\${1:-1}" -eq 0 ]; then
  printf '\\n\\033[32m%s\\n\\n   %s\\n\\n   %s\\n%s\\033[0m\\n\\n' ${JSON.stringify(bar)} ${JSON.stringify(ok)} ${JSON.stringify(okSub)} ${JSON.stringify(bar)}
else
  printf '\\n\\033[33m%s\\n\\n   %s\\n\\n   %s\\n%s\\033[0m\\n\\n' ${JSON.stringify(bar)} ${JSON.stringify(fail)} ${JSON.stringify(failSub)} ${JSON.stringify(bar)}
fi
`;
  try {
    /* Private, because it is EXECUTED: in a shared /tmp/aios-setup another local user could have
       created the folder first and controlled what runs (privateRun). */
    return writePrivateFile(runDir('setup'), 'done.sh', body, 0o700);
  } catch { return ''; }
}

/**
 * What the caller receives. POSIX hands out the PATH — the renderer prefixes `bash` itself.
 * Windows has no bash to prefix, so it hands out a ready-to-run PowerShell invocation.
 * TODO(windows): renderer/app.js's phase-1 button still builds `bash ${xQuote(script)}`; it
 * needs a win32 branch that runs this string as-is. Out of scope here (renderer/ is not this
 * change's to touch), so the Windows button stays wired only once that lands.
 */
const phase1Invocation = (p: string): string => (process.platform === 'win32' ? psSetupRun(p) : p);

/**
 * A script from scripts/setup/ as a REAL path on disk, or '' when this build does not carry it.
 *
 * app.asar is an ARCHIVE, not a directory. Node's fs is shimmed to read inside it, so statSync said
 * the script was there and the path looked perfectly good — but the moment it was handed to a real
 * `bash`, the OS answered "Not a directory" and the whole install step did nothing. The one button
 * a newcomer must be able to press.
 * So the script is MATERIALISED to a real file on disk before its path is handed out. Reading it
 * works (that is the shim); executing it does not. Copying costs a few kilobytes and is independent
 * of electron-builder's asarUnpack config, which would otherwise have to stay in sync with this
 * path forever.
 * Its SIBLINGS are materialised alongside it: the provisioners call install-tool.* from their own
 * folder, and a phase-1 script copied to a temp dir on its own would find nothing beside it.
 */
function setupScriptPath(file: string): string {
  const dev = path.join(__dirname, '..', '..', 'scripts', 'setup', file);
  const packaged = path.join(process.resourcesPath || '', 'app.asar', 'scripts', 'setup', file);
  const unpacked = packaged.replace('app.asar', 'app.asar.unpacked');
  for (const p of [dev, unpacked]) {
    // a REAL path on disk — usable directly
    try { if (fs.statSync(p).isFile() && !p.includes('app.asar' + path.sep)) return p; } catch { /* next */ }
  }
  try {
    const body = fs.readFileSync(packaged, 'utf8');       // works: fs is shimmed for asar
    /* A private run dir (privateRun), not app.getPath('userData'): this module is deliberately
       electron-free so the doctor suite can import it outside an Electron process. Not os.tmpdir()
       either: on Linux that is the shared /tmp, and these scripts are executed. */
    /* Private, because these scripts are EXECUTED (privateRun): ~/.aios/run/setup, on every platform since #195. */
    const dir = runDir('setup');
    const out = writePrivateFile(dir, file, body, 0o700);
    for (const sib of fs.readdirSync(path.dirname(packaged))) {
      if (sib === file) continue;
      try { writePrivateFile(dir, sib, fs.readFileSync(path.join(path.dirname(packaged), sib), 'utf8'), 0o700); } catch { /* the one asked for is what matters */ }
    }
    return out;
  } catch { return ''; }
}

/**
 * The phase-1 command, or why Setup will not run it. Windows runs the PowerShell provisioner only when it and the
 * install-tool script beside it carry our signature (#265), and not when a group policy leaves PowerShell no way to
 * run a script at all; everything else keeps the bash one. `refused` is a sentence for the operator.
 */
/* ── #265: the App's own setup scripts run only with OUR signature ──
   Windows is asked (Get-AuthenticodeSignature) about the very file that will run: Valid AND the pinned thumbprint
   (core/setupSignature). The verdict is kept per file until its bytes change (sha256 in the key, not only size and
   mtime, which a writer can keep), so a doctor run asks once and an edited or replaced file is asked again. A refusal is said in words (lastSetupRefusal) and the file is never run. */
const setupSigCache = new Map<string, { key: string; v: SetupSignatureVerdict }>();
let lastSetupRefusal = '';
function sigKey(p: string): string {
  try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } catch { return ''; }
}
function noteVerdict(file: string, p: string, key: string, v: SetupSignatureVerdict): string {
  if (v !== 'unknown' && key) setupSigCache.set(p, { key, v });
  if (v === 'ok') return p;
  lastSetupRefusal = t(`setup.scriptRefused.${v}`, { file });
  console.warn(`[setup] ${file} not run: ${v}`);
  return '';
}
const isSignedSetupScript = (file: string): boolean => process.platform === 'win32' && (SIGNED_SETUP_SCRIPTS as readonly string[]).includes(file);
/** The path to run, or '' (with lastSetupRefusal set) when Windows does not vouch for it. Async: a PowerShell start. */
async function trustedSetupScriptAsync(file: string): Promise<string> {
  const p = setupScriptPath(file);
  if (!p || !isSignedSetupScript(file)) return p;
  const key = sigKey(p);
  const hit = setupSigCache.get(p);
  if (hit && key && hit.key === key) return noteVerdict(file, p, key, hit.v);
  const out = await new Promise<string | null>((res) => {
    execFile(windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-Command', authenticodeSnippet(p)], { windowsHide: true, timeout: 20000 },
      (err, o) => res(err ? null : String(o)));
  });
  return noteVerdict(file, p, key, setupSignatureVerdict(parseAuthenticode(out)));
}
/** The same, for the synchronous command builders (installToolCmd): the doctor run has usually asked already, so this
 *  reads the kept verdict; only a cold cache starts PowerShell here, once, hidden. */
function trustedSetupScript(file: string): string {
  const p = setupScriptPath(file);
  if (!p || !isSignedSetupScript(file)) return p;
  const key = sigKey(p);
  const hit = setupSigCache.get(p);
  if (hit && key && hit.key === key) return noteVerdict(file, p, key, hit.v);
  let out: string | null = null;
  try { out = execFileSync(windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-Command', authenticodeSnippet(p)], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); } catch { out = null; }
  return noteVerdict(file, p, key, setupSignatureVerdict(parseAuthenticode(out)));
}
/** Ask about both scripts in the background, so the command builders find the verdicts kept. */
export function warmSetupSignatures(): void {
  if (process.platform !== 'win32') return;
  for (const f of SIGNED_SETUP_SCRIPTS) void trustedSetupScriptAsync(f);
}

export async function phase1Script(): Promise<string | { refused: string }> {
  if (process.platform !== 'win32') {
    const p = setupScriptPath('phase1-prerequisites.sh');
    return p ? phase1Invocation(p) : '';
  }
  const pol = await psPolicyProbe();
  if (pol && setupPolicyBlocks(pol.policy, pol.managed)) return { refused: t('setup.scriptPolicyManaged') };
  const p = await trustedSetupScriptAsync('phase1-prerequisites.ps1');
  if (!p) return lastSetupRefusal ? { refused: lastSetupRefusal } : '';
  const tool = await trustedSetupScriptAsync('install-tool.ps1');   // phase 1 runs it from the same folder
  if (!tool) return lastSetupRefusal ? { refused: lastSetupRefusal } : '';
  return phase1Invocation(p);
}

/** The tools the installer ladder knows how to install. */
export type InstallableTool = 'gh' | 'git' | 'node' | 'uv' | 'python' | 'obsidian' | 'claude';

/**
 * The command that installs one missing tool by trying every way THIS machine allows, or undefined
 * when the build does not carry the installer.
 *
 * Why one script per platform instead of one command per tool: every repair used to be a single
 * method — `brew install` on a Mac, `winget install` on Windows — and a single method is a dead
 * end on exactly the machines a newcomer has. Measured on two real first installs: a Mac with no
 * Homebrew stopped at the GitHub step, and a Windows PC ended with gh installed by hand from CMD.
 * scripts/setup/install-tool.{sh,ps1} hold the ordered alternatives (package managers already
 * present, a bootstrappable one, the official checksum-verified download into the user's own
 * folder, and finally the download page), so every check shares one answer instead of each
 * inventing its own.
 *
 * `then` runs INSIDE the installer, after the tool works: that process has the new PATH, while the
 * pane that launched it does not. Running a follow-up (a login) in the pane itself is the
 * "command not found right after installing" failure both reports described.
 */
export function installToolCmd(tool: InstallableTool, then?: string): string | undefined {
  if (process.platform === 'win32') {
    const script = trustedSetupScript('install-tool.ps1');   // #265: refused unless Windows says it is ours
    return script ? `${psSetupRun(script)} -Tool ${tool}${then ? ` -Then ${psq(then)}` : ''}` : undefined;
  }
  const script = setupScriptPath('install-tool.sh');
  return script ? `bash ${shq(script)} ${tool}${then ? ` --then ${shq(then)}` : ''}` : undefined;
}

/** The shell the operator actually uses — and the one pty:spawn launches, so probes agree
 *  with what a real terminal will do. */
function operatorShell(): string {
  // Windows has no $SHELL, and %ComSpec% is cmd.exe — which none of the probes above speak.
  // PowerShell is both what this app's panes launch and what every Windows branch here assumes.
  if (process.platform === 'win32') return windowsPowerShell(process.env);
  const sh = process.env.SHELL;
  return sh && fs.existsSync(sh) ? sh : probeShell();
}

/**
 * Put ~/.local/bin on PATH, idempotently, and then PROVE the result.
 *
 * Two things this has to get right. It must not append the line twice (an operator who runs
 * a remedy twice should not end up with a duplicated profile), and it must finish by saying
 * whether the thing now works — a remedy that succeeds silently leaves the operator staring
 * at a terminal wondering whether to click the button again.
 */
function pathFixSnippet(): string {
  if (process.platform === 'win32') {
    /* The Windows remedy, same contract as the POSIX one: find where claude actually is, make a
       NEW terminal able to reach it, then PROVE it — a remedy that succeeds silently leaves the
       operator wondering whether to press the button again.
       "A new terminal" is the USER-scoped environment block in the registry, not this process's
       inherited copy, so the write goes through [Environment]::SetEnvironmentVariable(…,'User').
       Idempotent by membership, not by substring: an operator who runs it twice must not end up
       with a duplicated PATH entry (the same trap the POSIX branch's grep fell into).
       Each line is a COMPLETE statement — this is typed into a live pane, and a block split
       across lines would leave PowerShell sitting at a continuation prompt.
       ASCII ONLY, deliberately. Windows PowerShell 5.1 decodes input as the ANSI codepage, and
       an em dash's third UTF-8 byte (0x94) lands on CP1252's RIGHT DOUBLE QUOTATION MARK — which
       PowerShell accepts as a string DELIMITER. So one prose em dash silently ends a string
       early and the rest of the remedy fails to parse. Measured, not theorised. A file can carry
       a BOM to say otherwise (see bannerScript); text typed into a live pane cannot. */
    /* The directory list and the launcher names come from winClaudeDirs/WIN_CLAUDE_NAMES — the
       SAME source the doctor's disk probe reads. When these were written out by hand they drifted
       (the probe knew %LOCALAPPDATA%\Programs\claude, the remedy did not), and the operator got a
       check saying "installed but off your PATH" whose fix answered "could not find claude".
       Emitted as psq literals so a path containing an apostrophe survives. */
    const dirList = winClaudeDirs().map(psq).join(', ');
    const nameTest = WIN_CLAUDE_NAMES.map((n) => `(Test-Path (Join-Path $_ ${psq(n)}))`).join(' -or ');
    return [
      `$dirs = @(${dirList})`,
      `$dir = $dirs | Where-Object { ${nameTest} } | Select-Object -First 1`,
      `$u = [Environment]::GetEnvironmentVariable("Path","User"); if (-not $u) { $u = "" }`,
      `if (-not $dir) { Write-Host "Could not find claude on this machine - install it first, then run this again." }`
      + ` elseif (($u -split ";") -contains $dir) { Write-Host "$dir is already on your PATH" }`
      + ` else { [Environment]::SetEnvironmentVariable("Path", (($u.TrimEnd(";") + ";" + $dir).Trim(";")), "User"); Write-Host "Added $dir to your PATH" }`,
      // this pane only — the persisted write above is what a NEW terminal will read
      `if ($dir) { $env:Path = "$env:Path;$dir" }`,
      `if (Get-Command claude -ErrorAction SilentlyContinue) { Write-Host ""; Write-Host ("A new terminal can now run claude: " + (claude --version 2>$null | Select-Object -First 1)); Write-Host "Go back to Setup - this check will pass." }`
      + ` else { Write-Host ""; Write-Host "A new terminal still cannot run claude - the AIOS App's Setup will keep offering this fix." }`,
    ].join('\n');
  }
  /* Same correction as phase 1's claude_path_fix, for the same reason: this used to skip when
     `grep '.local/bin'` matched ANYTHING in the rc. On an operator with 485 lines of accumulated
     config it matched something unrelated, reported "PATH line already present", wrote nothing,
     and left claude unreachable — a true sentence and a wrong conclusion. What matters is whether
     a NEW TERMINAL can run claude, so that is what it tests, before and after.
     .zprofile is preferred: every login shell reads it, it is short, and it is where Homebrew's
     own installer writes, so it stays clear of whatever the .zshrc has accumulated. */
  const bashy = process.env.SHELL?.includes('bash');
  const rc = bashy ? '$HOME/.bash_profile' : '$HOME/.zprofile';
  const probe = bashy ? "bash -lc 'command -v claude'" : "zsh -ilc 'command -v claude'";
  return [
    `if ${probe} >/dev/null 2>&1; then echo "A new terminal can already run claude — nothing to change."; else`,
    `  if grep -qs 'export PATH=.*\.local/bin' "${rc}"; then echo "The PATH export is already in ${rc}";`,
    `  else printf '\\nexport PATH="$HOME/.local/bin:$PATH"\\n' >> "${rc}" && echo "Added ~/.local/bin to ${rc}"; fi`,
    `fi`,
    `export PATH="$HOME/.local/bin:$PATH"`,
    // prove it against a FRESH shell — this one was fixed by the export above no matter what
    // landed in any file, so testing here would always say yes
    `if ${probe} >/dev/null 2>&1; then`,
    `  echo ""; echo "A new terminal can now run claude: $(claude --version 2>/dev/null | head -1)";`,
    `  echo "Go back to Setup — this check will pass.";`,
    `else`,
    `  echo ""; echo "A new terminal still cannot run claude.";`,
    `  ${bashy ? 'bash -lc true' : 'zsh -ilc true'} 2>&1 >/dev/null | grep -m1 -E '\\.(zshrc|zprofile):[0-9]+' && echo "^ your shell startup reports this — fix that line";`,
    `fi`,
  ].join('\n');
}

/**
 * The PERSISTED PATH — Machine + User, as a NEW terminal would assemble it.
 *
 * This is the Windows shape of the POSIX lesson that a check must never out-claim the terminal
 * beside it. `process.env.Path` is the copy this app inherited at launch; an installer that ran
 * afterwards (or our own PATH remedy) writes the registry, and the running app never sees it —
 * so Setup would go on reporting "not on PATH" for a fix that had genuinely worked. .NET expands
 * the REG_EXPAND_SZ entries for us, so `%USERPROFILE%\…` arrives resolved. Short TTL because it
 * is read on the readiness poll and it costs a PowerShell launch.
 */
const winPersistedPath = ttlMemo((): string[] => {
  try {
    const out = execFileSync(windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-Command',
      "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"],
    { encoding: 'utf8', windowsHide: true, timeout: 6000, stdio: ['ignore', 'pipe', 'ignore'] });
    const dirs = out.split(';').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
    if (dirs.length) return dirs;
  } catch { /* fall back to this process's copy — stale, but better than nothing */ }
  return (process.env.Path || process.env.PATH || '').split(';').map((s) => s.trim()).filter(Boolean);
}, 10000);

/**
 * Every directory a Windows claude install lands in — ONE list, because two lists drift.
 *
 * They did: the disk probe knew about %LOCALAPPDATA%\Programs\claude and the PATH remedy did
 * not, so a claude installed there produced "installed but not on your PATH" from the check and
 * "could not find claude on this machine" from the fix offered to repair it. A dead loop with no
 * way forward, which is the exact shape of failure the POSIX branches were hardened against.
 * Both callers derive from here now, so the disagreement cannot come back.
 */
function winClaudeDirs(): string[] {
  const home = os.homedir();
  const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return [
    path.join(home, '.local', 'bin'),                 // the native install.ps1
    path.join(home, '.claude', 'local'),              // claude's own local dir
    path.join(appdata, 'npm'),                        // npm -g (the usual case)
    path.join(localApp, 'Programs', 'claude'),        // per-user program install
  ];
}

/**
 * The launcher names Windows can actually EXECUTE, in PATHEXT order.
 *
 * Extensionless `claude` is deliberately absent. npm drops `claude`, `claude.cmd` and
 * `claude.ps1` side by side, and the bare one is a POSIX shim for Git Bash that powershell.exe
 * cannot run — so accepting it reported a green "Claude Code: installed" for a machine where
 * every pane this app opens would answer "not recognized". A location we cannot hand to a pane
 * is not a location.
 */
const WIN_CLAUDE_NAMES = ['claude.exe', 'claude.cmd', 'claude.bat', 'claude.ps1'];

function winClaudeCandidates(): string[] {
  return winClaudeDirs().flatMap((d) => WIN_CLAUDE_NAMES.map((n) => path.join(d, n)));
}

/**
 * claudeLocation, Windows lane. Same three states with the same meanings — the difference is
 * only in what "on PATH" is made of: a PATHEXT-style name sweep over the persisted PATH rather
 * than a shell probe, because there is no rc file to source and no interactive-vs-login split.
 * A binary on disk whose directory IS in the persisted PATH counts as reachable, for exactly the
 * POSIX reason: a NEW TERMINAL WILL RUN IT, which is the only thing "on PATH" promises.
 */
function claudeLocationWin(cmd: string): { where: 'path' | 'disk' | 'none'; bin: string } {
  const dirs = winPersistedPath();
  /* PATHEXT order, and EXECUTABLE EXTENSIONS ONLY — no extensionless fallback. npm installs
     `claude`, `claude.cmd` and `claude.ps1` side by side, and the bare one is a bash shim that
     powershell.exe cannot execute; accepting it turned a machine where no pane can run claude
     into a green PASS. `claude` typed at a prompt resolves through PATHEXT to the .cmd, so that
     is what "where claude is" has to mean. */
  const exts = ['.exe', '.cmd', '.bat', '.ps1'];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, cmd + e);
      try { if (fs.statSync(p).isFile()) return { where: 'path', bin: p }; } catch { /* next */ }
    }
  }
  const onPath = new Set(dirs.map((d) => d.replace(/[\\/]+$/, '').toLowerCase()));
  for (const p of winClaudeCandidates()) {
    try { if (!fs.statSync(p).isFile()) continue; } catch { continue; }
    return onPath.has(path.dirname(p).toLowerCase()) ? { where: 'path', bin: p } : { where: 'disk', bin: p };
  }
  return { where: 'none', bin: '' };
}

/**
 * Where Claude Code actually is. Observed on a real newcomer machine: the official installer
 * SUCCEEDS, puts the binary at ~/.local/bin/claude, and then prints a shell one-liner for the
 * operator to paste because it does not add ~/.local/bin to PATH itself.
 *
 * So "not on PATH" and "not installed" are different states with different fixes, and
 * conflating them told an operator who had just installed Claude that Claude was missing.
 */
export function claudeLocation(): { where: 'path' | 'disk' | 'none'; bin: string; rcBroken?: string } {
  const cmd = shellSettings().claudeCmd;
  if (process.platform === 'win32') return claudeLocationWin(cmd);
  let rcBroken = '';
  try {
    /* Probe the way a REAL TERMINAL resolves commands, which is not the same as a login shell.
       Measured, after the earlier note here got it wrong: zsh reads ~/.zshrc only for
       INTERACTIVE shells, and .zshrc is exactly where Claude's installer and our own PATH
       remedy write. So `zsh -lc` could not see a fix that had genuinely worked — the remedy
       printed "Claude is ready", a new terminal ran claude fine, and the doctor went on
       reporting "not on PATH" with no way forward. A check that contradicts the terminal beside
       it is worse than no check: the operator is told the thing they just fixed is still broken.
         zsh -lc  'command -v aiosmarker' → not found
         zsh -ilc 'command -v aiosmarker' → ~/bin/aiosmarker
       Non-interactive first because it is faster and catches a system-PATH install; interactive
       second because it is what the pty actually is. */
    const sh = operatorShell();
    /* THREE forms, because one of them keeps being wrong on somebody else's machine. The rule the
       operator sees is simple — "a new terminal can run claude" — and each form fails differently:
         -lc            misses ~/.zshrc entirely (zsh reads it only when interactive)
         -lc + source   reads it WITHOUT needing a tty, which an -i shell can require
         -ilc           closest to a real terminal, but an interactive shell with no tty can exit
                        non-zero on some rc files, and a throw here reads as "not installed"
       Reported twice now as "the terminal found claude, Setup still says it is not on PATH" —
       which is the worst shape a check can take: it contradicts the evidence in front of the
       operator and leaves no way forward. */
    const rc = process.env.SHELL?.includes('bash') ? '~/.bash_profile' : '~/.zshrc';
    for (const args of [
      ['-lc', `command -v ${cmd}`],
      ['-lc', `[ -f ${rc} ] && . ${rc} >/dev/null 2>&1; command -v ${cmd}`],
      ['-ilc', `command -v ${cmd}`],
    ]) {
      try {
        const found = execFileSync(sh, args, { encoding: 'utf8', windowsHide: true, timeout: 6000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        const hit = found.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('/')).pop();
        if (hit) return { where: 'path', bin: hit };
      } catch { /* try the next form */ }
    }
    /* Is the operator's own shell startup BROKEN? This is not a corner case: an accumulated
       .zshrc is often hundreds of lines, and zsh treats an unmatched glob as fatal — one bad
       line discards everything after it. Observed as `.zshrc:485: no matches found: *buddy*`,
       which silently threw away the PATH export appended at the end of that same file.
       It matters here because it decides whether the rc scan below can be trusted at all. */
    try {
      const errOut = execFileSync(sh, ['-ilc', 'true'], { encoding: 'utf8', windowsHide: true, timeout: 6000, stdio: ['ignore', 'ignore', 'pipe'] });
      void errOut;
    } catch (e) {
      const msg = String((e as { stderr?: Buffer }).stderr ?? '');
      const m = /(\.[a-z_]+):(\d+):(.*)/.exec(msg);
      if (m) rcBroken = `${m[1]}:${m[2]}${m[3] ? ' —' + m[3].slice(0, 60) : ''}`;
    }
  } catch { /* fall through to the disk probe */ }
  for (const p of [
    path.join(os.homedir(), '.local', 'bin', 'claude'),
    path.join(os.homedir(), '.claude', 'local', 'claude'),
  ]) {
    try {
      if (!fs.statSync(p).isFile()) continue;
      /* On disk. Before calling it unreachable — the verdict that stalls setup — check whether the
         operator's own shell startup files put its directory on PATH. If they do, a new terminal
         WILL run claude, which is the only thing "on PATH" is meant to mean. Every probe above
         spawns a shell and can be defeated by that shell's environment; this reads the file the
         installer actually wrote, so it cannot disagree with the terminal the operator is looking
         at. Reported twice as "the terminal says found, Setup says not on PATH". */
      const dir = path.dirname(p);
      const rel = dir.replace(os.homedir(), '$HOME');
      for (const f of ['.zshrc', '.zprofile', '.bash_profile', '.profile']) {
        try {
          const text = fs.readFileSync(path.join(os.homedir(), f), 'utf8');
          if (!text.includes(dir) && !text.includes(rel)) continue;
          /* The directory IS named in a startup file — but only trust that if the file actually
             runs to completion. This is the correction to my own fix: scanning the rc turned a
             false negative into a FALSE POSITIVE on the one machine that mattered, reporting
             "on PATH" while the terminal beside it said "command not found", because the rc
             died at line 485 and never reached the export. An rc that aborts is worse than one
             that says nothing, and a check must not out-claim the shell it describes. */
          if (rcBroken) return { where: 'disk', bin: p, rcBroken };
          return { where: 'path', bin: p };
        } catch { /* no such rc */ }
      }
      return rcBroken ? { where: 'disk', bin: p, rcBroken } : { where: 'disk', bin: p };
    } catch { /* next */ }
  }
  return { where: 'none', bin: '' };
}

function readinessUncached(): Readiness {
  const loc = claudeLocation();
  // on disk but not on PATH is NOT ready: a spawned login shell still cannot run `claude`
  const claude = loc.where === 'path';
  const r = frameworkRoot();
  const v = vaultRoot();
  /* A DIRECTORY IS NOT A FRAMEWORK. `frameworkRoot()` only proves the path resolves, so an empty
     or half-cloned `~/aios` — a failed clone leaves exactly that behind — reported framework: true.
     The doctor already knew better and looked for CLAUDE.md; readiness did not, and the two
     disagreed. Same marker as the doctor's check, so there is one definition of "is there a
     framework" rather than one per caller. */
  const framework = !!r && fs.existsSync(path.join(r, 'CLAUDE.md'));
  const vault = !!v && v !== r;   // vaultRoot() falls back to the framework root when absent
  const cj = readJson(claudeJsonPath()) as { oauthAccount?: { emailAddress?: string } };
  const signedIn = !!cj?.oauthAccount?.emailAddress;
  /* Reported ALONGSIDE `ready`, deliberately not folded into it. `ready` answers "can a claude
     command run at all" — the four mechanical facts. `personalized` answers "should it" — a
     ritual on a template vault runs perfectly and produces a plan for a person who does not
     exist yet. Two different questions, so two fields: the gate can refuse a ritual while the
     setup session itself, which needs the same four facts, still passes. */
  const personalized = personalization().ok;
  return { claude, claudeWhere: loc.where, framework, vault, signedIn, personalized, ready: claude && framework && vault && signedIn };
}
export const readiness = ttlMemo(readinessUncached, 4000);

// ── frequent tasks (defaults ported from the extension + vault state merge) ──

export interface FreqTaskLite { id: string; label: string; kind: string; target: string; hint: string; assignment?: string; }

// Labels/hints localized at call time (see frequentTasks()); targets stay literal.
const DEFAULT_TASK_SPECS: { id: string; kind: string; target: string }[] = [
  { id: 'email', kind: 'agent', target: 'email-drafter' },
  { id: 'post', kind: 'agent', target: 'content-writer' },
  { id: 'deck', kind: 'agent', target: 'deck-builder' },
  { id: 'research', kind: 'agent', target: 'market-researcher' },
  { id: 'meeting', kind: 'agent', target: 'meeting-prepper' },
  { id: 'clarity', kind: 'agent', target: 'decision-journaler' },
  { id: 'ingest', kind: 'command', target: 'ingest' },
  { id: 'infographic', kind: 'skill', target: 'infographic-builder' },
];
/* The defaults Glass ships that the App does not (its "about me" prompts). The App never offers
   them; they are named only so a persona can record them as removed in the shared state file. */
const GLASS_ONLY_TASK_IDS = ['bio-event', 'infographic-me', 'infographic-become', 'who-for-audience', 'elevator-pitch', 'whats-changed', 'podcast-intro', 'values'];
function defaultTasks(): FreqTaskLite[] {
  return DEFAULT_TASK_SPECS.map((s) => ({ ...s, label: t('freq.' + s.id), hint: t('freq.' + s.id + 'Hint') }));
}

export function frequentTasks(): FreqTaskLite[] {
  const r = frameworkRoot();
  let saved: FreqTaskLite[] | undefined;
  let removed: string[] = [];
  if (r) {
    try {
      const st = JSON.parse(fs.readFileSync(path.join(r, '.glass', 'state.json'), 'utf8'));
      saved = st['aios.frequentTasks.v1'];
      removed = st['aios.frequentTasks.removed.v1'] || [];
    } catch { /* none */ }
  }
  const rm = new Set(removed);
  const base = saved ? [...saved] : [];
  const have = new Set(base.map((x) => x.id));
  for (const d of defaultTasks()) if (!have.has(d.id) && !rm.has(d.id)) base.push(d);
  return base;
}

/**
 * Add and remove frequent tasks. Both write the SAME two keys the Glass extension uses in
 * `.glass/state.json`, so the two surfaces share one list rather than each keeping its own:
 * edit it here and it is there, and vice versa.
 *
 * `removed` matters more than it looks: deleting a DEFAULT has to be recorded, or the merge
 * in frequentTasks() helpfully puts it back on the next read and the delete looks broken.
 */
export function addFrequentTask(task: { label: string; kind: string; target: string; hint?: string; assignment?: string }): FreqTaskLite[] {
  const label = String(task.label || '').trim();
  const target = String(task.target || '').trim();
  if (!label || !target) return frequentTasks();
  const list = frequentTasks();
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'task';
  list.push({
    id: `u-${slug}-${list.length}`,          // the same id shape Glass writes
    label, kind: String(task.kind || 'prompt'), target,
    hint: String(task.hint || task.assignment || target).slice(0, 70),
    ...(task.assignment ? { assignment: String(task.assignment) } : {}),
  });
  setGlassState('aios.frequentTasks.v1', list);
  return frequentTasks();
}

export function removeFrequentTask(id: string): FreqTaskLite[] {
  const keep = frequentTasks().filter((x) => x.id !== id);
  setGlassState('aios.frequentTasks.v1', keep);
  // record it, so a removed DEFAULT is not re-merged on the next read
  const removed: string[] = (glassState()['aios.frequentTasks.removed.v1'] as string[] | undefined) || [];
  if (!removed.includes(id)) setGlassState('aios.frequentTasks.removed.v1', [...removed, id]);
  return frequentTasks();
}

// ── agent suggestions (ported from goWithAgents — both agent- and command-routed) ──

export interface AgentSuggestion { task: string; agent?: string; command?: string; url?: string; raw: string; }

export function listAgentSuggestions(): AgentSuggestion[] {
  const note = todaysNote();
  if (!note) return [];
  let md = '';
  try { md = fs.readFileSync(note, 'utf8'); } catch { return []; }
  // The badge, the picker and the card all read this list — they cannot disagree. Map the Glass-shaped
  // suggestion to the renderer's contract (single agent + url alias).
  return parseAgentSection(md).map((s) => ({
    task: s.task,   // whole: it is what the session is told
    agent: s.agents[0],
    command: s.command,
    url: s.arg,
    raw: s.raw,
  }));
}

// ── the "Needs you" inbox — consolidated attention + STATEFUL dismissal ──────
//
// One pulse card gathers everything waiting on the operator: sessions blocked
// on input, open go-with-agents suggestions, the active nudge, and (composed
// async by panelHost) the framework-update badge. Dismissal is stateful via
// the pure keying model in src/core/inbox.ts: dismissing hides an item UNTIL
// it changes again (the dismissal stores the item's change signature and
// auto-expires the moment the live signature differs). Persisted in
// `.glass/state.json`, so it roams with the vault like the sort prefs.

// ── starter packs (persona → a preseeded Home) ──────────────────────────────
//
// The Onboarding "starter" step: pick who you are — personal/family vs
// founder/operator — and the pack preselects frequent tasks (from
// DEFAULT_TASK_SPECS, so labels stay localized) + suggests 2–3 agents + seeds
// `.glass/state.json`, so a fresh Home shows the operator's buttons on day
// one. Persona content lives as a small JSON per persona (src/main/personas/).

export interface StarterPack { id: string; tasks: string[]; agents: string[]; }

const STARTER_PACKS: StarterPack[] = [personaPersonal as StarterPack, personaFounder as StarterPack];
const STARTER_KEY = 'aios.starterPack.v1';

export function starterPacks(): StarterPack[] {
  return STARTER_PACKS.map((p) => ({ id: p.id, tasks: [...p.tasks], agents: [...p.agents] }));
}

export function starterPackState(): { id: string; at: string; agents?: string[] } | null {
  const raw = glassState()[STARTER_KEY];
  return raw && typeof raw === 'object' ? (raw as { id: string; at: string; agents?: string[] }) : null;
}

/** Apply a persona: seed the frequent-task state so Home shows the operator's
 *  buttons. `skip` records the choice without seeding (the step passes empty).
 *  Idempotent — re-applying re-seeds. Returns what was seeded, or null for an
 *  unknown id. */
export function applyStarterPack(id: string): { id: string; tasks: number; agents: string[] } | null {
  const iso = todayLocalIso();
  if (id === 'skip') {
    setGlassState(STARTER_KEY, { id: 'skipped', at: iso });
    return { id: 'skipped', tasks: 0, agents: [] };
  }
  const pack = STARTER_PACKS.find((p) => p.id === id);
  if (!pack) return null;
  const byId = new Map(defaultTasks().map((d) => [d.id, d]));
  const tasks = pack.tasks.map((tid) => byId.get(tid)).filter((x): x is FreqTaskLite => !!x);
  setGlassState('aios.frequentTasks.v1', tasks);
  // remove every non-pack default, Glass's too: the two surfaces share this file, and a
  // default Glass ships that is not recorded as removed comes back there on its next read
  const allDefaults = [...new Set([...DEFAULT_TASK_SPECS.map((s) => s.id), ...GLASS_ONLY_TASK_IDS])];
  setGlassState('aios.frequentTasks.removed.v1', allDefaults.filter((tid) => !pack.tasks.includes(tid)));
  setGlassState(STARTER_KEY, { id: pack.id, at: iso, agents: [...pack.agents] });
  return { id: pack.id, tasks: tasks.length, agents: [...pack.agents] };
}

// ── Agent/Skill Designer (compose in src/core/designer.ts — this is the fs glue) ──

export interface DesignerEntry { name: string; description: string; group: string; path: string; custom: boolean; }
/** `found`: there is an AIOS folder. An empty list without it means something else than an empty list with it (#422). */
export interface DesignerCatalog {
  found: boolean;
  list: DesignerEntry[];
  /** The operator's own agent files that are not in `list` because they have no `agent` tag, as paths inside agents/custom (#488). */
  untagged?: string[];
}

/**
 * Read one of the operator's own units back into the Designer's fields, so "update mine"
 * starts from what's actually there instead of a blank Instructions box (the catalog only
 * carries name + description — the body lives in the file).
 *
 * agent/skill → the markdown BELOW the frontmatter is the instruction text.
 * plugin      → a folder, so there is no single body: summarise the manifest + the
 *               commands it ships, which is what an operator would want to amend.
 */
export function designerRead(relPath: string): { description: string; body: string } | null {
  const root = frameworkRoot();
  if (!root || !relPath || relPath.includes('..')) return null;
  const abs = path.join(root, relPath);
  if (!abs.startsWith(root)) return null;             // never read outside the framework
  try {
    if (fs.statSync(abs).isDirectory()) {             // a plugin
      let description = '';
      try {
        const man = JSON.parse(fs.readFileSync(path.join(abs, '.claude-plugin', 'plugin.json'), 'utf8'));
        description = String(man?.description || '');
      } catch { /* manifest may be absent */ }
      let cmds: string[] = [];
      try { cmds = fs.readdirSync(path.join(abs, 'commands')).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')); } catch { /* none */ }
      const body = cmds.length ? `Commands it ships: ${cmds.join(', ')}.` : '';
      return { description, body };
    }
    const raw = fs.readFileSync(abs, 'utf8');
    const fm = parseFrontmatter(raw);
    // drop the leading --- … --- block; what remains is the instruction body
    const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    return { description: String(fm.description || ''), body };
  } catch { return null; }
}

/**
 * The Designer's catalog for one kind: every unit the operator can borrow the SHAPE of
 * (bundled) or UPDATE (their own, under `custom/`). The app reads; `aios-builder` writes.
 * Paths come back relative to the framework root — that's what the brief quotes.
 */
export function designerCatalog(kind: string): DesignerCatalog {
  const root = frameworkRoot();
  if (!root || !fs.existsSync(path.join(root, 'CLAUDE.md'))) return { found: false, list: [] };   // readiness()'s marker, read fresh
  if (kind !== 'agent') return { found: true, list: designerEntries(root, kind) };
  /* Both lists from one reading made now, not from the 5-second memory: the operator adds the tag and looks again (#488). */
  const { agents, untagged } = scanAgents(), mine = 'agents/custom/';
  const left = untagged.map((f) => catalogPlace(root, f, path.sep).path).filter((p) => p.startsWith(mine)).map((p) => p.slice(mine.length));
  const list = agents.map((a) => ({ name: a.name, description: a.description, group: a.group, ...catalogPlace(root, a.filePath, path.sep) }));
  return { found: true, list, ...(left.length ? { untagged: left } : {}) };
}

function designerEntries(root: string, kind: string): DesignerEntry[] {
  const place = (abs: string) => catalogPlace(root, abs, path.sep);
  if (kind === 'skill') {
    return discoverSkills().map((s) => ({ name: s.name, description: s.description, group: s.group, ...place(s.filePath) }));
  }
  if (kind === 'command') {
    // A command is a file INSIDE a plugin (`<plugin>/commands/<name>.md`) — so list the
    // commands, labelled the way the operator invokes them (`/plugin:name`), not the
    // plugin folders. Only custom ones are editable.
    const out: DesignerEntry[] = [];
    const scanPlugin = (pluginRel: string, handle: string, custom: boolean): void => {
      let files: string[] = [];
      try { files = fs.readdirSync(path.join(root, pluginRel, 'commands')); } catch { return; }
      for (const f of files) {
        if (!f.endsWith('.md') || f.startsWith('_')) continue;
        const slug = f.replace(/\.md$/, '');
        const p = path.join(pluginRel, 'commands', f);
        let description = '';
        try { description = String(parseFrontmatter(fs.readFileSync(path.join(root, p), 'utf8')).description || ''); } catch { /* fine */ }
        out.push({ name: `${handle}:${slug}`, description, group: custom ? 'custom' : handle, path: place(path.join(root, p)).path, custom });
      }
    };
    for (const [dir, custom] of [['plugins', false], [path.join('plugins', 'custom'), true]] as const) {
      let names: string[] = [];
      try { names = fs.readdirSync(path.join(root, dir)); } catch { continue; }
      for (const n of names) {
        if (n.startsWith('.') || n === 'custom') continue;
        const p = path.join(dir, n);
        try { if (!fs.statSync(path.join(root, p)).isDirectory()) continue; } catch { continue; }
        scanPlugin(p, n, custom);
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  return [];
}

/** The operator's own plugin handles — a new command joins one rather than minting another. */
export function customPluginHandles(): string[] {
  const root = frameworkRoot();
  if (!root) return [];
  try {
    return fs.readdirSync(path.join(root, 'plugins', 'custom'))
      .filter((n) => !n.startsWith('.') && !n.startsWith('_'))
      .filter((n) => { try { return fs.statSync(path.join(root, 'plugins', 'custom', n)).isDirectory(); } catch { return false; } });
  } catch { return []; }
}

// ── file index for quick-open (allowed roots, capped) ───────────────────────

export interface IndexedFile { name: string; path: string; root: string; }

// ── git status for the explorer (live M/U/A/D markers) ──────────────────────

const GIT_ALWAYS_HIDE = new Set(['node_modules', 'out', 'dist', '.git', '.DS_Store', '.venv', '__pycache__']);

/** Nearest ancestor (incl. self) holding a `.git` — the repo root, or undefined. */
function repoRootOf(dir: string): string | undefined {
  let d = dir;
  for (let i = 0; i < 40; i++) {
    try { if (fs.existsSync(path.join(d, '.git'))) return d; } catch { /* keep walking */ }
    const parent = path.dirname(d);
    if (parent === d) break;
    d = parent;
  }
  return undefined;
}

const repoListCache = new Map<string, { at: number; repos: string[] }>();
const repoListInflight = new Map<string, Promise<string[]>>();
/** Repos under a root: the root itself if it's (in) a repo, else a bounded scan for nested
 *  `.git`s (a non-repo container like `~/code`). Cached ~20s. ASYNC: the scan used to walk six
 *  levels with sync readdir + stat, on the main process, every 20s. */
async function reposUnder(rootPath: string): Promise<string[]> {
  const own = repoRootOf(rootPath);
  if (own) return [own];
  const c = repoListCache.get(rootPath);
  const now = Date.now();
  if (c && now - c.at < 20000) return c.repos;
  const running = repoListInflight.get(rootPath);
  if (running) return running;
  const scan = (async () => {
    const repos: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 6) return;
      let ents: fs.Dirent[] = [];
      try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (!e.isDirectory() || GIT_ALWAYS_HIDE.has(e.name) || e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        let isRepo = false;
        try { await fs.promises.access(path.join(full, '.git')); isRepo = true; } catch { /* not a repo */ }
        if (isRepo) repos.push(full);
        else await walk(full, depth + 1);
      }
    };
    await walk(rootPath, 0);
    repoListCache.set(rootPath, { at: Date.now(), repos });
    return repos;
  })().finally(() => repoListInflight.delete(rootPath));
  repoListInflight.set(rootPath, scan);
  return scan;
}

/* ── git status that never freezes the App ────────────────────────────────────
   It used to be execFileSync with a 4s timeout, asked for every 4s by the explorer. A repo
   where `git status` takes 8s (43 GB of media, operator-reported 2026-09-23) therefore held the
   main process for 4s, timed out, cached nothing useful, and was asked again: the App was frozen
   most of the time, with typing lag and stalled terminals. Now:
     · it runs in the background — the main process keeps serving the window meanwhile;
     · one run at a time per repo — a slow repo is never stacked up;
     · a repo is re-checked as often as it can afford: every 2s when git answers fast, and ten
       times its own duration (30s–5min) when it doesn't;
     · a run that takes over 30s marks the repo too slow: its markers are dropped and it is
       re-tried every 5 minutes, and the operator is told once which repo and why. */
export const GIT_STATUS_TIMEOUT_MS = 30_000;
const GIT_ANSWER_WAIT_MS = 800;   // how long a request waits for a FRESH answer before using the last one

/** How long to wait between `git status` runs for a repo, given how long the last one took. */
export function gitRefreshInterval(lastMs: number, tooSlow: boolean): number {
  if (tooSlow) return 5 * 60_000;
  if (lastMs < 500) return 2000;
  return Math.min(5 * 60_000, Math.max(30_000, lastMs * 10));
}

type GitRunner = (repo: string, cb: (err: (Error & { killed?: boolean }) | null, out: string) => void) => void;
let runGitStatus: GitRunner = (repo, cb) => {
  execFile(gitBin(), ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8', windowsHide: true, timeout: GIT_STATUS_TIMEOUT_MS, maxBuffer: 1 << 22 },
    (err, out) => cb(err as (Error & { killed?: boolean }) | null, String(out ?? '')));
};
/** Tests only: swap the git runner (and clear state). */
export function __setGitRunnerForTest(r: GitRunner | null): void {
  runGitStatus = r ?? runGitStatus;
  repoState.clear(); repoListCache.clear(); gitSnapCache = null;
}

function parsePorcelain(repoRoot: string, out: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const line of out.split('\n')) {
    if (line.length < 4) continue;
    const xy = line.slice(0, 2);
    let p = line.slice(3);
    if (p.includes(' -> ')) p = p.split(' -> ')[1];
    p = p.replace(/^"(.*)"$/, '$1').replace(/\/$/, '');
    const abs = path.join(repoRoot, p);
    const code = xy.includes('?') ? 'U' : xy.includes('A') ? 'A' : xy.includes('D') ? 'D' : xy.includes('R') ? 'R' : 'M';
    files.set(abs, code);
  }
  return files;
}

interface RepoState { files: Map<string, string>; at: number; ms: number; tooSlow: boolean; inflight?: Promise<void>; }
const repoState = new Map<string, RepoState>();

function refreshRepo(repo: string): Promise<void> {
  let st = repoState.get(repo);
  if (!st) { st = { files: new Map(), at: 0, ms: 0, tooSlow: false }; repoState.set(repo, st); }
  if (st.inflight) return st.inflight;
  const s0 = st;
  const t0 = Date.now();
  s0.inflight = new Promise<void>((resolve) => {
    runGitStatus(repo, (err, out) => {
      s0.ms = Date.now() - t0; s0.at = Date.now(); s0.inflight = undefined;
      if (err) {
        s0.tooSlow = !!err.killed;          // killed = hit the timeout; other errors = not a repo right now
        s0.files = new Map();
      } else {
        s0.tooSlow = false;
        s0.files = parsePorcelain(repo, out);
      }
      resolve();
    });
  });
  return s0.inflight;
}

/** The latest status for a repo. Starts a run when one is due, waits a moment for it, and
 *  otherwise answers with the last known state — never blocks. */
async function gitStatusOne(repo: string): Promise<RepoState> {
  const st = repoState.get(repo);
  const due = !st || (!st.inflight && Date.now() - st.at >= gitRefreshInterval(st.ms, st.tooSlow));
  const run = due ? refreshRepo(repo) : st?.inflight;
  if (run) await Promise.race([run, new Promise((r) => setTimeout(r, GIT_ANSWER_WAIT_MS))]);
  return repoState.get(repo)!;
}

export interface GitSnapshot { files: Record<string, string>; dirty: string[]; repos: string[]; slow: string[]; }
/** A snapshot the renderer reconciles onto rendered rows: changed files (abs→code)
 *  + every ancestor folder up to each root (dirty), + the roots covered. */
// #40 The whole snapshot is TTL-cached: explorer paints and fs watcher events both ask for
// status repeatedly, and one short-lived snapshot serves them all. (Since 0.9.9 nothing in this
// path blocks the main process either: see "git status that never freezes the App" above.)
let gitSnapCache: { key: string; at: number; snap: GitSnapshot } | null = null;
/* Changed LINE RANGES for one file, for the editor's gutter — `git diff -U0` gives hunk
   headers with no context, so `@@ -a,b +c,d @@` maps straight onto working-file lines.
   Both diffs are read: unstaged AND --cached, because a file can be partly staged and the
   operator wants to see everything not yet committed, not everything not yet staged.
   An untracked file reports its whole length as added — the honest answer, and cheap.
   Cached for 2s like gitStatusOne, since the gutter repaints on every keystroke. */
const diffCache = new Map<string, { at: number; ranges: Array<[number, number]> }>();
export function gitDirtyLines(absFile: string): Array<[number, number]> {
  const now = Date.now();
  const hit = diffCache.get(absFile);
  if (hit && now - hit.at < 2000) return hit.ranges;
  const ranges: Array<[number, number]> = [];
  const root = repoRootOf(path.dirname(absFile));
  if (!root) { diffCache.set(absFile, { at: now, ranges }); return ranges; }
  const rel = path.relative(root, absFile);
  const run = (args: string[]): string => {
    try { return execFileSync(gitBin(), ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 1 << 22 }); }
    catch { return ''; }
  };
  // untracked → every line is new
  const tracked = run(['ls-files', '--error-unmatch', '--', rel]).trim().length > 0;
  if (!tracked) {
    try {
      const n = fs.readFileSync(absFile, 'utf8').split('\n').length;
      ranges.push([1, Math.max(1, n)]);
    } catch { /* unreadable — no marks */ }
    diffCache.set(absFile, { at: now, ranges });
    return ranges;
  }
  for (const args of [['diff', '-U0', '--', rel], ['diff', '-U0', '--cached', '--', rel]]) {
    for (const line of run(args).split('\n')) {
      // @@ -12,3 +12,4 @@  → the +side is the working file. A count of 0 means a pure
      // DELETION at that point: mark the surviving line so the change is still visible.
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      ranges.push(count === 0 ? [Math.max(1, start), Math.max(1, start)] : [start, start + count - 1]);
    }
  }
  diffCache.set(absFile, { at: now, ranges });
  return ranges;
}

export async function gitStatusForRoots(roots: string[]): Promise<GitSnapshot> {
  const key = roots.join(' ');
  const now = Date.now();
  if (gitSnapCache && gitSnapCache.key === key && now - gitSnapCache.at < 4000) return gitSnapCache.snap;
  const snap = await computeGitStatusForRoots(roots);
  gitSnapCache = { key, at: Date.now(), snap };
  return snap;
}
async function computeGitStatusForRoots(roots: string[]): Promise<GitSnapshot> {
  const files: Record<string, string> = {};
  const dirty = new Set<string>();
  const covered: string[] = [];
  const slow = new Set<string>();   // a repo reached from two roots is still one repo
  const ignored = ignoreMatchers(shellSettings().ignorePaths);
  // A file under an ignored path segment (e.g. `_archive/…`) contributes no
  // status and no dirty propagation — so ignored folders never raise a
  // pending-commit bubble on themselves or their ancestors.
  // Separator-agnostic: Windows paths arrive with backslashes, so splitting on '/' alone left
  // the whole relative path as ONE segment and no ignore rule could ever match it.
  const underIgnored = (abs: string, root: string): boolean =>
    abs.slice(root.length).replace(/^[\\/]+/, '').split(/[\\/]/).some((seg) => ignored.some((re) => re.test(seg)));
  for (const root of roots) {
    covered.push(root);
    const repos = await reposUnder(root);
    const states = await Promise.all(repos.map((r) => gitStatusOne(r).then((st) => [r, st] as const)));
    for (const [r, st] of states) {
      if (st.tooSlow) slow.add(r);
      for (const [abs, code] of st.files) {
        if (underIgnored(abs, root)) continue;
        files[abs] = code;
        for (let d = path.dirname(abs); d.startsWith(root) && d.length >= root.length; d = path.dirname(d)) {
          dirty.add(d);
          if (d === root) break;
        }
      }
    }
  }
  return { files, dirty: [...dirty], repos: covered, slow: [...slow] };
}

// ── plugins / marketplace (the AIOS Partner Network) ────────────────────────
//
// The shell is glass: it never reimplements `claude plugin`. It READS Claude
// Code's own plugin state (installed_plugins.json / known_marketplaces.json)
// and surfaces a curated catalog (the-aios.org/plugins — plugins + credentials,
// vendors + coaches). Install/update runs the real CLI in a visible terminal.

export interface InstalledPlugin { id: string; name: string; marketplace: string; version: string; updatedAt: string; }

export function installedPlugins(): InstalledPlugin[] {
  const p = path.join(claudeDir(), 'plugins', 'installed_plugins.json');
  let raw: { plugins?: Record<string, Array<{ version?: string; lastUpdated?: string }>> };
  try { raw = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return []; }
  const out: InstalledPlugin[] = [];
  for (const [id, entries] of Object.entries(raw.plugins ?? {})) {
    const [name, marketplace = 'local'] = id.split('@');
    const e = Array.isArray(entries) ? entries[0] : undefined;
    out.push({ id, name, marketplace, version: String(e?.version ?? 'unknown'), updatedAt: String(e?.lastUpdated ?? '') });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface KnownMarketplace { name: string; source: string; repo: string; }

export function knownMarketplaces(): KnownMarketplace[] {
  const p = path.join(claudeDir(), 'plugins', 'known_marketplaces.json');
  let raw: Record<string, { source?: { source?: string; repo?: string; path?: string } }>;
  try { raw = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return []; }
  return Object.entries(raw).map(([name, v]) => ({
    name,
    source: v.source?.source ?? '',
    repo: v.source?.repo ?? v.source?.path ?? '',
  })).sort((a, b) => a.name.localeCompare(b.name));
}

export interface CatalogPlugin {
  id: string; name: string; displayName: string; description: string;
  marketplace: string; marketplaceRepo: string; badge: string; status: 'available' | 'soon';
}

/**
 * The curated front shelf. The AIOS plugin itself is the genuine, installable
 * anchor; the Partner Network entries are scaffolds for the marketplace that's
 * "opening soon" at the-aios.org/plugins — they teach the install gesture and
 * point partners to where they'll set up shop. Marked status:'soon' so the UI
 * never promises an install that can't run yet.
 */
export function pluginCatalog(): CatalogPlugin[] {
  return [
    {
      id: 'aios@the-aios', name: 'aios', displayName: 'AIOS — Daily Ritual & Strategic OS',
      description: 'The framework itself: daily ritual, strategic reviews, insight mining, accountability, multi-company mounting.',
      marketplace: 'the-aios', marketplaceRepo: 'The-AIOS/aios', badge: 'Official', status: 'available',
    },
    {
      id: 'frontend-design@claude-plugins-official', name: 'frontend-design', displayName: 'Frontend Design (Anthropic)',
      description: 'Distinctive, production-grade frontend interfaces. From Anthropic’s official plugin marketplace.',
      marketplace: 'claude-plugins-official', marketplaceRepo: 'anthropics/claude-plugins-official', badge: 'Anthropic', status: 'available',
    },
    {
      id: 'document-skills@anthropic-agent-skills', name: 'document-skills', displayName: 'Document Skills (Anthropic)',
      description: 'Create and edit Word, Excel, PowerPoint, and PDF documents from inside Claude Code.',
      marketplace: 'anthropic-agent-skills', marketplaceRepo: 'anthropics/skills', badge: 'Anthropic', status: 'available',
    },
    {
      id: 'coach@the-aios', name: 'coach', displayName: 'AIOS Coach Plugin',
      description: 'A coach’s methodology, rituals, and frameworks delivered as an AIOS plugin. Part of the AIOS Partner Network.',
      marketplace: 'the-aios', marketplaceRepo: 'The-AIOS/aios', badge: 'Coach', status: 'soon',
    },
    {
      id: 'partner@the-aios', name: 'partner', displayName: 'Plugin Partner Kit',
      description: 'Ship your own commands, agents, and credentials to AIOS operators. Become a Plugin Partner at the-aios.org/plugins.',
      marketplace: 'the-aios', marketplaceRepo: 'The-AIOS/aios', badge: 'Plugin Partner', status: 'soon',
    },
  ];
}

function fileIndexUncached(): IndexedFile[] {
  const roots: { base: string; label: string }[] = [];
  const r = frameworkRoot();
  if (r) roots.push({ base: r, label: 'aios' });
  for (const w of workspaceFolders()) roots.push({ base: w, label: path.basename(w) });
  const out: IndexedFile[] = [];
  const SKIP = new Set(['node_modules', 'out', 'dist', '.git', '.venv', '__pycache__']);
  for (const { base, label } of roots) {
    const stack: [string, number][] = [[base, 0]];
    while (stack.length && out.length < 5000) {
      const [dir, depth] = stack.pop() as [string, number];
      if (depth > 6) continue;
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { stack.push([p, depth + 1]); continue; }
        if (/\.(md|html?|pdf|png|jpe?g|svg|json|css|ts|js|txt)$/i.test(e.name)) out.push({ name: e.name, path: p, root: label });
      }
    }
  }
  return out;
}
export const fileIndex = ttlMemo(fileIndexUncached, 10000);
