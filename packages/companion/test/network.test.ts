/** Calls that fail: what is written down about why, and how soon they are tried again. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeWatcher } from '../src/change-watcher.js';
import { CloudClient, networkCause } from '../src/cloud.js';

const failure = (code: string, name = 'Error') => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('https://example.invalid/secret-token'), { code, name }) });

describe('why a call got no answer', () => {
  it('is named from Node\'s codes, never from the message', () => {
    expect(networkCause(failure('ENOTFOUND'))).toEqual({ kind: 'dns', error_name: 'Error', error_code: 'ENOTFOUND' });
    expect(networkCause(failure('ECONNRESET')).kind).toBe('reset');
    expect(networkCause(failure('UND_ERR_SOCKET')).kind).toBe('reset');
    expect(networkCause(failure('UND_ERR_CONNECT_TIMEOUT')).kind).toBe('timeout');
    expect(networkCause(failure('CERT_HAS_EXPIRED')).kind).toBe('tls');
    expect(networkCause(Object.assign(new Error('x'), { name: 'TimeoutError' })).kind).toBe('timeout');
    expect(networkCause(failure('not a code: https://x'))).toMatchObject({ error_code: '' });
  });

  it('is reported with the kind of call only: no address, key or token', async () => {
    const seen: unknown[] = [];
    const cloud = new CloudClient({ fetch: () => Promise.reject(failure('ECONNRESET')), onNetworkError: (i) => seen.push(i) });
    const key = `${'a'.repeat(8)}.${'ab'.repeat(16)}`;
    await expect(cloud.readMark('https://example.invalid', key)).rejects.toMatchObject({ code: 'network' });
    await expect(cloud.uploadFolders('https://example.invalid', 'dlm_pc_secret', null)).rejects.toMatchObject({ code: 'network' });
    expect(seen).toMatchObject([
      { call: 'mark', kind: 'reset', error_code: 'ECONNRESET', in_a_row: 1 },
      { call: 'folders', in_a_row: 2 },
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/example|secret|abab/);
  });
});

describe('looking again soon while someone is looking', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('at once, then every second, then the usual back-off', async () => {
    const at: number[] = [];
    const began = Date.now();
    const w = new ChangeWatcher({
      readMark: async () => {
        at.push(Date.now() - began);
        throw new Error('network');
      },
      sync: async () => null,
      intervalMs: () => 1000,
      retryMs: (n) => [0, 1000, 1000, 1000][n - 1] ?? null,
    });
    w.start();
    await vi.advanceTimersByTimeAsync(40_000);
    w.stop();
    expect(at.slice(0, 5).map((t) => Math.round(t / 1000))).toEqual([0, 0, 1, 2, 3]);
    expect(at[5]! - at[4]!).toBeGreaterThanOrEqual(30_000);
  });
});
