'use client';

import { useEffect, useState } from 'react';
import { askShowCode, getAsk } from '@/data/api';
import { followAsk } from '@/lib/ask-flow';
import { BRAND } from '@/lib/brand';
import { Button } from './Button';

type CodeWindow = 'asking' | 'shown' | 'unreachable' | 'no_window';

/** A PC opens its window at most once in two minutes, so a device asks no more often than that. */
const ASK_AGAIN_AFTER_MS = 2 * 60_000;
const asked = new Map<string, { at: number; answer: Promise<CodeWindow> }>();

async function askForWindow(pcDeviceId: string): Promise<CodeWindow> {
  try {
    const sent = await askShowCode(pcDeviceId);
    const outcome = await followAsk(sent.request_id, { get: getAsk, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() });
    if (outcome.kind === 'done' || (outcome.kind === 'refused' && outcome.reason === 'too_soon')) return 'shown';
    return outcome.kind === 'refused' ? 'no_window' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

function useCodeWindow(pcDeviceId: string): CodeWindow {
  const [state, setState] = useState<CodeWindow>('asking');
  useEffect(() => {
    let gone = false;
    let entry = asked.get(pcDeviceId);
    if (!entry || Date.now() - entry.at >= ASK_AGAIN_AFTER_MS) {
      entry = { at: Date.now(), answer: askForWindow(pcDeviceId) };
      asked.set(pcDeviceId, entry);
    }
    setState('asking');
    void entry.answer.then((s) => {
      if (!gone) setState(s);
    });
    return () => {
      gone = true;
    };
  }, [pcDeviceId]);
  return state;
}

/** The question about the code of a computer. The code shown here is what this device received; the person compares. */
export function PcCodeQuestion({ pcDeviceId, pcName, code, onAnswer }: { pcDeviceId: string; pcName: string; code: string; onAnswer: (matches: boolean) => void }) {
  const win = useCodeWindow(pcDeviceId);
  const command = <code className="font-mono text-ink">{BRAND.cli} fingerprint</code>;
  return (
    <div className="flex flex-col gap-3" data-pc-code>
      <p role="status" className="font-semibold text-ink">
        {win === 'shown'
          ? `Look at ${pcName}. A window there is showing its code.`
          : win === 'asking'
            ? `Asking ${pcName} to show its code…`
            : win === 'unreachable'
              ? `${pcName} is not reachable.`
              : `${pcName} could not open a window for its code.`}
      </p>
      <p className="text-sm text-ink-2">Does it match this one?</p>
      <p className="font-mono text-2xl font-semibold tracking-wide text-ink wrap-anywhere" data-pc-code-value>
        {code}
      </p>
      {win === 'shown' || win === 'asking' ? (
        <p className="text-xs text-ink-2">No window? Run {command} on that computer.</p>
      ) : (
        <p className="text-sm text-ink-2">To see its code, run {command} on that computer.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" icon="check" onClick={() => onAnswer(true)}>
          Yes, it matches
        </Button>
        <Button onClick={() => onAnswer(false)}>No, it is different</Button>
      </div>
    </div>
  );
}
