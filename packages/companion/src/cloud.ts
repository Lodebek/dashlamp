import type { ConversationUpload, PcSyncRequest } from '@dashlamp/core';
import * as C from './core.js';
import { isPlainObject } from './fsutil.js';

export type FetchLike = typeof fetch;

/** Why a call never got an answer. Codes and names from Node only: never an address, a token or any text. */
export interface NetworkCause {
  kind: 'timeout' | 'dns' | 'reset' | 'refused' | 'unreachable' | 'tls' | 'other';
  error_name: string;
  error_code: string;
}

export function networkCause(e: unknown): NetworkCause {
  const err = e as { name?: unknown; code?: unknown; cause?: { name?: unknown; code?: unknown; errors?: { code?: unknown }[] } } | null;
  const word = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z0-9_]{2,60}$/.test(v) ? v : '');
  const error_name = word(err?.cause?.name) || word(err?.name);
  const error_code = word(err?.cause?.code) || word(err?.cause?.errors?.[0]?.code) || word(err?.code);
  const all = `${word(err?.name)} ${error_name} ${error_code}`;
  const kind = /TimeoutError|AbortError|TIMEOUT|ETIMEDOUT|Timeout/.test(all)
    ? 'timeout'
    : /ENOTFOUND|EAI_/.test(all)
      ? 'dns'
      : /ECONNRESET|EPIPE|ECONNABORTED|UND_ERR_SOCKET/.test(all)
        ? 'reset'
        : /ECONNREFUSED/.test(all)
          ? 'refused'
          : /ENETUNREACH|EHOSTUNREACH|ENETDOWN|EADDRNOTAVAIL/.test(all)
            ? 'unreachable'
            : /CERT|TLS|SSL|EPROTO/.test(all)
              ? 'tls'
              : 'other';
  return { kind, error_name, error_code };
}

export class CloudError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = 'CloudError';
  }
}

/** What the server sent, checked for shape only. Contents are validated where they are used. */
export interface RawSyncResponse {
  server_time: number | null;
  pc_device_id: string | null;
  replies: unknown[];
  events: unknown[];
  rules: unknown[];
  phones: unknown[];
  /** False when the server sent no phones array; trust is then left as it is. */
  phones_present: boolean;
  /** False when the server sent no rules array; the cached rules are then kept. */
  rules_present: boolean;
  /** The account's change counter as the database has it, and the key for reading its cached copy. Null from a server without one. */
  mark: number | null;
  mark_key: string | null;
  /** How many more seconds a person is looking at a page of this account. Zero from a server that does not say. Only ever read as a pace for looking at the counter. */
  looking_for_seconds: number;
  /** Conversations a device is waiting to read. Empty from a server that does not send them. */
  conversation_requests: unknown[];
  /** Read and unread requests from a phone. Empty from a server that does not send them. */
  read_marks: unknown[];
  /** Files a device is waiting to open. Empty from a server that does not send them. */
  file_requests?: unknown[];
  /** Signed starts from a device, waiting for this PC (starts.ts). */
  start_requests?: unknown[];
  /** Files a device is adding to a session, waiting for this PC (drops.ts). */
  drop_requests?: unknown[];
  /** Signed requests to end a session or show the code (asks.ts). */
  ask_requests?: unknown[];
}

export type RawStartsResponse = Pick<
  RawSyncResponse,
  'phones' | 'phones_present' | 'mark' | 'mark_key' | 'looking_for_seconds' | 'replies' | 'conversation_requests' | 'file_requests' | 'drop_requests' | 'ask_requests'
> & { start_requests: unknown[] };

export interface RawRepliesResponse {
  server_time: number | null;
  replies: unknown[];
  /** Changes when a phone is added or revoked. Null from a server that does not send it. */
  phones_mark: string | null;
  mark: number | null;
  mark_key: string | null;
  looking_for_seconds: number;
}

/** Sent with every request: the last cached counter this PC read, so the server can tell its cache is behind. */
export const MARK_HEADER = 'x-dashlamp-mark';

