/**
 * Files a session made: which ones are found, which are never listed or sent, and what leaves the
 * PC (a sealed list after the turn; sealed chunks only when a device asks by id).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FILE_CHUNK_BYTES,
  fileChunkContext,
  isMadeList,
  MADE_MAX_FILE_BYTES,
  MADE_MAX_LISTED,
  madeListContext,
  openSealed,
  openSealedBytes,
  uuid,
  type MadeList,
  type Sealed,
} from '@dashlamp/core';
import { addTurn, findMadeFiles, isForbiddenName, pdfPageCount, readForSending, writtenPaths, type FoundFile, type MadeEntry } from '../src/made-files.js';
import { CLAUDE_HOOK, cleanupTemps, runHook, sleep, startHarness, tempDir, waitFor, type Harness } from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels-marker')]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type/Page >> endobj\n%%EOF\n');

function write(root: string, rel: string, data: Buffer | string = PNG): string {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}
/** A folder link: a junction on Windows (needs no special right), a symbolic link elsewhere. */
const linkFolder = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

const names = async (folder: string, since = Date.now() - 60_000, written: string[] = []) =>
  (await findMadeFiles({ folder, sinceMs: since, written })).files.map((f) => path.relative(fs.realpathSync.native(folder), f.path).replace(/\\/g, '/')).sort();

describe('names that are never listed or sent', () => {
  it('refuses settings, key, certificate and credential files, whatever the case', () => {
    for (const n of [
      '.env',
      '.env.local',
      'prod.env',
      '.ENV',
      '.npmrc',
      '.mcp.json',
      'mcp.json',
      'CLAUDE.md',
      'claude.md',
      'CLAUDE.local.md',
      'AGENTS.md',
      'AGENTS.md. ',
      'id_rsa',
      'id_ed25519',
      'server.pem',
      'server.KEY',
      'cert.crt',
      'ca.cer',
      'store.pfx',
      'store.p12',
      'app.keystore',
      'release.jks',
      'putty.ppk',
      'vault.kdbx',
      'vpn.ovpn',
      'key.asc',
      'main.tfstate',
      'credentials',
      'credentials.json',
      'aws_credentials.csv',
      'secrets.yaml',
      'secret.txt',
      'password.txt',
      'client_secret_123.json',
      'service-account.json',
      'passwords.txt',
      'api-keys.txt',
      'access_token.json',
      'token.txt',
      'file.txt:stream',
    ]) {
      expect(isForbiddenName(n), n).toBe(true);
    }
  });
  it('lets ordinary files through', () => {
    for (const n of ['chart.png', 'deck.pdf', 'environment.md', 'keyboard.png', 'design-tokens.png', 'secret-garden.png', 'password-policy.pdf', 'readme.md', 'monkey.gif']) expect(isForbiddenName(n), n).toBe(false);
  });
});

