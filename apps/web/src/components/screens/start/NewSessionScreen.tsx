'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getStart, sendStart, withdrawStart } from '@/data/api';
import type { StartView } from '@/data/types';
import { START_MAX_CHARS } from '@/lib/core';
import { forgetShared, sharedText, stashSharedFromAddress } from '@/lib/shared-text';
import { pickChoice, readChoice, saveChoice, type Choice } from '@/lib/start-choice';
import { followStart, statusTitle, type StartState } from '@/lib/start-flow';
import { setPendingStart } from '@/lib/pending-start';
import { PageBody, PageHeader } from '@/components/app/Page';
import { Banner } from '@/components/ui/Banner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { TextArea } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { SkeletonCards } from '@/components/ui/Skeleton';
import { StartTranscript } from './StartTranscript';

export interface NewSessionScreenProps {
  view: StartView | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
  /** The public demo's pretend account: the words are given, and nothing leaves the page or is stored. */
  pretend?: StartPretend;
}

export interface StartPretend {
  words: string;
  send: typeof sendStart;
  get: typeof getStart;
  withdraw: typeof withdrawStart;
  started: (sessionId: string, start: { text: string; pcName: string }) => void;
}

export function NewSessionScreen({ view, loading, error, onReload, pretend }: NewSessionScreenProps) {
  const [want, setWant] = useState<Partial<Choice>>({});
  const [words, setWords] = useState('');
  /** Set from the moment "Sign and start" is pressed: the screen is then the conversation. */
  const [sent, setSent] = useState<{ text: string; pc: string; state: StartState | null; failed: string | null } | null>(null);
  const router = useRouter();
  const gone = useRef(false);

  useEffect(() => {
    gone.current = false;
    if (pretend) return () => void (gone.current = true);
    stashSharedFromAddress();
    setWords(sharedText());
    setWant(readChoice());
    return () => {
      gone.current = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const given = pretend?.words;
  useEffect(() => {
    if (given !== undefined) setWords(given);
  }, [given]);

  const computers = view?.computers ?? [];
  const choice = pickChoice(computers, want);
  const pc = computers.find((c) => c.device_id === choice.pc);
  const ready = !!view?.paired && !!pc && !!choice.folder && words.trim() !== '' && words.length <= START_MAX_CHARS && !sent;

  async function start() {
    if (!ready || !pc) return;
    const text = words;
    const name = pc.name;
    setSent({ text, pc: name, state: null, failed: null });
    if (!pretend) saveChoice(choice);
    try {
      const request = await (pretend?.send ?? sendStart)({ pc_device_id: choice.pc, folder_id: choice.folder, text });
      // What has been sent is not offered again.
      if (!pretend) forgetShared();
      await followStart(
        request.request_id,
        { get: pretend?.get ?? getStart, withdraw: pretend?.withdraw ?? withdrawStart, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() },
        (state) => {
          if (state.kind === 'started' && pretend) pretend.started(state.session_id, { text, pcName: name });
          else if (state.kind === 'started') {
            setPendingStart(state.session_id, { text, pcName: name });
            // Replace, so that Back goes to the Queue and a reload stays on the session.
            router.replace(`/app/session/${state.session_id}`);
          }
          setSent({ text, pc: name, state, failed: null });
        },
        () => gone.current,
      );
    } catch (e) {
      setSent({ text, pc: name, state: null, failed: e instanceof Error ? e.message : 'Something went wrong. Nothing was started.' });
    }
  }

  if (sent) {
    const { state } = sent;
    const problem = sent.failed ?? (state && state.kind !== 'sent' && state.kind !== 'started' ? statusTitle(state, sent.pc) : null);
    return (
      <>
        <PageHeader title="New session" back={{ href: '/app', label: 'Back to the queue' }} />
        <PageBody>
          <StartTranscript
            text={sent.text}
            status={state?.kind === 'started' ? `Started on ${sent.pc}` : `Sent to ${sent.pc}…`}
            problem={problem}
            onRetry={() => {
              setWords(sent.text);
              setSent(null);
            }}
          />
        </PageBody>
      </>
    );
  }

  return (
    <>
      <PageHeader title="New session" subtitle="Start work on one of your computers" back={{ href: '/app', label: 'Back to the queue' }} />
      <PageBody>
        {error && !view ? (
          <Banner tone="error" title="Couldn't load your computers" live action={<Button size="sm" icon="refresh" onClick={onReload}>Try again</Button>}>
            {error}
          </Banner>
        ) : null}
        {loading && !view ? <SkeletonCards count={1} label="Loading your computers" /> : null}

        {view && !view.paired ? (
          <Banner tone="warn" title="Pair this device first" action={<ButtonLink href="/app/devices" variant="primary" size="sm">Go to Devices</ButtonLink>}>
            A new session is signed on this device, and your computer only accepts devices you have paired and said Yes to.
          </Banner>
        ) : null}
        {view && view.paired && computers.length === 0 ? (
          <Banner tone="info" title="No computer yet" action={<ButtonLink href="/app/setup" variant="primary" size="sm">Start setup</ButtonLink>}>
            Connect a computer, then start sessions on it from here.
          </Banner>
        ) : null}

        {view && view.paired && pc ? (
          <Card>
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void start();
              }}
            >
              {computers.length > 1 ? (
                <SegmentedControl
                  label="Computer"
                  hideLabel={false}
                  fullWidth
                  options={computers.map((c) => ({ value: c.device_id, label: c.name }))}
                  value={choice.pc}
                  onChange={(v) => setWant({ pc: v, folder: want.folder })}
                />
              ) : (
                <p className="text-sm text-ink-2">
                  On <strong className="text-ink">{pc.name}</strong>
                </p>
              )}

              {pc.folders && pc.folders.length > 0 ? (
                <fieldset className="min-w-0">
                  <legend className="mb-1.5 text-sm font-medium text-ink">Folder</legend>
                  <div className="flex flex-col gap-1">
                    {pc.folders.map((f) => (
                      <label key={f.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-line px-3 has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
                        <input type="radio" name="folder" className="size-4 accent-current" checked={choice.folder === f.id} onChange={() => setWant({ pc: choice.pc, folder: f.id })} />
                        <span className="min-w-0 wrap-anywhere text-ink">{f.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : (
                <Banner tone="info" title={`No folders from ${pc.name} yet`}>
                  Folders are chosen at the computer. On {pc.name}, run <code className="font-mono text-ink">dashlamp folders add &lt;folder&gt;</code>. If
                  you have just paired this device, press Yes on {pc.name} first.
                </Banner>
              )}

              <TextArea
                label="What should it do?"
                value={words}
                onValueChange={setWords}
                maxChars={START_MAX_CHARS}
                rows={4}
                placeholder="Type, or use your keyboard's microphone"
              />

              <Button type="submit" variant="primary" size="lg" icon="key" fullWidth disabled={!ready} >
                Sign and start
              </Button>
              {pretend ? null : (
                <p className="text-sm text-ink-2">
                  Signed on this device. {pc.name} checks it, then opens a session in a minimized window.
                </p>
              )}
            </form>
          </Card>
        ) : null}

      </PageBody>
    </>
  );
}
