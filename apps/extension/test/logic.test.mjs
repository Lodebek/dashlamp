// The extension's plain logic, without a browser. The workflows themselves (install, connect,
// badge, notifications, popup, removal) are tested in real Chrome and Edge by
// packages/e2e/test/extension.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { needsYou, readCounter, readQueue } from '../src/lib/queue.js';
import { allowedPatterns, mayAsk, originMatches, parseSiteAddress } from '../src/lib/site.js';
import { checkManifest } from '../store/build-zip.mjs';
import { SRC } from '../scripts/files.mjs';

const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));
const STORE = allowedPatterns(manifest);

test('a typed address becomes the site origin', () => {
  assert.deepEqual(parseSiteAddress('preview-ab12--my-desk.amplify.app'), { ok: true, origin: 'https://preview-ab12--my-desk.amplify.app' });
  assert.deepEqual(parseSiteAddress('  https://x.amplify.app/app/session/abc?y=1 '), { ok: true, origin: 'https://x.amplify.app' });
  assert.equal(parseSiteAddress('').ok, false);
  assert.equal(parseSiteAddress('ftp://x.amplify.app').ok, false);
  assert.equal(parseSiteAddress('https://user:pw@x.amplify.app').ok, false);
});

test('the store build may ask only for https sites under amplify.app', () => {
  assert.deepEqual(STORE, ['https://*.amplify.app/*']);
  assert.equal(mayAsk('https://preview-ab12--my-desk.amplify.app', STORE), true);
  assert.equal(mayAsk('http://x.amplify.app', STORE), false);
  assert.equal(mayAsk('https://amplify.app.evil.example', STORE), false);
  assert.equal(mayAsk('https://evilamplify.app', STORE), false);
  assert.equal(mayAsk('http://localhost:3210', STORE), false);
  assert.equal(mayAsk('https://dashlamp.example.com', STORE), false);
});

test('match patterns: a pattern without a port matches any port', () => {
  assert.equal(originMatches('http://localhost:3210', 'http://localhost/*'), true);
  assert.equal(originMatches('http://localhost:3210', 'http://localhost:3211/*'), false);
  assert.equal(originMatches('https://a.b.example', 'https://*/*'), true);
  assert.equal(originMatches('http://a.b.example', 'https://*/*'), false);
  assert.equal(originMatches('http://a.example', '*://*.example/*'), true);
});

test('the store manifest passes the store checks; a manifest with localhost does not', () => {
  assert.deepEqual(checkManifest(manifest), []);
  const dev = { ...manifest, optional_host_permissions: [...manifest.optional_host_permissions, 'http://localhost/*'] };
  assert.match(checkManifest(dev).join('\n'), /localhost/);
  assert.match(checkManifest({ ...manifest, permissions: [...manifest.permissions, 'tabs'] }).join('\n'), /tabs/);
  assert.match(checkManifest({ ...manifest, host_permissions: ['https://claude.ai/*'] }).join('\n'), /host_permissions/);
  assert.match(checkManifest({ ...manifest, content_scripts: [] }).join('\n'), /content_scripts/);
  assert.match(checkManifest({ ...manifest, optional_host_permissions: ['https://*/*'] }).join('\n'), /neither/);
  assert.match(checkManifest({ ...manifest, optional_permissions: ['scripting', 'tabs'] }).join('\n'), /optional permission "tabs"/);
  assert.deepEqual(manifest.permissions, ['storage', 'alarms', 'notifications'], 'nothing more is granted at install than the light needs');
});

