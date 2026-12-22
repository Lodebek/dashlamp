/**
 * DEV ONLY: demo data for the local server, so the web app has something to render.
 *
 * It goes through the real API (in process), exactly as a PC, a signed-in person and an MCP client
 * would, so the seeded state is something the product can actually reach. It never writes rows
 * directly. Running it again resets the demo user first.
 */
import {
  generatePairingCode,
  generatePollSecret,
  sha256Hex,
  uuid,
  type SessionSnapshot,
  type WaitSnapshot,
} from '@dashlamp/core';
import type { Api } from './api.js';
import type { DevAuth } from './auth/dev.js';
import { deleteDevUser, ensureDevUser } from './data/platform.js';
import type { Db } from './db/types.js';

export interface SeedResult {
  userId: string;
  pcId: string;
  pcToken: string;
  mcpToken: string;
}

const BASE = 'http://localhost';

export async function seedDemo(api: Api, auth: DevAuth, db: Db, options: { userId?: string; now?: () => number } = {}): Promise<SeedResult> {
  const userId = options.userId ?? 'demo';
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  await deleteDevUser(db, userId);
  await ensureDevUser(db, userId, 'demo@example.invalid');

  async function call(method: string, path: string, opts: { user?: boolean; token?: string; body?: unknown } = {}): Promise<any> {
    const headers: Record<string, string> = {};
    if (opts.user) Object.assign(headers, await auth.headersFor(userId));
    if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const res = await api.handle(
      new Request(BASE + path, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) }),
      { clientAddress: 'seed' },
    );
    const body = res.status === 202 ? null : await res.json();
    if (res.status >= 400) throw new Error(`seed: ${method} ${path} -> ${res.status} ${JSON.stringify(body)}`);
    return body;
  }

  // 1. Pair a PC, the way the companion does it.
  const code = generatePairingCode();
  const pollSecret = generatePollSecret();
  await call('POST', '/api/v1/pair/start', {
    body: { name: 'Desk PC', platform: 'win32', code_hash: await sha256Hex(code), poll_hash: await sha256Hex(pollSecret) },
  });
  await call('POST', '/api/v1/me/pair/approve', { user: true, body: { code, confirm: true } });
  const claim = await call('POST', '/api/v1/pair/claim', { body: { poll_secret: pollSecret } });
  const pcId: string = claim.pc_device_id;
  const pcToken: string = claim.token;

  // 2. The PC reports its sessions and what they are waiting on.
  const t = now();
  const s = (slug: string, title: string, status: SessionSnapshot['status'], task: string | null, ago: number): SessionSnapshot => ({
    session_id: uuid(),
    adapter: 'claude-code',
    project_slug: slug,
    title,
    status,
    ...(task === null ? {} : { current_task: task }),
    last_event_seq: 0,
    updated_at: t - ago,
  });
  const login = s('web-app', 'Fix the login redirect loop', 'NEEDS_YOU', 'Finished; asking how to proceed', 240);
  const migrate = s('api', 'Clean up old migrations', 'PERMISSION', 'Wants to run a shell command', 90);
  const theme = s('web-app', 'Add a dark theme', 'QUESTION', 'Asking which palette to use', 600);
  const tests = s('api', 'Speed up the test suite', 'WORKING', 'Running the tests', 30);
  const docs = s('docs', 'Rewrite the README', 'IDLE', null, 3600);
  const release = s('api', 'Release notes for 0.3', 'DONE', 'Done', 7200);
  const waits: WaitSnapshot[] = [
    {
      wait_event_id: uuid(),
      session_id: login.session_id,
      kind: 'stop',
      answerable: true,
      assistant_excerpt:
        'The redirect loop came from the session cookie being set on the wrong path. I fixed it and the login tests pass. ' +
        'Should I also add a regression test for the "remember me" flow, or leave that for a separate change?',
      detail: {},
      redactions: [],
      incomplete: false,
      opened_at: t - 240,
    },
    {
      wait_event_id: uuid(),
      session_id: migrate.session_id,
      kind: 'permission',
      answerable: true,
      assistant_excerpt: 'I want to delete the three migration files that were never applied anywhere.',
      detail: { tool: 'Bash', summary: 'git rm migrations/0004_tmp.sql migrations/0005_tmp.sql migrations/0006_tmp.sql' },
      redactions: [],
      incomplete: false,
      opened_at: t - 90,
    },
    {
      wait_event_id: uuid(),
      session_id: theme.session_id,
      kind: 'question',
      answerable: true,
      assistant_excerpt: 'Which palette should the dark theme use?',
      detail: {
        questions: [
          {
            question: 'Which palette should the dark theme use?',
            header: 'Palette',
            options: [
              { label: 'Slate', description: 'Cool greys, blue accents' },
              { label: 'Warm', description: 'Brown-greys, amber accents' },
              { label: 'High contrast', description: 'Pure black, white text' },
            ],
          },
        ],
      },
      redactions: [],
      incomplete: false,
      opened_at: t - 600,
    },
  ];
  await call('POST', '/api/v1/pc/sync', {
    token: pcToken,
    body: { away: true, sessions: [login, migrate, theme, tests, docs, release], waits, acks: [], have_event_seq: 0 },
  });

  // 3. Standing rules.
  for (const rule of [
    { body: 'Run the tests before saying something is done.', priority: 200 },
    { body: 'Never commit secrets or .env files.', priority: 300 },
    { body: 'Use the design tokens; no hard-coded colours.', project_slug: 'web-app' },
  ]) {
    await call('POST', '/api/v1/me/rules', { user: true, body: rule });
  }

  // 4. An MCP client proposes decisions; the person approves one.
  const created = await call('POST', '/api/v1/me/tokens', { user: true, body: { label: 'Claude Code (seed)' } });
  const mcpToken: string = created.token;
  const propose = async (summary: string, project_slug?: string): Promise<string> => {
    const r = await call('POST', '/api/mcp', {
      token: mcpToken,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_decision', arguments: { summary, ...(project_slug ? { project_slug } : {}) } } },
    });
    return r.result.structuredContent.decision_id;
  };
  const pnpm = await propose('Use pnpm workspaces for the monorepo.');
  await propose('Target Node 22 everywhere.', 'api');
  await propose('Keep the login page free of third-party scripts.', 'web-app');
  await call('POST', `/api/v1/me/decisions/${pnpm}/approve`, { user: true, body: {} });
  await call('POST', '/api/mcp', {
    token: mcpToken,
    body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'park_idea', arguments: { body: 'Offline mode for the phone view.' } } },
  });

  return { userId, pcId, pcToken, mcpToken };
}
