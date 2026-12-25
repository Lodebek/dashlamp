/** The sidecar installer, in temporary folders only. */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installSidecar, sidecarPaths, sidecarStatus, uninstallSidecar } from '../install.mjs';

const temps = [];
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-sidecar-'));
  temps.push(dir);
  const hooksFile = path.join(dir, 'hooks.json');
  return { dir, hooksFile, ...sidecarPaths(hooksFile) };
}
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const put = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');
};

describe('the sidecar installer', () => {
  it('installs, enables, reports, and uninstalls, leaving other sidecars and settings as they were', () => {
    const s = setup();
    const other = path.join(s.dir, 'sidecars', 'mine', 'sidecar.json');
    put(other, { command: 'python3' });
    const before = { theme: 'x', sidecars: { mine: { enabled: true, projectId: 'p1' } }, plugins: { a: { enabled: false } } };
    put(s.configFile, before);
    const otherText = fs.readFileSync(other, 'utf8');

    const r = installSidecar({ hooksFile: s.hooksFile, node: 'C:\\node\\node.exe', stateHome: 'C:\\state' });
    expect(r).toMatchObject({ changed: true, enabled: true });
    expect(json(r.backupPath)).toEqual(before);
    expect(json(s.configFile)).toEqual({ ...before, sidecars: { ...before.sidecars, dashlamp: { enabled: true } } });
    expect(json(s.sidecarFile)).toMatchObject({ command: 'C:\\node\\node.exe', restart_policy: 'always', env: { DASHLAMP_HOME: 'C:\\state' } });
    expect(sidecarStatus({ hooksFile: s.hooksFile })).toMatchObject({ installed: true, enabled: true });
    expect(installSidecar({ hooksFile: s.hooksFile, node: 'C:\\node\\node.exe', stateHome: 'C:\\state' }).changed).toBe(false);

    expect(uninstallSidecar({ hooksFile: s.hooksFile }).changed).toBe(true);
    expect(json(s.configFile)).toEqual(before);
    expect(fs.readFileSync(other, 'utf8')).toBe(otherText);
    expect(fs.existsSync(path.dirname(s.sidecarFile))).toBe(false);
    expect(uninstallSidecar({ hooksFile: s.hooksFile }).changed).toBe(false);
  });

  it('leaves it off when the person turned it off', () => {
    const s = setup();
    put(s.configFile, { sidecars: { dashlamp: { enabled: false, projectId: 'p' } } });
    expect(installSidecar({ hooksFile: s.hooksFile }).enabled).toBe(false);
    expect(json(s.configFile).sidecars.dashlamp).toEqual({ enabled: false, projectId: 'p' });
  });

  it('refuses a malformed config.json or a sidecar it did not write, and writes nothing', () => {
    for (const bad of ['{ nope', '[]', '{"sidecars": []}', '{"sidecars": {"dashlamp": 1}}']) {
      const s = setup();
      put(s.configFile, bad);
      expect(() => installSidecar({ hooksFile: s.hooksFile })).toThrow();
      expect(fs.readFileSync(s.configFile, 'utf8')).toBe(bad);
      expect(fs.existsSync(s.sidecarFile)).toBe(false);
    }
    const s = setup();
    put(s.sidecarFile, { command: 'theirs' });
    put(s.configFile, { sidecars: { dashlamp: { enabled: true } } });
    expect(() => installSidecar({ hooksFile: s.hooksFile })).toThrow(/not written by DashLamp/);
    expect(uninstallSidecar({ hooksFile: s.hooksFile }).changed).toBe(false);
    expect(json(s.sidecarFile)).toEqual({ command: 'theirs' });
    expect(json(s.configFile)).toEqual({ sidecars: { dashlamp: { enabled: true } } });
  });
});
