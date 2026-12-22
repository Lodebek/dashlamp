/**
 * Secret scrubber. Everything the PC uploads passes through scrub() first.
 *
 * Pattern rules, so they stay fast on hostile input (each is tested on 200 KB adversarial text):
 * - no nested quantifiers over overlapping classes;
 * - a long run is either the end of the pattern or is followed by something the run's class
 *   cannot contain, so a failed match never rescans the run from every start position;
 * - where a prefix could recur inside its own run, the match must start at a run boundary;
 * - no lookbehind (older Safari cannot even parse it); a kept prefix is a named group `pre`
 *   and a kept suffix a named group `post`, and only the text between them is replaced.
 */

import { PRODUCT } from './types.js';

export interface ScrubRule {
  /** Stable identifier: appears in the marker `[REDACTED:<name>]` and in the redactions list. */
  readonly name: string;
  /** A global regular expression. Named groups `pre` and `post`, when present, are kept around the marker. */
  readonly pattern: RegExp;
  readonly description: string;
  /** When true, a match is only redacted if the part being replaced looks random (see looksRandom). */
  readonly onlyIfRandom?: boolean;
}

export interface ScrubResult {
  text: string;
  /** One rule name per redaction, in the order the rules ran. */
  redactions: string[];
}

function rule(name: string, pattern: RegExp, description: string, onlyIfRandom?: true): ScrubRule {
  return Object.freeze(onlyIfRandom ? { name, pattern, description, onlyIfRandom } : { name, pattern, description });
}

