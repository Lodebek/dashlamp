import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export function tempDir(prefix = 'dashlamp-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function testPipePath(dir) {
  const id = randomBytes(6).toString('hex');
  return process.platform === 'win32' ? `\\\\.\\pipe\\dashlamp-test-${id}` : path.join(dir ?? tempDir(), `s-${id}.sock`);
}

/**
 * A stand-in companion: records each request and answers with whatever `answer(request)` returns
 * (an object to send, the string 'hang' to never answer, or 'close' to drop the connection).
 */
export async function fakeCompanion(pipe, answer) {
  const requests = [];
  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => {});
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', async (c) => {
      buf += c;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl));
      requests.push(req);
      const a = await answer(req);
      if (a === 'hang') return;
      if (a === 'close') return sock.destroy();
      sock.end((typeof a === 'string' ? a : JSON.stringify(a)) + '\n');
    });
  });
  await new Promise((r) => server.listen(pipe, r));
  return {
    requests,
    close: () =>
      new Promise((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** Runs a hook script as Claude Code would: payload on stdin, then reads stdout, stderr, exit code. */
export function runHook(script, args, payload, env = {}, opts = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: '1', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr, ms: Date.now() - started, child }));
    if (opts.onSpawn) opts.onSpawn(child);
    child.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
}