const PC = 'pc-1';
const now = 1_800_000_000;
const queue = (over = {}) => ({
  ok: true,
  server_time: now,
  away: true,
  phones: [],
  replies: [],
  pcs: [
    { device_id: PC, name: 'Desk PC', platform: 'win32', away: true, created_at: now - 9999, last_seen_at: now - 30, revoked: false },
    { device_id: 'pc-old', name: 'Old PC', platform: 'win32', away: true, created_at: now - 9999, last_seen_at: now - 3600, revoked: false },
  ],
  sessions: [
    { pc_device_id: PC, session_id: 's-q', project_slug: 'shop', adapter: 'claude-code', title: 'Pick a colour', status: 'QUESTION', current_task: null, updated_at: now, synced_at: now },
    { pc_device_id: PC, session_id: 's-p', project_slug: 'infra', adapter: 'claude-code', title: 'Deploy', status: 'PERMISSION', current_task: null, updated_at: now, synced_at: now },
    { pc_device_id: PC, session_id: 's-w', project_slug: 'shop', adapter: 'claude-code', title: 'Working away', status: 'WORKING', current_task: null, updated_at: now, synced_at: now },
    { pc_device_id: 'pc-old', session_id: 's-o', project_slug: 'old', adapter: 'claude-code', title: 'On a quiet PC', status: 'NEEDS_YOU', current_task: null, updated_at: now, synced_at: now },
    { pc_device_id: PC, session_id: 's-d', project_slug: 'shop', adapter: 'claude-code', title: 'Desk only', status: 'NEEDS_YOU', current_task: null, updated_at: now, synced_at: now },
  ],
  waits: [
    { pc_device_id: PC, session_id: 's-q', wait_event_id: 'w-q', kind: 'question', answerable: true, assistant_excerpt: 'SECRET QUESTION TEXT', detail: { questions: [{ question: 'Red or blue?', options: [] }] }, redactions: [], incomplete: false, opened_at: now - 300, queued_reply_id: null },
    { pc_device_id: PC, session_id: 's-p', wait_event_id: 'w-p', kind: 'permission', answerable: true, assistant_excerpt: 'rm -rf /', detail: { tool: 'Bash', summary: 'rm -rf /' }, redactions: [], incomplete: false, opened_at: now - 900, queued_reply_id: null },
    { pc_device_id: 'pc-old', session_id: 's-o', wait_event_id: 'w-o', kind: 'stop', answerable: true, assistant_excerpt: '', detail: {}, redactions: [], incomplete: false, opened_at: now - 50, queued_reply_id: null },
    { pc_device_id: PC, session_id: 's-d', wait_event_id: 'w-d', kind: 'stop', answerable: false, assistant_excerpt: '', detail: {}, redactions: [], incomplete: false, opened_at: now - 50, queued_reply_id: null },
  ],
  ...over,
});

test('needs you: the Queue page rule, oldest first, nothing of what was asked', () => {
  const r = needsYou(queue());
  assert.ok(r);
  assert.deepEqual(
    r.items.map((i) => [i.id, i.status, i.project, i.pc]),
    [
      ['s-p', 'PERMISSION', 'infra', 'Desk PC'],
      ['s-q', 'QUESTION', 'shop', 'Desk PC'],
    ],
  );
  assert.equal(r.atDesk, 2, 'one wait on a PC that went quiet, one no hook is holding');
  const kept = JSON.stringify(r);
  assert.doesNotMatch(kept, /SECRET|rm -rf|Red or blue/);
});

test('needs you: an answer that is not a queue is refused', () => {
  assert.equal(needsYou(null), null);
  assert.equal(needsYou({ ok: true }), null);
  assert.equal(needsYou('<html>'), null);
});

test('reading: each answer becomes the right state', async () => {
  const answer = (status, body, headers = { 'content-type': 'application/json' }) => async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  assert.equal((await readQueue('https://x.amplify.app', answer(200, queue()))).kind, 'ok');
  assert.deepEqual(await readQueue('https://x.amplify.app', answer(401, { ok: false, errorCode: 'not_signed_in' })), { kind: 'signed_out' });
  assert.deepEqual(await readQueue('https://x.amplify.app', answer(409, { ok: false, errorCode: 'page_out_of_date' })), { kind: 'unreachable', reason: 'outdated_site', status: 409 });
  assert.deepEqual(await readQueue('https://x.amplify.app', answer(503, { ok: false })), { kind: 'unreachable', reason: 'starting', status: 503 });
  assert.deepEqual(await readQueue('https://x.amplify.app', answer(500, 'oops', {})), { kind: 'unreachable', reason: 'server_error', status: 500 });
  assert.deepEqual(await readQueue('https://x.amplify.app', answer(200, '<html>', {})), { kind: 'unreachable', reason: 'bad_answer', status: 200 });
  assert.deepEqual(await readQueue('https://x.amplify.app', async () => { throw new TypeError('Failed to fetch'); }), { kind: 'unreachable', reason: 'network' });
});

