import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  ConversationRequest,
  DecisionEvent,
  PcSyncRequest,
  PhoneDevicePublic,
  ReplyAck,
  SignedReply,
  StandingRule,
} from '@dashlamp/core';
import { sha256Hex, uuid } from '@dashlamp/core';

/**
 * An in-process stand-in for the web app's PC routes and pairing routes. It relays: it stores
 * what phones post and hands it to the PC, exactly as the real server is meant to. Tests can
 * also make it misbehave (lie, inject, go down) to prove the PC does not depend on it.
 */
export class FakeCloud {
  readonly token = `dlm_pc_${'0123456789abcdef'}_${'s'.repeat(43)}_${'m'.repeat(12)}`;
  readonly pcDeviceId = uuid();
  url = '';

  /** Replies posted by phones, waiting for the PC. Removed when the PC acknowledges them. */
  pending: unknown[] = [];
  syncs: PcSyncRequest[] = [];
  acks: ReplyAck[] = [];
  replyPolls = 0;
  /** Conversations devices are waiting to read; listed in every sync answer until a test clears them. */
  conversationRequests: ConversationRequest[] = [];
  /** Bodies of POST /api/v1/pc/conversation, as the PC sent them (already unwrapped). */
  conversationUploads: Record<string, unknown>[] = [];
  /** The raw text of each of those requests, as it crossed the wire. */
  conversationUploadRaw: string[] = [];
  phones: PhoneDevicePublic[] = [];
  /** When false the sync response leaves out `phones` entirely. */
  sendPhones = true;
  rules: StandingRule[] = [];
  events: DecisionEvent[] = [];
  /** 'down': every request fails with 503. 'hang': requests never get an answer. */
  mode: 'ok' | 'down' | 'hang' = 'ok';
  /** Lets a test rewrite the sync response (a malicious server). */
  mutateSync: ((body: Record<string, unknown>) => Record<string, unknown>) | null = null;
  serverTimeOffset = 0;

  // The change counter. Off by default, so every older test still sees a server without one.
  counter = false;
  /** The counter as the database has it. */
  mark = 1;
  /** What GET /api/v1/mark/<key> answers: normally the same; a test can freeze it to play a broken cache. */
  cachedMark = 1;
  /** 'ok': the cached copy follows the counter. 'stuck': it stops following. 'gone': the route answers 404. */
  cache: 'ok' | 'stuck' | 'gone' = 'ok';
  readonly markKey = `${Buffer.from('test-owner').toString('base64url')}.${'ab'.repeat(16)}`;
  markReads = 0;
  /** What the server says about a person looking at a page: seconds left, sent with every sync and reply poll. */
  looking: unknown = 0;
  /** The x-dashlamp-mark header of each request that carried one. */
  seenMarks: number[] = [];
  private lastState = '';

  /** Something changed for this account (a reply, a new phone, a page asking the PC to check in). */
  bump(): void {
    this.mark++;
    if (this.cache === 'ok') this.cachedMark = this.mark;
  }

  // Pairing
  pairStarts: { name: string; platform: string; code_hash: string; poll_hash: string }[] = [];
  /** What the claim says about the account that approved the code. */
  accountLabel: unknown = 'tester@example.com';
  private approvedPollHash: string | null = null;
  private claimed = false;

  private server: http.Server | null = null;