describe('finding the files of a turn', () => {
  it('finds new and changed files, four folders deep, and skips what it must', async () => {
    const root = tempDir();
    write(root, 'old.png');
    await sleep(1600);
    const since = Date.now();
    write(root, 'chart.png');
    write(root, 'a/b/c/deep4.png');
    write(root, 'a/b/c/d/deep5.png');
    write(root, 'node_modules/x/dep.png');
    write(root, '.git/obj.png');
    write(root, '.hidden/x.png');
    write(root, '.env', 'API=1');
    write(root, 'sub/.env.local', 'API=1');
    write(root, 'CLAUDE.md', '# rules');
    write(root, 'sub/AGENTS.md', '# rules');
    write(root, 'key.pem', '-----BEGIN PRIVATE KEY-----\nabc\n');
    write(root, 'innocent.txt', '-----BEGIN RSA PRIVATE KEY-----\nabc\n');
    write(root, 'notes.txt', 'hello');
    expect(await names(root, since)).toEqual(['a/b/c/deep4.png', 'chart.png', 'notes.txt']);
  });

  it('decides the kind by the first bytes, caps the size, and counts PDF pages', async () => {
    const root = tempDir();
    write(root, 'really-text.png', 'just words');
    write(root, 'picture.txt', PNG);
    write(root, 'page.svg', '<svg/>');
    write(root, 'page.html', '<!doctype html>');
    write(root, 'deck.pdf', PDF);
    write(root, 'huge.png', Buffer.concat([PNG, Buffer.alloc(MADE_MAX_FILE_BYTES)]));
    const found = (await findMadeFiles({ folder: root, sinceMs: Date.now() - 60_000 })).files;
    const by = Object.fromEntries(found.map((f) => [f.name, f]));
    expect(by['really-text.png']!.type).toBeNull();
    expect(by['picture.txt']!.type).toBe('png');
    expect(by['page.svg']!.type).toBeNull();
    expect(by['page.html']!.type).toBeNull();
    expect(by['deck.pdf']).toMatchObject({ type: 'pdf', pages: 2 });
    expect(by['huge.png']!.type).toBeNull();
    expect(by['huge.png']!.size).toBeGreaterThan(MADE_MAX_FILE_BYTES);
    expect(pdfPageCount(Buffer.from('%PDF-1.7 compressed'))).toBeUndefined();
  });

  it('refuses anything reached through a link that leaves the folder, by walking or by a written path', async () => {
    const outside = tempDir();
    write(outside, 'private.png');
    const root = tempDir();
    linkFolder(outside, path.join(root, 'way-out'));
    linkFolder(path.join(root, 'kept'), path.join(root, 'way-in-broken'));
    write(root, 'kept/ok.png');
    expect(await names(root)).toEqual(['kept/ok.png']);
    expect(await names(root, undefined, [path.join(root, 'way-out', 'private.png'), path.join(outside, 'private.png'), '../private.png'])).toEqual(['kept/ok.png']);
    // And a link that leads back inside to something skipped is still skipped.
    write(root, 'node_modules/dep.png');
    linkFolder(path.join(root, 'node_modules'), path.join(root, 'innocent'));
    expect(await names(root, undefined, [path.join(root, 'innocent', 'dep.png')])).toEqual(['kept/ok.png']);
  });

  it('reads a file again only while it still passes every check', async () => {
    const outside = tempDir();
    write(outside, 'private.png');
    const root = tempDir();
    write(root, 'sub/chart.png');
    const f = (await findMadeFiles({ folder: root, sinceMs: 0 })).files[0]!;
    const entry: MadeEntry = { id: uuid(), name: f.name, size: f.size, type: f.type, at: 1, path: f.path };
    expect((await readForSending(root, entry))!.equals(PNG)).toBe(true);
    // Listed by name only: never read for sending.
    expect(await readForSending(root, { ...entry, type: null })).toBeNull();
    // Turned into something that may not be shown.
    fs.writeFileSync(f.path, 'now just words');
    expect(await readForSending(root, entry)).toBeNull();
    // Its folder swapped for a link that leads out.
    fs.rmSync(path.join(root, 'sub'), { recursive: true });
    write(outside, 'chart.png');
    linkFolder(outside, path.join(root, 'sub'));
    expect(await readForSending(root, entry)).toBeNull();
    // A path outside the folder, however it got into the list.
    expect(await readForSending(root, { ...entry, path: path.join(fs.realpathSync.native(outside), 'private.png') })).toBeNull();
  });

  it('does not walk the home folder or anything above it; only written files count there', async () => {
    const home = tempDir();
    write(home, 'other-programs.png');
    const mine = write(home, 'proj/mine.png');
    const r = await findMadeFiles({ folder: home, sinceMs: 0, home, written: [mine] });
    expect(r.broad).toBe(true);
    expect(r.files.map((f) => f.name)).toEqual(['mine.png']);
    expect((await findMadeFiles({ folder: path.join(home, 'proj'), sinceMs: 0, home })).broad).toBe(false);
    // Home named by a link to it is still home.
    const alias = path.join(tempDir(), 'alias');
    linkFolder(home, alias);
    expect((await findMadeFiles({ folder: home, sinceMs: 0, home: alias })).broad).toBe(true);
  });

  it('reads the Write and Edit paths of this turn from the transcript', async () => {
    const file = path.join(tempDir(), 't.jsonl');
    const use = (at: string, name: string, p: string) =>
      JSON.stringify({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: 'x', name, input: { file_path: p } }] } });
    fs.writeFileSync(file, [use('2026-12-22T10:00:00Z', 'Write', '/old'), use('2026-12-22T11:00:00Z', 'Write', '/new'), use('2026-12-22T11:00:01Z', 'Edit', '/edited'), use('2026-12-22T11:00:02Z', 'Read', '/read')].join('\n'));
    expect(await writtenPaths(file, Date.parse('2026-12-22T10:30:00Z'))).toEqual(['/new', '/edited']);
  });

  it('opens at most 20 files of a turn, moves a remade file to the new turn, and keeps the list bounded', () => {
    const found = (i: number): FoundFile => ({ path: `/p/${i}.png`, name: `${i}.png`, size: 1, type: 'png', changedMs: 1000 - i });
    const first = addTurn([], Array.from({ length: 25 }, (_, i) => found(i)), 10, uuid, (n) => n);
    expect(first.files.filter((f) => f.type !== null)).toHaveLength(20);
    expect(first.files.filter((f) => f.type === null)).toHaveLength(5);
    const second = addTurn(first.files, [found(3)], 20, uuid, (n) => n);
    expect(second.files).toHaveLength(25);
    expect(second.files[0]).toMatchObject({ name: '3.png', at: 20 });
    const many = addTurn(second.files, Array.from({ length: 200 }, (_, i) => found(100 + i)), 30, uuid, (n) => n);
    expect(many.files).toHaveLength(MADE_MAX_LISTED);
    expect(many.dropped).toBeGreaterThan(0);
  });
});

