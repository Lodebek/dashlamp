import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./agentapi.mjs', import.meta.url));

export interface FakeAgentapi {
  /** The only folder on the sidecar's PATH. */
  bin: string;
  env: NodeJS.ProcessEnv;
  install(): void;
  remove(): void;
  mode(m: '' | 'fail' | 'error' | 'hang'): void;
  /** The arguments of each successful call. */
  sent(): string[][];
}

/** A stand-in agentapi in `dir`, launched the way Antigravity ships it (a .bat naming an .exe on Windows). */
export function fakeAgentapi(dir: string, home: string): FakeAgentapi {
  const bin = path.join(dir, 'bin');
  const win = process.platform === 'win32';
  const file = path.join(bin, win ? 'agentapi.bat' : 'agentapi');
  fs.mkdirSync(bin, { recursive: true });
  const api: FakeAgentapi = {
    bin,
    env: { PATH: bin, DASHLAMP_HOME: home, ...(win ? { SystemRoot: process.env.SystemRoot } : {}) },
    install() {
      const text = win
        ? `@echo off\r\n"${process.execPath}" "${SCRIPT}" "${dir}" %*\r\n`
        : `#!/bin/sh\nexec '${process.execPath}' '${SCRIPT}' '${dir}' "$@"\n`;
      fs.writeFileSync(file, text, { mode: 0o755 });
    },
    remove: () => fs.rmSync(file, { force: true }),
    mode: (m) => fs.writeFileSync(path.join(dir, 'mode'), m),
    sent() {
      try {
        return fs.readFileSync(path.join(dir, 'sent.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
      } catch {
        return [];
      }
    },
  };
  api.install();
  return api;
}