  async start(): Promise<this> {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  /** What POST /api/v1/me/replies does: store the phone's signed reply for the PC. */
  postReply(signed: unknown): void {
    this.pending.push(signed);
    this.bump();
  }

  /** The signed-in user enters the code shown on the PC. */
  async approve(code: string): Promise<boolean> {
    const hash = await sha256Hex(code);
    const start = this.pairStarts.find((p) => p.code_hash === hash);
    if (!start) return false;
    this.approvedPollHash = start.poll_hash;
    return true;
  }

  get lastSync(): PcSyncRequest | undefined {
    return this.syncs[this.syncs.length - 1];
  }

  private serverTime(): number {
    return Math.floor(Date.now() / 1000) + this.serverTimeOffset;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (this.mode === 'hang') return;
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store, max-age=0' });
      res.end(JSON.stringify(body));
    };
    if (this.mode === 'down') return send(503, { ok: false, errorCode: 'unavailable', message: 'down' });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    // The companion wraps every body as { "$b64": ... } (cloud.ts wrapBody), as the real server expects.
    let body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (raw && Object.keys(body).length === 1 && typeof body.$b64 === 'string') {
      body = JSON.parse(Buffer.from(body.$b64, 'base64url').toString('utf8')) as Record<string, unknown>;
    } else if (raw) {
      throw new Error('fakeCloud: the companion sent a body that was not wrapped');
    }
    const url = req.url ?? '';
    const authed = req.headers.authorization === `Bearer ${this.token}`;

    if (req.method === 'GET' && url === '/api/health') return send(200, { ok: true });

    if (req.method === 'GET' && url.startsWith('/api/v1/mark/')) {
      this.markReads++;
      if (!this.counter || this.cache === 'gone' || url !== `/api/v1/mark/${this.markKey}`) {
        return send(404, { ok: false, errorCode: 'no_such_counter', message: 'no' });
      }
      return send(200, { ok: true, mark: this.cachedMark });
    }
    const seen = req.headers['x-dashlamp-mark'];
    if (typeof seen === 'string' && /^\d+$/.test(seen)) this.seenMarks.push(Number(seen));
    const counterFields = (): Record<string, unknown> => (this.counter ? { mark: this.mark, mark_key: this.markKey, looking_for_seconds: this.looking } : {});

    if (req.method === 'POST' && url === '/api/v1/pair/start') {
      this.pairStarts.push(body as never);
      return send(200, { ok: true, expires_at: this.serverTime() + 600 });
    }
    if (req.method === 'POST' && url === '/api/v1/pair/claim') {
      const hash = await sha256Hex(String(body.poll_secret ?? ''));
      if (this.approvedPollHash !== null && hash === this.approvedPollHash && !this.claimed) {
        this.claimed = true;
        return send(200, { ok: true, status: 'approved', token: this.token, pc_device_id: this.pcDeviceId, account_label: this.accountLabel });
      }
      return send(200, { ok: true, status: 'pending' });
    }

    if (url.startsWith('/api/v1/pc/')) {
      if (!authed) return send(401, { ok: false, errorCode: 'unauthorized', message: 'bad token' });
      if (req.method === 'GET' && url === '/api/v1/pc/replies') {
        this.replyPolls++;
        return send(200, { ok: true, server_time: this.serverTime(), replies: [...this.pending], ...counterFields() });
      }
      if (req.method === 'POST' && url === '/api/v1/pc/conversation') {
        this.conversationUploads.push(body);
        this.conversationUploadRaw.push(raw);
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && url === '/api/v1/pc/sync') {
        const sync = body as unknown as PcSyncRequest;
        this.syncs.push(sync);
        // As the real server: the counter moves when what the PC reports differs, not on a check-in.
        const state = JSON.stringify([sync.away, sync.sessions, sync.waits, sync.acks]);
        if (state !== this.lastState || (sync.acks ?? []).length > 0) this.bump();
        this.lastState = state;
        for (const a of sync.acks ?? []) {
          this.acks.push(a);
          this.pending = this.pending.filter(
            (p) => (p as SignedReply | null)?.envelope?.reply_id !== a.reply_id,
          );
        }
        let out: Record<string, unknown> = {
          ok: true,
          server_time: this.serverTime(),
          pc_device_id: this.pcDeviceId,
          replies: [...this.pending],
          events: this.events.filter((e) => e.event_seq > (sync.have_event_seq ?? 0)),
          rules: this.rules,
          ...(this.sendPhones ? { phones: this.phones } : {}),
          ...(this.conversationRequests.length ? { conversation_requests: this.conversationRequests } : {}),
          ...counterFields(),
        };
        if (this.mutateSync) out = this.mutateSync(out);
        return send(200, out);
      }
    }
    send(404, { ok: false, errorCode: 'not_found', message: url });
  }
}
