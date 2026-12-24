/** /demo/proof: the pretend computer refuses a forged Allow and accepts the real one, by the same core code a real one uses. */
import { describe, expect, it } from 'vitest';
import { createProof } from '@/components/demo-proof/sim-pc';

describe('the forged-answer proof', () => {
  it('refuses an Allow from a key it never trusted, then accepts the phone', async () => {
    const proof = await createProof(() => 1_900_000_000);
    expect(await proof.fromOurServers()).toBe(false);
    expect(await proof.fromYourPhone()).toBe(true);
  });
});