/** The rules, in the order they run: specific shapes first, the generic assignment rule last. */
export const SCRUB_RULES: readonly ScrubRule[] = Object.freeze([
  rule(
    'private-key',
    /-----BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[A-Za-z0-9+/=\s:,.]*(?:-(?!----)[A-Za-z0-9+/=\s:,.]*)*(?:-----END[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----)?/g,
    'PEM or PGP private key block (RSA, EC, OpenSSH, PKCS#8, encrypted). Without an END line, everything that can be key material is removed.',
  ),
  rule(
    'url-credentials',
    /(?<pre>\b[A-Za-z][A-Za-z0-9+.-]{1,19}:\/\/)[^\s:/@[\]]*:[^\s/@[\]]+(?<post>@)/g,
    'user:password embedded in a URL or connection string (postgres://, mysql://, mongodb+srv://, redis://, amqp://, https://, ...). Scheme and host are kept.',
  ),
  rule('anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g, 'Anthropic API, admin or OAuth key (sk-ant-...).'),
  rule(
    'openai-key',
    /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{32,})/g,
    'OpenAI key: sk-proj-, sk-svcacct-, sk-admin-, or a legacy sk- followed by 32+ letters and digits.',
  ),
  rule('stripe-key', /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g, 'Stripe secret, restricted or publishable key.'),
  rule('stripe-webhook-secret', /\bwhsec_[A-Za-z0-9+/=]{20,}/g, 'Stripe webhook signing secret (whsec_...).'),
  rule(
    'github-token',
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g,
    'GitHub token: ghp_, gho_, ghu_, ghs_, ghr_ or fine-grained github_pat_.',
  ),
  rule('slack-token', /\b(?:xox[abprs]|xapp)-[A-Za-z0-9-]{10,}/g, 'Slack bot, user, app or refresh token.'),
  rule('google-api-key', /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g, 'Google API key (AIza + 35 characters).'),
  rule('aws-access-key-id', /\b(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/g, 'AWS access key id (AKIA or ASIA + 16).'),
  rule(
    'aws-secret-access-key',
    /(?<pre>(?:aws_?)?secret_?access_?key["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi,
    'AWS secret access key in an assignment (aws_secret_access_key = ..., "SecretAccessKey": "..."). The name is kept.',
  ),
  rule('npm-token', /\bnpm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g, 'npm access token (npm_ + 36).'),
  rule(
    `${PRODUCT.slug}-token`,
    new RegExp(`\\b${PRODUCT.tokenPrefix}_(?:pc|mcp|demo)_[A-Za-z0-9_-]{20,}`, 'g'),
    `${PRODUCT.name} PC, MCP or demo token.`,
  ),
  rule(
    'jwt',
    /(?<pre>^|[^A-Za-z0-9_.-])eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g,
    'JSON Web Token: three base64url parts, header and payload both starting eyJ.',
  ),
  rule(
    'authorization-header',
    /(?<pre>\b[Aa]uthorization["']?\s*[:=]\s*["']?(?:[Bb]earer|[Bb]asic|[Tt]oken|Bot)\s+)[A-Za-z0-9._~+/-]{8,}=*/g,
    'Credential in an Authorization header (Bearer, Basic, Token, Bot). The header name and scheme are kept.',
  ),
  rule('bearer-token', /(?<pre>\bBearer\s+)[A-Za-z0-9._~+/-]{20,}=*/g, 'Bearer token outside an Authorization header.'),
  rule(
    'generic-secret',
    /(?<pre>(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_-]{0,24}["']?\s*[:=]\s*["']?)[^\s"'`,;&(){}<>[\]\\]{16,}/gi,
    'A long, random-looking value assigned to password, secret, token, api_key and similar names.',
    true,
  ),
]);

/** Identifier paths such as process.env.API_TOKEN or config.secrets.db. */
const DOTTED_IDENTIFIER_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/;
/** Punctuation that identifiers and paths are made of; it does not count as a symbol class. */
const JOINERS = new Set(['-', '_', '.', '/', ':']);

/**
 * Heuristic for the generic rule: at least 16 characters, not a `$VAR` / `%VAR%` reference, at
 * least 3 of {lowercase, uppercase, digit, symbol} or a hex string of 20+ mixing letters and
 * digits, and Shannon entropy of at least 3 bits per character. An identifier path such as
 * process.env.API_TOKEN counts only if one of its segments looks random by itself (as in an
 * OAuth token like ya29.<random>).
 */
function looksRandom(s: string): boolean {
  if (s.length < 16 || s.startsWith('$') || s.startsWith('%')) return false;
  if (DOTTED_IDENTIFIER_RE.test(s)) return s.split('.').some(looksRandom);
  let lower = 0;
  let upper = 0;
  let digit = 0;
  let symbol = 0;
  const counts = new Map<string, number>();
  for (const ch of s) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
    if (ch >= 'a' && ch <= 'z') lower++;
    else if (ch >= 'A' && ch <= 'Z') upper++;
    else if (ch >= '0' && ch <= '9') digit++;
    else if (!JOINERS.has(ch)) symbol++;
  }
  const classes = [lower, upper, digit, symbol].filter((n) => n > 0).length;
  const mixedHex = s.length >= 20 && /^[0-9a-f]+$/i.test(s) && digit > 0 && lower + upper > 0;
  if (classes < 3 && !mixedHex) return false;
  let total = 0;
  for (const n of counts.values()) total += n;
  let bits = 0;
  for (const n of counts.values()) bits -= (n / total) * Math.log2(n / total);
  return bits >= 3;
}

/**
 * Replaces every secret SCRUB_RULES recognizes with `[REDACTED:<rule>]`, keeping any context a
 * rule marks as `pre`/`post` (a variable name, a URL's scheme and host). Linear-time on hostile
 * input, idempotent (scrubbing the output again changes nothing), and conservative on ordinary
 * prose and code: git SHAs, UUIDs and file paths survive. Scrub before capping length, so a cut
 * cannot leave half a secret that no longer matches.
 */
export function scrub(text: string): ScrubResult {
  const redactions: string[] = [];
  let out = text;
  for (const r of SCRUB_RULES) {
    out = out.replace(r.pattern, (match: string, ...rest: unknown[]) => {
      const last = rest[rest.length - 1];
      const groups = typeof last === 'object' && last !== null ? (last as { pre?: string; post?: string }) : {};
      const pre = groups.pre ?? '';
      const post = groups.post ?? '';
      if (r.onlyIfRandom && !looksRandom(match.slice(pre.length, match.length - post.length))) return match;
      redactions.push(r.name);
      return `${pre}[REDACTED:${r.name}]${post}`;
    });
  }
  return { text: out, redactions };
}