describe('a turn that makes files, end to end on the PC', () => {
  it('uploads a sealed list after the turn and sealed chunks only when a file is asked for by id', async () => {
    const work = tempDir();
    const P = claudePayloads('55555555-5555-4555-8555-555555555555', work);
    const hh = await startHarness();
    h = hh;
    await hh.phone.makeReadingKey();
    hh.cloud.phones = [hh.phone.listing()];
    const transcript = path.join(hh.home, 't.jsonl');
    fs.writeFileSync(transcript, '');
    const base = { transcript_path: transcript };
    await runHook(CLAUDE_HOOK, ['SessionStart'], { ...P.sessionStart, ...base }, hh.pipe);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], { ...P.prompt('make things'), ...base }, hh.pipe);
    const big = Buffer.concat([PNG, Buffer.alloc(FILE_CHUNK_BYTES, 7)]);
    write(work, 'zebra-project-chart.png', big);
    write(work, '.env', 'KEY=1');
    // A command moved the shell: the folder of record stays the one the session started in.
    await runHook(CLAUDE_HOOK, ['Stop'], { ...P.stop('Done.'), ...base, cwd: path.dirname(work) }, hh.pipe);

    await waitFor(() => hh.cloud.madeLists.length > 0, 8000, 'the sealed list');
    await sleep(200);
    expect(hh.cloud.fileChunks).toHaveLength(0);
    const up = hh.cloud.madeLists.at(-1) as { list: { session_id: string; sealed: Sealed } };
    expect(JSON.stringify(hh.cloud.madeLists)).not.toContain('zebra-project-chart');
    expect(JSON.stringify(hh.cloud.syncs)).not.toContain('zebra-project-chart');
    const session_id = up.list.session_id;
    const pc_device_id = hh.cloud.pcDeviceId;
    const list = JSON.parse(await openSealed(up.list.sealed, hh.phone.deviceId, hh.phone.reading!.privateKey, madeListContext({ session_id, pc_device_id }))) as MadeList;
    expect(isMadeList(list)).toBe(true);
    expect(list.files.map((f) => f.name)).toEqual(['zebra-project-chart.png']);
    expect(JSON.stringify(list)).not.toContain('.env');
    expect(JSON.stringify(list)).not.toContain(path.basename(work));
    const file = list.files[0]!;
    expect(file).toMatchObject({ type: 'png', size: big.length });

    const at = Math.floor(Date.now() / 1000);
    // An id this PC did not issue gets no bytes.
    const unknown = uuid();
    hh.cloud.fileRequests = [{ session_id, file_id: unknown, requested_at: at }];
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    await waitFor(() => hh.cloud.fileChunks.length === 1, 8000, 'the refusal');
    expect(hh.cloud.fileChunks[0]).toEqual({ unavailable: { session_id, file_id: unknown } });

    hh.cloud.fileChunks = [];
    hh.cloud.fileRequests = [{ session_id, file_id: file.id, requested_at: at }];
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    await waitFor(() => hh.cloud.fileChunks.length === 2, 8000, 'both chunks');
    hh.cloud.fileRequests = [];
    const got: Uint8Array[] = [];
    for (const [i, body] of hh.cloud.fileChunks.entries()) {
      const c = (body as { chunk: { part: number; parts: number; size: number; sealed: Sealed; file_id: string } }).chunk;
      expect(c).toMatchObject({ part: i, parts: 2, size: big.length, file_id: file.id });
      got.push(
        await openSealedBytes(c.sealed, hh.phone.deviceId, hh.phone.reading!.privateKey, fileChunkContext({ session_id, pc_device_id, file_id: file.id, part: i, parts: 2, size: big.length })),
      );
    }
    expect(Buffer.concat(got).equals(big)).toBe(true);
  }, 30_000);

  it('lists nothing when sharing conversations is turned off', async () => {
    const work = tempDir();
    const P = claudePayloads('66666666-6666-4666-8666-666666666666', work);
    const hh = await startHarness({ config: { share_conversation: false } });
    h = hh;
    await hh.phone.makeReadingKey();
    hh.cloud.phones = [hh.phone.listing()];
    await runHook(CLAUDE_HOOK, ['SessionStart'], P.sessionStart, hh.pipe);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('make things'), hh.pipe);
    write(work, 'chart.png');
    await runHook(CLAUDE_HOOK, ['Stop'], P.stop('Done.'), hh.pipe);
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    await sleep(400);
    expect(hh.cloud.madeLists).toHaveLength(0);
  });
});
