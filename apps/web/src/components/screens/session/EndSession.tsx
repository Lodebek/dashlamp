'use client';

import { useState } from 'react';
import { askEndSession, getAsk } from '@/data/api';
import { endFailureText, followAsk } from '@/lib/ask-flow';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { Sheet } from '@/components/ui/Sheet';
import { Spinner } from '@/components/ui/Spinner';

export interface EndSessionInput {
  /** The session was started from a device, is still open, and this device can sign. */
  allowed: boolean;
  pcId: string | undefined;
  pcName: string;
  sessionId: string | undefined;
  working: boolean;
  /** The page already says the session has ended, so the confirmation is not said a second time. */
  endShown: boolean;
  onEnded: () => void;
}

type State = { kind: 'idle' } | { kind: 'ending' } | { kind: 'ended' } | { kind: 'failed'; why: string };

/** "End this session": the item in the "..." menu, the question before it, and how it went. */
export function useEndSession(input: EndSessionInput) {
  const [asking, setAsking] = useState(false);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const offered = input.allowed && state.kind !== 'ending' && state.kind !== 'ended';

  async function end() {
    setAsking(false);
    if (!input.pcId || !input.sessionId) return;
    setState({ kind: 'ending' });
    try {
      const sent = await askEndSession(input.pcId, input.sessionId);
      const outcome = await followAsk(sent.request_id, { get: getAsk, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() });
      if (outcome.kind === 'done') {
        setState({ kind: 'ended' });
        input.onEnded();
      } else setState({ kind: 'failed', why: endFailureText(outcome, input.pcName) });
    } catch (e) {
      setState({ kind: 'failed', why: e instanceof Error ? e.message : 'Something went wrong. Nothing was ended.' });
    }
  }

  return {
    menuItem: (close: () => void) =>
      offered ? (
        <button
          type="button"
          className={buttonClasses('secondary', 'lg') + ' w-full justify-start'}
          onClick={() => {
            close();
            setAsking(true);
          }}
        >
          <Icon name="xCircle" size={20} />
          End this session
        </button>
      ) : null,
    inline: (
      <>
        {state.kind === 'ending' ? (
          <p role="status" className="flex items-center justify-center gap-2 text-sm text-ink-2">
            <Spinner size={14} />
            <span>Ending…</span>
          </p>
        ) : state.kind === 'ended' && !input.endShown ? (
          <p role="status" className="flex items-center justify-center gap-2 text-sm font-medium text-ink">
            <Icon name="checkCircle" size={16} className="shrink-0 text-green-strong" />
            <span>Ended on {input.pcName}</span>
          </p>
        ) : state.kind === 'failed' ? (
          <p role="alert" className="text-center text-sm font-medium text-red-strong">
            {state.why}
          </p>
        ) : null}
        <Sheet open={asking} onClose={() => setAsking(false)} title="End this session">
          <div className="flex flex-col gap-3">
            <p className="text-ink">This closes the session&apos;s window on {input.pcName}. The conversation stays on that computer.</p>
            {input.working ? <p className="font-medium text-ink">It is still working. Ending it stops the work.</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => void end()}>
                End session
              </Button>
              <Button onClick={() => setAsking(false)}>Keep it open</Button>
            </div>
          </div>
        </Sheet>
      </>
    ),
  };
}