/** A whole number and nothing else. It is only ever compared with another one. */
function readMarkValue(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

/** Longest a "someone is looking" is believed, whatever the server says. */
export const MAX_LOOKING_SECONDS = 300;

/** Seconds of looking, kept to a sane range: anything else is taken as nobody looking. */
export function readLookingFor(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(Math.ceil(v), MAX_LOOKING_SECONDS) : 0;
}

/**
 * The key is put into a URL path on this PC's own server and nowhere else, so its shape is all
 * that is checked: an id part and 32 hex characters, no slash, dot-dot or query possible.
 */
function readMarkKey(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,200}\.[0-9a-f]{32}$/.test(v) ? v : null;
}

const DEFAULT_TIMEOUT_MS = 15_000;
/** A chunk of a file is about 700 KB, which a slow upload link needs longer for. */
const CHUNK_TIMEOUT_MS = 60_000;
/** A server cannot make the PC hold more than this in memory from one response. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export interface CloudClientOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Told about a call that got no answer: what was being done, why, and how many in a row have failed. */
  onNetworkError?: (info: NetworkCause & { call: string; ms: number; in_a_row: number }) => void;
}

export class CloudClient {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly onNetworkError: CloudClientOptions['onNetworkError'];
  private failedInARow = 0;

  constructor(opts: CloudClientOptions = {}) {
    this.onNetworkError = opts.onNetworkError;
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBytes = opts.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  }

  async sync(server: string, token: string, body: PcSyncRequest, seenMark: number | null = null): Promise<RawSyncResponse> {
    const j = await this.request(server, '/api/v1/pc/sync', { method: 'POST', token, body, seenMark });
    const arr = (k: string): unknown[] => (Array.isArray(j[k]) ? (j[k] as unknown[]) : []);
    return {
      server_time: typeof j.server_time === 'number' && Number.isFinite(j.server_time) ? j.server_time : null,
      pc_device_id: typeof j.pc_device_id === 'string' ? j.pc_device_id : null,
      replies: arr('replies'),
      events: arr('events'),
      rules: arr('rules'),
      phones: arr('phones'),
      phones_present: Array.isArray(j.phones),
      rules_present: Array.isArray(j.rules),
      mark: readMarkValue(j.mark),
      mark_key: readMarkKey(j.mark_key),
      looking_for_seconds: readLookingFor(j.looking_for_seconds),
      conversation_requests: arr('conversation_requests'),
      read_marks: arr('read_marks'),
      file_requests: arr('file_requests'),
      start_requests: arr('start_requests'),
      drop_requests: arr('drop_requests'),
      ask_requests: arr('ask_requests'),
    };
  }

  /**
   * POST /api/v1/pc/starts: collects and answers sessions asked for by a device, and nothing else.
   * Used when this PC is not sharing what happens at the desk, so that nothing about it is sent.
   */
  async starts(
    server: string,
    token: string,
    acks: readonly unknown[],
    seenMark: number | null = null,
    /** The sessions started from a device, which are listed even now. */
    listed?: Pick<PcSyncRequest, 'sessions' | 'waits' | 'acks'>,
    askAcks: readonly unknown[] = [],
  ): Promise<RawStartsResponse> {
    const j = await this.request(server, '/api/v1/pc/starts', { method: 'POST', token, body: { start_acks: acks, ...listed, ...(askAcks.length > 0 ? { ask_acks: askAcks } : {}) }, seenMark });
    const arr = (k: string): unknown[] => (Array.isArray(j[k]) ? (j[k] as unknown[]) : []);
    return {
      replies: arr('replies'),
      conversation_requests: arr('conversation_requests'),
      file_requests: arr('file_requests'),
      drop_requests: arr('drop_requests'),
      ask_requests: arr('ask_requests'),
      phones: Array.isArray(j.phones) ? (j.phones as unknown[]) : [],
      phones_present: Array.isArray(j.phones),
      start_requests: Array.isArray(j.start_requests) ? (j.start_requests as unknown[]) : [],
      mark: readMarkValue(j.mark),
      mark_key: readMarkKey(j.mark_key),
      looking_for_seconds: readLookingFor(j.looking_for_seconds),
    };
  }

  /** POST /api/v1/pc/conversation: no page is coming for this request, and none can be sealed to say so. */
  async declineConversation(server: string, token: string, sessionId: string, answers: number | undefined): Promise<void> {
    const unavailable = { session_id: sessionId, ...(answers !== undefined ? { answers } : {}) };
    await this.request(server, '/api/v1/pc/conversation', { method: 'POST', token, body: { unavailable } });
  }

