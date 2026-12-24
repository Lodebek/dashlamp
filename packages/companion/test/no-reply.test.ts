/** The one reason a session cannot be answered from a device (src/no-reply.ts). */
import { describe, expect, it } from 'vitest';
import { hookedNoReply, LISTEN_LIMIT_SECONDS, seenNoReply, type HookedFacts, type SeenFacts } from '../src/no-reply.js';

const hooked = (over: Partial<HookedFacts> = {}): HookedFacts => ({ adapter: 'claude-code', status: 'IDLE', answerable: false, trusted: true, listened: false, stopMode: 'listen', quietSeconds: 3600, ...over });
const seen = (over: Partial<SeenFacts> = {}): SeenFacts => ({ adapter: 'claude-code', status: 'IDLE', hookedBefore: false, listenerAlive: false, quietSeconds: 3600, ...over });

describe('a session the hooks report', () => {
  it('has no reason while it can be answered', () => {
    expect(hookedNoReply(hooked({ answerable: true }))).toBeUndefined();
  });
  it('ended, working, waiting at the PC, no trusted device', () => {
    expect(hookedNoReply(hooked({ status: 'DONE' }))).toBe('ended');
    expect(hookedNoReply(hooked({ status: 'WORKING' }))).toBe('working');
    expect(hookedNoReply(hooked({ notWaiting: true }))).toBe('working');
    expect(hookedNoReply(hooked({ status: 'PERMISSION' }))).toBe('at_pc');
    expect(hookedNoReply(hooked({ stopMode: 'block' }))).toBe('at_pc');
    expect(hookedNoReply(hooked({ adapter: 'antigravity', stopMode: 'block' }))).toBe('at_pc');
    expect(hookedNoReply(hooked({ trusted: false }))).toBe('no_trusted_device');
  });
  it('a listener that has gone: the window was closed, or seven days passed', () => {
    expect(hookedNoReply(hooked({ listened: true }))).toBe('ended');
    expect(hookedNoReply(hooked({ listened: true, quietSeconds: LISTEN_LIMIT_SECONDS }))).toBe('idle');
  });
  it('no listener ever: the hooks need updating, once a listener has had time to start', () => {
    expect(hookedNoReply(hooked())).toBe('needs_update');
    expect(hookedNoReply(hooked({ stopMode: 'rewake', quietSeconds: 1 }))).toBe('needs_update');
    expect(hookedNoReply(hooked({ quietSeconds: 1 }))).toBeUndefined();
  });
});

describe('a session only Amberlight lists', () => {
  it('is not connected when the hooks never reported for it, working or not', () => {
    expect(seenNoReply(seen())).toBe('not_connected');
    expect(seenNoReply(seen({ status: 'WORKING' }))).toBe('not_connected');
    expect(seenNoReply(seen({ quietSeconds: LISTEN_LIMIT_SECONDS }))).toBe('not_connected');
  });
  it('one the hooks once reported is never called not connected', () => {
    expect(seenNoReply(seen({ hookedBefore: true }))).toBe('ended');
    expect(seenNoReply(seen({ hookedBefore: true, quietSeconds: LISTEN_LIMIT_SECONDS }))).toBe('idle');
    expect(seenNoReply(seen({ hookedBefore: true, status: 'WORKING' }))).toBe('working');
    expect(seenNoReply(seen({ hookedBefore: true, listenerAlive: true }))).toBe('not_listening');
  });
  it('a browser chat tab is said to be one', () => {
    expect(seenNoReply(seen({ adapter: 'browser' }))).toBe('chat_tab');
  });
});
