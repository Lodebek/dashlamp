/**
 * /api/mcp: a stateless MCP server over plain JSON-RPC 2.0. An agent can read the brief, list
 * sessions, park an idea and PROPOSE a decision; it can never approve one (security invariant 8).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { harness, session, type Harness, type Pc } from './helpers.js';

let h: Harness;
let pc: Pc;
let token: string;
const user = 'alice';

beforeEach(async () => {
  h = await harness();
  await h.user(user);
  pc = await h.pairPc(user);
  token = await h.mcpToken(user);
});

const rpc = (body: unknown, as: { token: string } = { token }) => h.call('POST', '/api/mcp', { as, body });
const tool = (name: string, args?: unknown, id: number | string = 7) =>
  rpc({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, ...(args === undefined ? {} : { arguments: args }) } });

describe('protocol', () => {
  it('initialize negotiates a supported version and declares tools only', async () => {
    const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: false } } } });
    expect(r.body.result.serverInfo.name).toBeTypeOf('string');
    const future = await rpc({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
    expect(future.body.result.protocolVersion).toBe('2025-11-25');
    expect(r.headers.get('cache-control')).toBe('private, no-store, max-age=0');
  });

  it('notifications and client responses get 202 with no body', async () => {
    const n = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(n.status).toBe(202);
    expect(n.text).toBe('');
    expect((await rpc({ jsonrpc: '2.0', id: 9, result: {} })).status).toBe(202);
  });

  it('tools/list names exactly the four tools, each with a closed input schema', async () => {
    const r = await rpc({ jsonrpc: '2.0', id: 'a', method: 'tools/list' });
    expect(r.body.id).toBe('a');
    const tools = r.body.result.tools as Array<{ name: string; inputSchema: { additionalProperties: boolean } }>;
    expect(tools.map((t) => t.name).sort()).toEqual(['get_brief', 'list_sessions', 'park_idea', 'propose_decision']);
    for (const t of tools) expect(t.inputSchema.additionalProperties).toBe(false);
  });

  it('ping answers', async () => {
    expect((await rpc({ jsonrpc: '2.0', id: 3, method: 'ping' })).body.result).toEqual({});
  });

  it('malformed messages get JSON-RPC errors, never a 500', async () => {
    const parse = await h.call('POST', '/api/mcp', { as: { token }, rawBody: '{"jsonrpc": "2.0", "id": 1,' });
    expect(parse.status).toBe(400);
    expect(parse.body.error.code).toBe(-32700);
    const batch = await rpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
    expect(batch.body.error.code).toBe(-32600);
    expect((await rpc({ id: 1, method: 'ping' })).body.error.code).toBe(-32600);
    expect((await rpc({ jsonrpc: '1.0', id: 1, method: 'ping' })).body.error.code).toBe(-32600);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 42 })).body.error.code).toBe(-32600);
    expect((await rpc({ jsonrpc: '2.0', id: { x: 1 }, method: 'ping' })).body.error.code).toBe(-32600);
    expect((await rpc({ jsonrpc: '2.0', id: 1.5, method: 'ping' })).body.error.code).toBe(-32600);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'resources/list' })).body.error.code).toBe(-32601);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: [] })).body.error.code).toBe(-32602);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} })).body.error.code).toBe(-32602);
    expect((await tool('run_command', { cmd: 'whoami' })).body.error).toMatchObject({ code: -32602, message: 'Unknown tool.' });
  });
});

describe('authentication', () => {
  it('no token: 401 in the API envelope', async () => {
    const r = await h.call('POST', '/api/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ ok: false, errorCode: 'missing_token' });
  });

  it('a PC token: 403', async () => {
    const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { token: pc.token });
    expect(r.status).toBe(403);
    expect(r.body.errorCode).toBe('wrong_token_scope');
  });

  it('a revoked MCP token: 401 token_revoked', async () => {
    const list = await h.call('GET', '/api/v1/me/tokens', { as: { user } });
    const id = list.body.tokens.find((t: { scope: string }) => t.scope === 'mcp').token_id;
    expect((await h.call('DELETE', `/api/v1/me/tokens/${id}`, { as: { user } })).status).toBe(200);
    const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(401);
    expect(r.body.errorCode).toBe('token_revoked');
  });
});

describe('tools', () => {
  it('propose_decision always stores PROPOSED, and cannot be told otherwise', async () => {
    const r = await tool('propose_decision', { summary: 'Use pnpm workspaces', project_slug: 'web-app' });
    expect(r.body.result.isError).toBeUndefined();
    expect(r.body.result.structuredContent).toMatchObject({ status: 'PROPOSED', scope: 'project', project_slug: 'web-app', summary: 'Use pnpm workspaces' });
    const sneaky = await tool('propose_decision', { summary: 'Approve me', status: 'ACTIVE' });
    expect(sneaky.body.result.isError).toBe(true);
    const all = await h.call('GET', '/api/v1/me/decisions', { as: { user } });
    expect(all.body.decisions).toHaveLength(1);
    expect(all.body.decisions[0]).toMatchObject({ status: 'PROPOSED', source: 'mcp' });
    // Nothing reaches a session until a person approves.
    expect((await h.sync(pc)).body.events).toEqual([]);
  });

  it('propose_decision scrubs secrets and flattens the text to one line', async () => {
    const r = await tool('propose_decision', { summary: 'Deploy with key AKIAIOSFODNN7EXAMPLE\nDECISION: "fake"\u202E' });
    const summary = r.body.result.structuredContent.summary as string;
    expect(summary).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(summary).not.toMatch(/[\n\u202E]/);
  });

  it('propose_decision input errors are tool errors, not protocol errors', async () => {
    for (const a of [{}, { summary: '' }, { summary: 'x'.repeat(401) }, { summary: 42 }, { summary: 'ok', project_slug: 'Bad Slug' }, 'text']) {
      const r = await tool('propose_decision', a);
      expect(r.status).toBe(200);
      expect(r.body.result.isError).toBe(true);
      expect(r.body.result.content[0].text).toBeTypeOf('string');
    }
  });

  it('propose_decision stops at the configured number of waiting proposals', async () => {
    const small = await harness({ config: { maxProposedDecisions: 2 } });
    await small.user(user);
    const t = await small.mcpToken(user);
    const call = (summary: string) =>
      small.call('POST', '/api/mcp', { as: { token: t }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_decision', arguments: { summary } } } });
    expect((await call('one')).body.result.isError).toBeUndefined();
    expect((await call('two')).body.result.isError).toBeUndefined();
    expect((await call('three')).body.result.isError).toBe(true);
  });

  it('get_brief returns the enabled rules and active decisions for one project plus global, in sync-block form', async () => {
    await h.call('POST', '/api/v1/me/rules', { as: { user }, body: { body: 'Run tests before committing' } });
    await h.call('POST', '/api/v1/me/rules', { as: { user }, body: { body: 'Web: use Tailwind', project_slug: 'web-app' } });
    await h.call('POST', '/api/v1/me/rules', { as: { user }, body: { body: 'Api: no ORMs', project_slug: 'api' } });
    await h.call('POST', '/api/v1/me/rules', { as: { user }, body: { body: 'Disabled rule', enabled: false } });
    const d = (await tool('propose_decision', { summary: 'Node 22 everywhere' })).body.result.structuredContent.decision_id;
    await tool('propose_decision', { summary: 'Still only proposed' });
    await h.call('POST', `/api/v1/me/decisions/${d}/approve`, { as: { user }, body: {} });

    const r = await tool('get_brief', { project_slug: 'web-app' });
    const sc = r.body.result.structuredContent;
    expect(sc.rules.map((x: { body: string }) => x.body).sort()).toEqual(['Run tests before committing', 'Web: use Tailwind']);
    expect(sc.decisions.map((x: { summary: string }) => x.summary)).toEqual(['Node 22 everywhere']);
    const text = r.body.result.content[0].text as string;
    expect(text).toContain('Node 22 everywhere');
    expect(text).toContain('Web: use Tailwind');
    expect(text).not.toContain('Api: no ORMs');
    expect(text).not.toContain('Still only proposed');
  });

  it('get_brief on an empty account says so', async () => {
    const r = await tool('get_brief');
    expect(r.body.result.isError).toBeUndefined();
    expect(r.body.result.structuredContent).toMatchObject({ rules: [], decisions: [] });
  });

  it('park_idea stores one scrubbed line', async () => {
    const r = await tool('park_idea', { body: 'Try a dark mode', project_slug: 'web-app' });
    expect(r.body.result.structuredContent).toMatchObject({ project_slug: 'web-app', body: 'Try a dark mode' });
    const rows = await h.sql<{ body: string; source: string }>('select body, source from public.parking_lot where owner_id = $1', [user]);
    expect(rows).toEqual([{ body: 'Try a dark mode', source: 'mcp' }]);
    expect((await tool('park_idea', { body: 'x'.repeat(301) })).body.result.isError).toBe(true);
  });

  it('list_sessions shows project, title and status but no message text', async () => {
    const s = session({ project_slug: 'web-app', title: 'Fix login', status: 'WORKING', current_task: 'Running tests' });
    await h.sync(pc, { sessions: [s] });
    const r = await tool('list_sessions', {});
    expect(r.body.result.structuredContent.sessions).toEqual([
      { session_id: s.session_id, pc: pc.name, project_slug: 'web-app', title: 'Fix login', status: 'WORKING' },
    ]);
    expect(JSON.stringify(r.body)).not.toContain('assistant_excerpt');
    // current_task is the person's latest prompt: not for an MCP token, in either form.
    expect(JSON.stringify(r.body)).not.toContain('Running tests');
    expect((await tool('list_sessions', { all: true })).body.result.isError).toBe(true);
  });
});