  /** POST /api/v1/pc/conversation: one sealed page. The server cannot read it. */
  async uploadConversation(server: string, token: string, page: ConversationUpload): Promise<void> {
    await this.request(server, '/api/v1/pc/conversation', { method: 'POST', token, body: { page } });
  }

  /** POST /api/v1/pc/folders: the sealed list of folders this PC offers, or null to take it down. */
  async uploadFolders(server: string, token: string, sealed: unknown): Promise<void> {
    await this.request(server, '/api/v1/pc/folders', { method: 'POST', token, body: { sealed } });
  }

  /** POST /api/v1/pc/made-list: the sealed list of files a session made. */
  async uploadMadeList(server: string, token: string, list: { session_id: string; sealed: unknown; signature?: string }): Promise<void> {
    await this.request(server, '/api/v1/pc/made-list', { method: 'POST', token, body: { list } });
  }

  /** POST /api/v1/pc/file-chunk: one sealed chunk of a file a device asked for, or that it cannot be had. */
  async uploadFileChunk(server: string, token: string, body: { chunk: unknown } | { unavailable: { session_id: string; file_id: string } }): Promise<void> {
    await this.request(server, '/api/v1/pc/file-chunk', { method: 'POST', token, body, timeoutMs: CHUNK_TIMEOUT_MS });
  }

  /** POST /api/v1/pc/keys: the public halves of this PC's two keys. */
  async uploadKeys(server: string, token: string, keys: unknown): Promise<void> {
    await this.request(server, '/api/v1/pc/keys', { method: 'POST', token, body: { keys } });
  }

  /** GET /api/v1/pc/drops/:id: one send's sealed message and which chunks it has. */
  async getDrop(server: string, token: string, requestId: string): Promise<Record<string, unknown>> {
    return this.request(server, `/api/v1/pc/drops/${requestId}`, { method: 'GET', token });
  }

  /** GET one sealed chunk of a send. */
  async getDropChunk(server: string, token: string, requestId: string, file: number, part: number): Promise<Record<string, unknown>> {
    return this.request(server, `/api/v1/pc/drops/${requestId}/chunks/${file}/${part}`, { method: 'GET', token, timeoutMs: CHUNK_TIMEOUT_MS });
  }

  /** POST /api/v1/pc/drops/:id/done: added, or refused and why. The server then deletes the chunks. */
  async finishDrop(server: string, token: string, requestId: string, answer: unknown): Promise<void> {
    await this.request(server, `/api/v1/pc/drops/${requestId}/done`, { method: 'POST', token, body: answer });
  }

  async replies(server: string, token: string, seenMark: number | null = null): Promise<RawRepliesResponse> {
    const j = await this.request(server, '/api/v1/pc/replies', { method: 'GET', token, seenMark });
    return {
      server_time: typeof j.server_time === 'number' && Number.isFinite(j.server_time) ? j.server_time : null,
      replies: Array.isArray(j.replies) ? j.replies : [],
      // Three whole numbers and nothing else: it is only ever compared with the last one seen.
      phones_mark: typeof j.phones_mark === 'string' && /^\d{1,12}\.\d{1,12}\.\d{1,12}$/.test(j.phones_mark) ? j.phones_mark : null,
      mark: readMarkValue(j.mark),
      mark_key: readMarkKey(j.mark_key),
      looking_for_seconds: readLookingFor(j.looking_for_seconds),
    };
  }

  /**
   * The account's change counter from the web app's cache: GET /api/v1/mark/<key>. No token is
   * sent; the key is the permission, and all it permits is reading one number. Null when the
   * server has no such counter (an older server, or a key it did not issue).
   */
  async readMark(server: string, key: string): Promise<number | null> {
    if (readMarkKey(key) === null) return null;
    try {
      const j = await this.request(server, `/api/v1/mark/${key}`, { method: 'GET' });
      return readMarkValue(j.mark);
    } catch (e) {
      if (e instanceof CloudError && e.status === 404) return null;
      throw e;
    }
  }

