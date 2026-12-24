'use client';

/** Where this device stands with one computer's keys, and the person's answer about its code. */
import { useCallback, useEffect, useState } from 'react';
import { answerPcCode, forgetPcCode, pcTrustFor } from '@/data/api';
import type { PcView } from '@/data/types';
import type { PcTrust } from '@/lib/pc-trust';

/** Two places on one screen can ask about the same computer; an answer in one updates the other. */
const listeners = new Set<() => void>();

export function usePcTrust(pc: PcView | undefined) {
  const [state, setState] = useState<{ id: string; trust: PcTrust } | null>(null);
  const [turn, setTurn] = useState(0);
  const id = pc?.device_id;
  // The keys as text, so a re-read of the same computer does not count as a change.
  const published = pc?.keys ? JSON.stringify(pc.keys) : '';

  useEffect(() => {
    const again = () => setTurn((n) => n + 1);
    listeners.add(again);
    return () => void listeners.delete(again);
  }, []);

  useEffect(() => {
    if (!id) return;
    let gone = false;
    void pcTrustFor(id, published ? JSON.parse(published) : undefined).then((trust) => {
      if (!gone) setState({ id, trust });
    });
    return () => {
      gone = true;
    };
  }, [id, published, turn]);

  const trust = state && state.id === id ? state.trust : null;

  const answer = useCallback(
    async (matches: boolean) => {
      if (!id || !trust) return;
      await answerPcCode(id, trust, matches);
      for (const l of listeners) l();
    },
    [id, trust],
  );
  const compareAgain = useCallback(async () => {
    if (!id) return;
    await forgetPcCode(id);
    for (const l of listeners) l();
  }, [id]);

  return { trust, answer, compareAgain };
}
