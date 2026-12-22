/** Text safety for anything shown to a person or handed to an agent. */

/** C0 controls except tab (U+0009) and newline (U+000A), DEL, and C1 controls. */
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

/**
 * Invisible or direction-changing characters: soft hyphen, Arabic letter mark, Mongolian vowel
 * separator, zero-width space / non-joiner / joiner, LRM / RLM, bidi embeddings and overrides
 * (U+202A to U+202E), word joiner and invisible operators (U+2060 to U+2064), bidi isolates
 * (U+2066 to U+2069), BOM / zero-width no-break space, Unicode tag characters (U+E0000 to
 * U+E007F, used for "ASCII smuggling" of hidden instructions to language models) and the
 * variation selectors supplement (U+E0100 to U+E01EF, likewise used to hide data).
 */
const INVISIBLE_RE =
  /[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

/** A surrogate pair, or a lone surrogate half (matched by the second alternative). */
const SURROGATE_RE = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;

const ELLIPSIS = '\u2026';

/**
 * Makes untrusted text safe to display or to give an agent. Line breaks become `\n` (CRLF and
 * lone CR included); other C0/C1 control characters are removed, as are bidirectional override,
 * embedding, isolate and mark characters, zero-width characters and invisible tag characters;
 * lone surrogates become U+FFFD (so the text is valid UTF-8 and storable in PostgreSQL); the
 * result is NFC-normalized. Tabs and newlines are kept.
 */
export function sanitizeText(s: string): string {
  return s
    .replace(SURROGATE_RE, (m) => (m.length === 2 ? m : '\uFFFD'))
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_RE, '')
    .replace(INVISIBLE_RE, '')
    .normalize('NFC');
}

/** sanitizeText, then every run of whitespace (newlines included) becomes one space, trimmed. For one-line fields. */
export function sanitizeLine(s: string): string {
  return sanitizeText(s).replace(/\s+/g, ' ').trim();
}

/**
 * Returns `s` unchanged when it has at most `max` UTF-16 code units; otherwise cuts it on a
 * code-point boundary (never splitting a surrogate pair) and appends an ellipsis, so the result
 * has at most `max` code units. Counting code units also bounds the code-point count, which is
 * what PostgreSQL character limits count. Throws a RangeError unless max is a non-negative integer.
 */
export function capText(s: string, max: number): string {
  if (!Number.isSafeInteger(max) || max < 0) throw new RangeError('capText: max must be a non-negative integer');
  if (s.length <= max) return s;
  if (max === 0) return '';
  let end = max - 1;
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return s.slice(0, end) + ELLIPSIS;
}

/** Rough token count used for budgets: ceil(UTF-16 length / 4). */
export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4);
}