  async pairStart(
    server: string,
    body: { name: string; platform: string; code_hash: string; poll_hash: string },
  ): Promise<{ expires_at: number | null }> {
    const j = await this.request(server, '/api/v1/pair/start', { method: 'POST', body });
    return { expires_at: typeof j.expires_at === 'number' ? j.expires_at : null };
  }

  async pairClaim(
    server: string,
    pollSecret: string,
  ): Promise<
    | { status: 'pending' }
    | { status: 'approved'; token: string; pc_device_id: string; account_label: string | null }
    | { status: 'other'; value: string }
  > {
    const j = await this.request(server, '/api/v1/pair/claim', { method: 'POST', body: { poll_secret: pollSecret } });
    if (j.status === 'pending') return { status: 'pending' };
    if (j.status === 'approved' && typeof j.token === 'string' && C.isUuid(j.pc_device_id)) {
      // Shown on the terminal, so one sanitized line; null if the server named no account.
      const label = typeof j.account_label === 'string' ? C.oneLine(j.account_label, 200) : '';
      return { status: 'approved', token: j.token, pc_device_id: j.pc_device_id, account_label: label || null };
    }
    return { status: 'other', value: typeof j.status === 'string' ? C.oneLine(j.status, 40) : 'unknown' };
  }

  /** GET /api/health. Returns the measured round trip and the server's Date header, if any. */
  async health(server: string): Promise<{ ok: boolean; ms: number; dateHeader: number | null }> {
    const started = Date.now();
    const res = await this.fetchImpl(new URL('/api/health', server), {
      method: 'GET',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    await res.body?.cancel().catch(() => undefined);
    const date = res.headers.get('date');
    const parsed = date ? Date.parse(date) : NaN;
    return { ok: res.ok, ms: Date.now() - started, dateHeader: Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null };
  }

  private async request(
    server: string,
    route: string,
    opts: { method: 'GET' | 'POST'; token?: string; body?: unknown; seenMark?: number | null; timeoutMs?: number },
  ): Promise<Record<string, unknown>> {
    const url = new URL(route, server);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new CloudError('insecure_url');
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (typeof opts.seenMark === 'number') headers[MARK_HEADER] = String(opts.seenMark);
    const began = Date.now();
    const noAnswer = (e: unknown): CloudError => {
      if (e instanceof CloudError) return e;
      const cause = networkCause(e);
      const n = ++this.failedInARow;
      // A PC that is off the network would otherwise fill its own log.
      if (n <= 5 || n % 20 === 0) {
        const call = route.startsWith('/api/v1/mark/') ? 'mark' : (route.split('/').pop() ?? '');
        this.onNetworkError?.({ call, ...cause, ms: Date.now() - began, in_a_row: n });
      }
      return new CloudError(cause.kind === 'timeout' ? 'timeout' : 'network');
    };
    let res: Response;
    let text: string;
    try {
      res = await this.fetchImpl(url, {
        method: opts.method,
        headers,
        body: opts.body === undefined ? undefined : wrapBody(opts.body),
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, opts.timeoutMs ?? 0)),
        redirect: 'error',
      });
      text = await readLimited(res, this.maxBytes);
    } catch (e) {
      throw noAnswer(e);
    }
    this.failedInARow = 0;
    let j: unknown;
    try {
      j = JSON.parse(text);
    } catch {
      throw new CloudError(res.ok ? 'bad_json' : `http_${res.status}`, res.status);
    }
    if (!isPlainObject(j)) throw new CloudError('bad_json', res.status);
    if (!res.ok || j.ok === false) {
      const code = typeof j.errorCode === 'string' ? j.errorCode.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) : '';
      throw new CloudError(code || `http_${res.status}`, res.status);
    }
    return j;
  }
}

/**
 * The body as the server expects it from us: { "$b64": "<base64url of the JSON>" }. Session text is
 * full of things a hosting firewall takes for an attack ("../../", a URL with an IP address, a
 * script tag) and answers 403 to before the server ever sees the request. Wrapped, it is opaque
 * to pattern rules; the server unwraps it and applies its usual checks (packages/server http/body.ts).
 */
export function wrapBody(body: unknown): string {
  return JSON.stringify({ $b64: Buffer.from(JSON.stringify(body), 'utf8').toString('base64url') });
}

async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new CloudError('response_too_large', res.status);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