test('reading: the request names the light and sends no page version', async () => {
  let seen;
  await readQueue('https://x.amplify.app', async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify(queue()), { status: 200 });
  });
  assert.equal(seen.url, 'https://x.amplify.app/api/v1/me/queue');
  assert.equal(seen.init.method, 'GET');
  assert.equal(seen.init.credentials, 'include');
  assert.equal(seen.init.redirect, 'error');
  assert.equal(seen.init.headers['x-dashlamp-client'], 'light/1');
  assert.equal('x-dashlamp-page' in seen.init.headers, false);
});

const KEY = `${Buffer.from('user-1').toString('base64url')}.${'0f'.repeat(16)}`;

test("needs you: the site's own verdict on a PC wins over the age of its last check-in", () => {
  // A PC only checks in when it has news, so an hour of silence does not mean it is off.
  const said = (reach) => queue({ pcs: queue().pcs.map((p) => (p.device_id === 'pc-old' ? { ...p, reach } : { ...p, reach: 'online' })) });
  assert.ok(needsYou(said('online')).items.some((i) => i.id === 's-o'));
  assert.ok(needsYou(said('checking')).items.some((i) => i.id === 's-o'), 'asked to check in a moment ago: not written off');
  assert.ok(!needsYou(said('unreachable')).items.some((i) => i.id === 's-o'));
  assert.ok(!needsYou(said('never_synced')).items.some((i) => i.id === 's-o'));
});

test('the change counter: taken from a queue answer only in its exact shape', () => {
  assert.equal(needsYou(queue()).counter, null, 'a site that sends none');
  assert.deepEqual(needsYou(queue({ mark: 12, mark_key: KEY })).counter, { key: KEY, mark: 12 });
  for (const [mark, key] of [[12, '../../x'], [12, `${KEY}/x`], [12, `${KEY}?a=1`], [-1, KEY], [1.5, KEY], ['12', KEY]]) {
    assert.equal(needsYou(queue({ mark, mark_key: key })).counter, null, `${mark} ${key}`);
  }
});

test('the change counter: one read with no cookie, and anything odd means "read the queue"', async () => {
  const seen = [];
  const answer = (status, body) => async (url, init) => {
    seen.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  assert.equal(await readCounter('https://x.amplify.app', KEY, answer(200, { ok: true, mark: 41 })), 41);
  assert.equal(seen[0].url, `https://x.amplify.app/api/v1/mark/${KEY}`);
  assert.equal(seen[0].init.credentials, 'omit');
  assert.equal(seen[0].init.redirect, 'error');
  assert.equal(seen[0].init.headers.cookie, undefined);
  assert.equal(await readCounter('https://x.amplify.app', KEY, answer(404, { ok: false, errorCode: 'no_such_counter' })), null);
  assert.equal(await readCounter('https://x.amplify.app', KEY, answer(503, 'down')), null);
  assert.equal(await readCounter('https://x.amplify.app', KEY, answer(200, { ok: true, mark: '41' })), null);
  assert.equal(await readCounter('https://x.amplify.app', KEY, answer(200, '<html>')), null);
  assert.equal(await readCounter('https://x.amplify.app', KEY, async () => { throw new TypeError('Failed to fetch'); }), null);
  const n = seen.length;
  assert.equal(await readCounter('https://x.amplify.app', '../../me/queue', answer(200, { ok: true, mark: 1 })), null);
  assert.equal(seen.length, n, 'a key of the wrong shape is never put in a URL');
});
