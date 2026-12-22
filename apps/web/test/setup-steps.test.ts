import { describe, expect, it } from 'vitest';
import { setupFrom } from '../src/lib/setup-steps';

type Q = Parameters<typeof setupFrom>[0];
const pc = (over: Record<string, unknown> = {}) => ({ device_id: 'pc1', name: 'Desk', platform: 'win32', away: false, revoked: false, last_seen_at: null, ...over });
const q = (over: Partial<Record<keyof Q, unknown[]>> = {}): Q => ({ pcs: [], phones: [], replies: [], sessions: [], ...over }) as unknown as Q;
const step = (s: ReturnType<typeof setupFrom>, id: string) => s.steps.find((x) => x.id === id)!;

describe('setup steps, worked out from the queue', () => {
  it('nothing paired: installing is the step to do', () => {
    const s = setupFrom(q());
    expect(step(s, 'install').state).toBe('current');
    expect(step(s, 'pair_pc').state).toBe('todo');
  });

  it('a PC has paired but not checked in yet: waiting, not a problem, and it says what to do if nothing happens', () => {
    const s = setupFrom(q({ pcs: [pc()] }));
    const p = step(s, 'pair_pc');
    expect(p.state).toBe('waiting');
    expect(p.problem).toBeUndefined();
    expect(p.note).toMatch(/start`/);
    expect(step(s, 'install').state).toBe('done');
    expect(step(s, 'pair_phone').state).toBe('todo'); // one open step at a time
  });

  it('the PC has checked in: that step is done and the phone is next', () => {
    const s = setupFrom(q({ pcs: [pc({ last_seen_at: 100 })] }));
    expect(step(s, 'pair_pc').state).toBe('done');
    expect(step(s, 'pair_phone').state).toBe('current');
  });

  it('a removed PC does not count as paired', () => {
    expect(step(setupFrom(q({ pcs: [pc({ revoked: true, last_seen_at: 100 })] })), 'install').state).toBe('current');
  });

  it('the PC refused a reply from a phone it does not trust: that is a real problem and says so', () => {
    const s = setupFrom(
      q({
        pcs: [pc({ last_seen_at: 100 })],
        phones: [{ device_id: 'ph1', revoked: false }],
        replies: [{ device_id: 'ph1', status: 'rejected', reason: 'unknown_device' }],
      }),
    );
    const t = step(s, 'trust_phone');
    expect(t.state).toBe('problem');
    expect(t.problem).toMatch(/trust <code>/);
  });
});
