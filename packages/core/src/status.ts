/** Session status rules, project slugs, and the validators every PC upload passes through. */

import { isUuid } from './encoding.js';
import { scrub } from './scrub.js';
import { capText, sanitizeLine, sanitizeText } from './text.js';
import { NO_REPLY_REASONS,
  CAPS,
  type AdapterId,
  type QuestionOption,
  type QuestionSpec,
  type SessionSnapshot,
  type SessionStatus,
  type WaitKind,
  type WaitSnapshot,
} from './types.js';
import { isNonNegativeInt, isPlainObject } from './util.js';

// ---------------------------------------------------------------------------
// Does a stop ask something?
// ---------------------------------------------------------------------------

const QUESTION_MARKS = new Set(['?', '\uFF1F', '\u061F']);
/** Markup and closing punctuation that may follow a final question mark: `**Ready?**`, `(ready?)`, `"ready?"`. */
const CLOSERS = new Set([' ', '\t', '\n', '*', '_', ')', ']', '"', "'", '\u201D', '\u2019', '\u00BB', '`', '~', '>']);
const FENCED_CODE_RE = /(```|~~~)[\s\S]*?(?:\1|$)/g;
const INLINE_CODE_RE = /`[^`\n]*`/g;
/** A question mark that ends a sentence: after a non-space character, before whitespace, closing markup or the end. */
const SENTENCE_QUESTION_RE = /[^\s?\uFF1F\u061F][?\uFF1F\u061F]+(?=[\s*_)\]"'\u201D\u2019\u00BB]|$)/;

/**
 * True when an agent's last message asks the user something: after removing code blocks and
 * inline code, it ends with a question mark (closing markup such as `**` or `)` ignored), or its
 * last paragraph contains a sentence-ending question mark. Question marks inside URLs, `a ? b`
 * or `x?.y` do not count. The third trigger in the contract (the tool reported it is waiting for
 * input) is not visible in the text; the caller checks it.
 */
export function asksSomething(lastAssistantMessage: string): boolean {
  const prose = lastAssistantMessage.replace(/\r\n?/g, '\n').replace(FENCED_CODE_RE, '\n').replace(INLINE_CODE_RE, ' ');
  let end = prose.length;
  while (end > 0 && CLOSERS.has(prose.charAt(end - 1))) end--;
  if (end > 0 && QUESTION_MARKS.has(prose.charAt(end - 1))) return true;
  const paragraphs = prose.split(/\n[ \t]*\n/).filter((p) => p.trim() !== '');
  return SENTENCE_QUESTION_RE.test(paragraphs[paragraphs.length - 1] ?? '');
}

// ---------------------------------------------------------------------------
// Project slug
// ---------------------------------------------------------------------------

const MAX_SLUG_CHARS = 60;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The project slug for a working folder or repository path, Windows or POSIX: the last path
 * segment (the parent if that is `.git`; a trailing `.git` removed), accents folded, lowercased,
 * every run of characters outside [a-z0-9] turned into one dash, dashes trimmed, at most 60
 * characters. Falls back to `project` when nothing is left (for example a drive root).
 */
export function projectSlugFromPath(cwdOrRepoPath: string): string {
  const segments = cwdOrRepoPath.split(/[\\/]+/).filter((s) => s !== '' && s !== '.');
  let name = segments[segments.length - 1] ?? '';
  if (name.toLowerCase() === '.git') name = segments[segments.length - 2] ?? '';
  if (/^[A-Za-z]:$/.test(name)) name = '';
  if (name.length > 4 && name.toLowerCase().endsWith('.git')) name = name.slice(0, -4);
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, MAX_SLUG_CHARS)
    .replace(/-$/, '');
  return slug || 'project';
}

function isProjectSlug(x: unknown): x is string {
  return typeof x === 'string' && x.length <= MAX_SLUG_CHARS && SLUG_RE.test(x);
}

// ---------------------------------------------------------------------------
// Validators for what a PC uploads
// ---------------------------------------------------------------------------

const ADAPTERS: readonly AdapterId[] = ['claude-code', 'antigravity', 'codex', 'cursor', 'copilot', 'browser'];
/** Everything but UNRESPONSIVE, which only the server derives. */
const PC_STATUSES: readonly SessionStatus[] = ['WORKING', 'NEEDS_YOU', 'PERMISSION', 'QUESTION', 'IDLE', 'DONE'];
const WAIT_KINDS: readonly WaitKind[] = ['stop', 'permission', 'question'];

/** Field limits inside WaitSnapshot.detail. A permission detail always fits CAPS.waitDetailJson even fully escaped. */
const DETAIL_LIMITS = {
  tool: 100,
  summary: 800,
  risk: 80,
  questions: 4,
  options: 8,
  question: 500,
  header: 40,
  label: 120,
  description: 300,
} as const;
const MAX_REDACTIONS = 100;
/** A turn that ran longer than about 115 days is not a turn. */
const MAX_RAN_SECONDS = 10_000_000;
const MAX_REDACTION_NAME_CHARS = 64;

function isMember<T extends string>(values: readonly T[], x: unknown): x is T {
  return typeof x === 'string' && (values as readonly string[]).includes(x);
}

/** Absent, null, or a string. */
function isOptionalString(x: unknown): x is string | null | undefined {
  return x === undefined || x === null || typeof x === 'string';
}

/** What cleaning did: scrubber rules that fired, and whether any text changed at all. */
interface Cleaning {
  found: string[];
  changed: boolean;
}

function newCleaning(): Cleaning {
  return { found: [], changed: false };
}

/**
 * Sanitize, then scrub (recording rule names), then cap: a cut can never hide half a secret.
 * A cut can, rarely, turn a long token into one a rule matches (a 50-character npm_ string cut to
 * exactly 40), so the capped text is scrubbed again until nothing changes; that makes the result
 * a fixed point, and cleaning it a second time (as the server does) a no-op.
 * Records in `c.changed` whether the result differs from the input in any way.
 */
function clean(value: string, max: number, oneLine: boolean, c: Cleaning): string {
  const first = scrub(oneLine ? sanitizeLine(value) : sanitizeText(value));
  c.found.push(...first.redactions);
  let out = capText(first.text, max);
  for (let i = 0; i < 4; i++) {
    const again = scrub(out);
    if (again.text === out) break;
    c.found.push(...again.redactions);
    out = capText(again.text, max);
  }
  if (out !== value) c.changed = true;
  return out;
}

/**
 * Checks a session snapshot as a PC sends it and returns a cleaned copy, or null. Requires a
 * canonical session_id, a known adapter, a valid project slug, a status other than UNRESPONSIVE
 * (the server derives that one), and whole non-negative last_event_seq and updated_at. Title and
 * current_task are made single-line, sanitized, scrubbed and capped to CAPS. Unknown members are dropped.
 */
export function validateSessionSnapshot(x: unknown): SessionSnapshot | null {
  if (!isPlainObject(x)) return null;
  const { session_id, adapter, project_slug, title, status, current_task, last_event_seq, updated_at } = x;
  const { finished_at, unread_since, failed, ran_seconds, ready, can_end } = x;
  if (!isUuid(session_id) || !isMember(ADAPTERS, adapter) || !isProjectSlug(project_slug)) return null;
  if (typeof title !== 'string' || !isMember(PC_STATUSES, status) || !isOptionalString(current_task)) return null;
  if (!isNonNegativeInt(last_event_seq) || !isNonNegativeInt(updated_at)) return null;
  if (finished_at !== undefined && !isNonNegativeInt(finished_at)) return null;
  if (unread_since !== undefined && unread_since !== null && !isNonNegativeInt(unread_since)) return null;
  if (failed !== undefined && typeof failed !== 'boolean') return null;
  if (ready !== undefined && typeof ready !== 'boolean') return null;
  if (can_end !== undefined && typeof can_end !== 'boolean') return null;
  if (ran_seconds !== undefined && (!isNonNegativeInt(ran_seconds) || ran_seconds > MAX_RAN_SECONDS)) return null;
  const found = newCleaning();
  const out: SessionSnapshot = {
    session_id,
    adapter,
    project_slug,
    title: clean(title, CAPS.title, true, found),
    status,
    last_event_seq,
    updated_at,
  };
  if (typeof current_task === 'string') out.current_task = clean(current_task, CAPS.currentTask, true, found);
  if (finished_at !== undefined) out.finished_at = finished_at;
  if (unread_since !== undefined) out.unread_since = unread_since;
  if (failed === true) out.failed = true;
  if (ready === true) out.ready = true;
  if (can_end === true) out.can_end = true;
  // A reason this side does not know (a newer PC program) is left out, never a reason to refuse the sync.
  if (isMember(NO_REPLY_REASONS, x.no_reply)) out.no_reply = x.no_reply;
  if (ran_seconds !== undefined) out.ran_seconds = ran_seconds;
  return out;
}

function cleanQuestion(q: unknown, found: Cleaning): QuestionSpec | null {
  if (!isPlainObject(q)) return null;
  const { question, header, options, multiSelect } = q;
  if (typeof question !== 'string' || !isOptionalString(header)) return null;
  if (multiSelect !== undefined && multiSelect !== null && typeof multiSelect !== 'boolean') return null;
  if (!Array.isArray(options) || options.length === 0 || options.length > DETAIL_LIMITS.options) return null;
  const cleanOptions: QuestionOption[] = [];
  for (const o of options) {
    if (!isPlainObject(o)) return null;
    const { label, description } = o;
    if (typeof label !== 'string' || !isOptionalString(description)) return null;
    // Judged after cleaning, so a label of only invisible characters counts as blank.
    const option: QuestionOption = { label: clean(label, DETAIL_LIMITS.label, true, found) };
    if (option.label === '') return null;
    if (typeof description === 'string') option.description = clean(description, DETAIL_LIMITS.description, true, found);
    cleanOptions.push(option);
  }
  const text = clean(question, DETAIL_LIMITS.question, false, found);
  if (text.trim() === '') return null;
  const spec: QuestionSpec = { question: text, options: cleanOptions };
  if (typeof header === 'string') spec.header = clean(header, DETAIL_LIMITS.header, true, found);
  if (typeof multiSelect === 'boolean') spec.multiSelect = multiSelect;
  return spec;
}

function fitsDetailCap(detail: WaitSnapshot['detail']): boolean {
  return JSON.stringify(detail).length <= CAPS.waitDetailJson;
}

function cleanDetail(kind: WaitKind, detail: unknown, found: Cleaning): WaitSnapshot['detail'] | null {
  if (!isPlainObject(detail)) return null;
  switch (kind) {
    case 'stop':
      return {};
    case 'permission': {
      const { tool, summary, risk } = detail;
      if (!isOptionalString(tool) || !isOptionalString(summary) || !isOptionalString(risk)) return null;
      const out: WaitSnapshot['detail'] = {};
      if (typeof tool === 'string') out.tool = clean(tool, DETAIL_LIMITS.tool, true, found);
      if (typeof summary === 'string') out.summary = clean(summary, DETAIL_LIMITS.summary, false, found);
      if (typeof risk === 'string') out.risk = clean(risk, DETAIL_LIMITS.risk, true, found);
      return out;
    }
    case 'question': {
      const { questions } = detail;
      if (!Array.isArray(questions) || questions.length === 0 || questions.length > DETAIL_LIMITS.questions) return null;
      const specs: QuestionSpec[] = [];
      for (const q of questions) {
        const spec = cleanQuestion(q, found);
        if (!spec) return null;
        specs.push(spec);
      }
      if (fitsDetailCap({ questions: specs })) return { questions: specs };
      // Too long: option descriptions are the least important part.
      if (specs.some((s) => s.options.some((o) => o.description !== undefined))) found.changed = true;
      const lean = specs.map((s) => ({ ...s, options: s.options.map((o) => ({ label: o.label })) }));
      return fitsDetailCap({ questions: lean }) ? { questions: lean } : null;
    }
  }
}

/**
 * Checks a wait snapshot as a PC sends it and returns a cleaned copy, or null. Requires
 * canonical ids, a known kind, a boolean `answerable`, a whole non-negative `opened_at`, and a
 * detail that fits the kind: `{}` for stop (anything else in it is dropped), optional tool and
 * summary strings for permission, one to four well-formed questions for question. Every text
 * field is sanitized, scrubbed and capped (the excerpt to CAPS.assistantExcerpt); the names of
 * scrubber rules that fire are appended to `redactions`. If the question detail is still longer
 * than CAPS.waitDetailJson as JSON, option descriptions are dropped; if that is not enough, null.
 * Note that question texts and labels can change in cleaning, so map answers back by position.
 *
 * `incomplete` (absent means false) is kept if true and set if cleaning changed any text at all
 * (a cap cut it, the scrubber hid something, unsafe characters were removed or line breaks
 * rewritten) or dropped question option descriptions to fit. It is never cleared.
 *
 * Idempotent: cleaning an already-cleaned snapshot returns an equal snapshot, so the server's
 * second pass changes no byte of what the PC uploaded and both sides get the same waitDigest().
 */
export function validateWaitSnapshot(x: unknown): WaitSnapshot | null {
  if (!isPlainObject(x)) return null;
  const { wait_event_id, session_id, kind, answerable, assistant_excerpt, detail, redactions, incomplete, opened_at } = x;
  if (!isUuid(wait_event_id) || !isUuid(session_id) || !isMember(WAIT_KINDS, kind)) return null;
  if (typeof answerable !== 'boolean' || typeof assistant_excerpt !== 'string' || !isNonNegativeInt(opened_at)) return null;
  if (!Array.isArray(redactions) || !redactions.every((r): r is string => typeof r === 'string')) return null;
  if (incomplete !== undefined && typeof incomplete !== 'boolean') return null;
  const c = newCleaning();
  const excerpt = clean(assistant_excerpt, CAPS.assistantExcerpt, false, c);
  const cleanedDetail = cleanDetail(kind, detail ?? {}, c);
  if (!cleanedDetail) return null;
  const names = [...redactions.map((r) => capText(sanitizeLine(r), MAX_REDACTION_NAME_CHARS)), ...c.found].slice(0, MAX_REDACTIONS);
  return {
    wait_event_id,
    session_id,
    kind,
    answerable,
    assistant_excerpt: excerpt,
    detail: cleanedDetail,
    redactions: names,
    incomplete: incomplete === true || c.changed || c.found.length > 0,
    opened_at,
  };
}
