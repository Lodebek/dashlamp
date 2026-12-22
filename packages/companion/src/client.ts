import net from 'node:net';
import type { CompanionCommand } from '@dashlamp/core';
import type { CommandResponse } from './daemon.js';

export class NotRunningError extends Error {
  constructor() {
    super('The DashLamp companion is not running. Start it with: dashlamp start');
    this.name = 'NotRunningError';
  }
}

/** Sends one command to the running companion over the local pipe. */
export function sendCommand(pipe: string, cmd: CompanionCommand, timeoutMs = 30_000): Promise<CommandResponse> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipe);
    let buf = '';
    let done = false;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('The companion did not answer in time.'))), timeoutMs);
    sock.once('connect', () => sock.write(JSON.stringify(cmd) + '\n'));
    sock.on('error', (e: NodeJS.ErrnoException) =>
      finish(() => reject(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? new NotRunningError() : e)),
    );
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try {
        const res = JSON.parse(buf.slice(0, nl)) as CommandResponse;
        finish(() => resolve(res));
      } catch (e) {
        finish(() => reject(e));
      }
    });
    sock.on('close', () => finish(() => reject(new Error('The companion closed the connection.'))));
  });
}
