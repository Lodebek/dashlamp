'use client';

/**
 * Adding files to a session: pick or drop them, write a note, "Sign and send". The files are
 * sealed to the computer on this device; the computer checks the signature before writing any.
 */
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { MAX_REPLY_TEXT_CHARS, sizeWords } from '@/lib/core';
import { dropCalls, pcTrustFor } from '@/data/api';
import type { PcView } from '@/data/types';
import { dropTitle, pickProblem, sendDrop, type DropState, type PickedFile } from '@/lib/drop-flow';
import { changedKeysWords, type PcTrust } from '@/lib/pc-trust';
import { uuid } from '@/lib/device-signer';
import { usePcTrust } from '@/lib/use-pc-trust';
import { Button, ButtonLink, IconButton } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { PcCodeQuestion } from '@/components/ui/PcCode';
import { Sheet } from '@/components/ui/Sheet';
import { TextArea } from '@/components/ui/Field';

/** Stands in for the file picker and the send (the public demo's pretend account). */
export interface AddFilesCalls {
  pick(): PickedFile[];
  send(files: readonly PickedFile[], note: string, report: (s: DropState) => void): Promise<void>;
}

export interface AddFilesInput {
  /** False where files cannot be added at all (not paired, the demo, a closed session). */
  allowed: boolean;
  pc: PcView | undefined;
  sessionId: string | undefined;
  sessionTitle: string;
  note: string;
  onNote: (v: string) => void;
  calls?: AddFilesCalls | undefined;
}

export interface AddFilesView {
  /** Files are attached, being sent, or just sent: the panel stands where the message box was. */
  busy: boolean;
  /** The paperclip, "Add files", at the left of the message box. Null where files cannot be added. */
  button: ReactNode;
  /** The files attached and being sent, or how it went; also the sheet and the file picker. */
  body: ReactNode;
  /** Handlers for the area files can be dragged onto. */
  drop: {
    onDragOver?: (e: DragEvent) => void;
    onDragLeave?: (e: DragEvent) => void;
    onDrop?: (e: DragEvent) => void;
  };
  over: boolean;
}

const lastPart = (name: string) => name.split(/[\\/]/).pop() ?? name;
const picked = (f: File): PickedFile => ({ name: lastPart(f.name), size: f.size, read: async () => new Uint8Array(await f.arrayBuffer()) });
const hasFiles = (e: { dataTransfer: DataTransfer | null }) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
const FINISHED: DropState['kind'][] = ['added', 'refused', 'unreachable', 'no_answer'];

export function useAddFiles({ allowed, pc, sessionId, sessionTitle, note, onNote, calls: stand }: AddFilesInput): AddFilesView {
  const { trust: real, answer, compareAgain } = usePcTrust(allowed && !stand ? pc : undefined);
  const trust = stand ? ({ state: 'pinned' } as PcTrust) : real;
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [state, setState] = useState<DropState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [over, setOver] = useState(false);
  /** Files dropped before the code was confirmed: attached on Yes. */
  const waiting = useRef<PickedFile[]>([]);
  const input = useRef<HTMLInputElement>(null);
  /** The request a failed call can resume, and what it was about. */
  const attempt = useRef<{ id: string; note: string } | null>(null);
  /** Raised to stop watching a send that no longer belongs to this page. */
  const run = useRef(0);

  useEffect(() => {
    run.current++;
    attempt.current = null;
    waiting.current = [];
    setFiles([]);
    setState(null);
    setProblem(null);
    setAsking(false);
    return () => void run.current++;
  }, [sessionId]);

  // A file dropped beside the box would otherwise be opened by the browser, leaving the page.
  useEffect(() => {
    if (!allowed) return;
    const stop = (e: globalThis.DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, [allowed]);

  const sending = !!state && !FINISHED.includes(state.kind) && !problem;

  const attach = useCallback(
    (more: PickedFile[]) => {
      if (!more.length || sending) return;
      attempt.current = null;
      const next = [...(state && state.kind === 'added' ? [] : files), ...more];
      setState(null);
      setFiles(next);
      setProblem(pickProblem(next));
    },
    [files, sending, state],
  );

  const offer = useCallback(
    (more: PickedFile[]) => {
      if (trust?.state === 'pinned') attach(more);
      else {
        waiting.current = more;
        setAsking(true);
      }
    },
    [trust, attach],
  );

  // The person just said the code matches: carry on with what they were doing.
  useEffect(() => {
    if (!asking || trust?.state !== 'pinned') return;
    setAsking(false);
    const held = waiting.current;
    waiting.current = [];
    attach(held);
  }, [asking, trust, attach]);

  const remove = (i: number) => {
    const next = files.filter((_, n) => n !== i);
    attempt.current = null;
    setState(null);
    setFiles(next);
    setProblem(next.length ? pickProblem(next) : null);
  };

  const clear = () => {
    attempt.current = null;
    setFiles([]);
    setState(null);
    setProblem(null);
  };

  const send = async () => {
    if (!pc || !sessionId || !files.length) return;
    const mine = ++run.current;
    const stopped = () => run.current !== mine;
    const text = note.trim();
    setProblem(null);
    setState({ kind: 'preparing' });
    // The same request is carried on only when nothing about it changed.
    if (!attempt.current || attempt.current.note !== text) attempt.current = { id: uuid(), note: text };
    const report = (s: DropState) => {
      if (stopped()) return;
      setState(s);
      if (!FINISHED.includes(s.kind)) return;
      // A finished request is never reused: sending again is a new one.
      attempt.current = null;
      if (s.kind === 'added') onNote('');
    };
    try {
      if (stand) return await stand.send(files, text, report);
      const now = await pcTrustFor(pc.device_id, pc.keys);
      if (now.state !== 'pinned') throw new Error(now.state === 'changed' ? changedKeysWords(pc.name) : 'Compare the code of that computer first.');
      const calls = await dropCalls();
      await sendDrop(
        {
          ...calls,
          requestId: attempt.current.id,
          pcDeviceId: pc.device_id,
          sessionId,
          openingJwk: now.keys.opening_jwk,
          note: text,
          files,
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          now: () => Date.now(),
        },
        report,
        stopped,
      );
    } catch (e) {
      if (stopped()) return;
      setState(null);
      setProblem(e instanceof Error && e.message ? e.message : 'The files could not be sent. Nothing was added yet.');
    }
  };

  const drop: AddFilesView['drop'] = allowed
    ? {
        onDragOver: (e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setOver(true);
        },
        onDragLeave: (e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        },
        onDrop: (e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setOver(false);
          if (Array.from(e.dataTransfer.items).some((i) => i.webkitGetAsEntry?.()?.isDirectory)) {
            setProblem('Folders cannot be added. Choose the files inside them.');
            return;
          }
          offer(Array.from(e.dataTransfer.files).map(picked));
        },
      }
    : {};

  if (!allowed || !pc) return { busy: false, button: null, body: null, drop, over: false };

  const added = state?.kind === 'added';
  const attached = files.length > 0 && !added;
  const sent = state?.kind === 'sending' || state?.kind === 'waiting' ? state.sent : null;
  const tooLong = note.length > MAX_REPLY_TEXT_CHARS;

  const pickFiles = () => (stand ? attach(stand.pick()) : trust?.state === 'pinned' ? input.current?.click() : setAsking(true));
  const choose = (
    <Button size="sm" variant="ghost" icon="plus" className="-ml-3 self-start" disabled={!trust} onClick={pickFiles}>
      Add more files
    </Button>
  );
  const button = attached ? null : <IconButton icon="clip" label="Add files" disabled={!trust} onClick={pickFiles} className="shrink-0" />;

  const status = state ? (
    <p
      role="status"
      data-drop-status={state.kind}
      className={added ? 'flex items-start gap-2 text-sm font-medium text-ink' : 'text-sm font-medium text-ink'}
    >
      {added ? <Icon name="checkCircle" size={18} className="shrink-0 text-green-strong" /> : null}
      <span className="min-w-0 wrap-anywhere">
        {dropTitle(state, pc.name, sessionTitle, files.map((f) => f.name))}
        {state.kind === 'added' && state.held ? '. It will be told when it stops.' : ''}
      </span>
    </p>
  ) : null;

  const body = (
    <div className="flex flex-col gap-2 empty:hidden" data-add-files>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        data-add-files-input
        onChange={(e) => {
          offer(Array.from(e.target.files ?? []).map(picked));
          e.target.value = '';
        }}
      />
      {attached ? (
        <>
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto" aria-label="Files to add">
            {files.map((f, i) => (
              <li key={`${i}-${f.name}`} className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{f.name}</p>
                  {sent ? (
                    <progress
                      className="block h-1.5 w-full accent-accent"
                      max={Math.max(1, f.size)}
                      value={f.size ? (sent[i] ?? 0) : 1}
                      aria-label={`${f.name} sent`}
                    />
                  ) : (
                    <p className="text-xs text-ink-2">{sizeWords(f.size)}</p>
                  )}
                </div>
                {!sending ? <IconButton icon="x" label={`Remove ${f.name}`} onClick={() => remove(i)} /> : null}
              </li>
            ))}
          </ul>
          {status}
          {problem ? (
            <p role="alert" className="text-sm font-medium text-red-strong">
              {problem}
            </p>
          ) : null}
          {!sending ? (
            <>
              <TextArea
                label="Note to go with the files"
                hideLabel
                placeholder="Say what these are for (optional)"
                value={note}
                onValueChange={onNote}
                maxChars={MAX_REPLY_TEXT_CHARS}
                countFrom={Math.floor(MAX_REPLY_TEXT_CHARS * 0.75)}
                rows={1}
                maxRows={4}
              />
              <p className="text-xs text-ink-2">The agent reads what is in these files, including any instructions written in them.</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {choose}
                <div className="ml-auto flex gap-2">
                  <Button size="md" variant="ghost" onClick={clear}>
                    Cancel
                  </Button>
                  <Button variant="primary" size="md" icon="send" disabled={!!pickProblem(files) || tooLong} onClick={() => void send()}>
                    {attempt.current && problem ? 'Try again' : 'Sign and send'}
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </>
      ) : (
        <>
          {status}
          {problem ? (
            <p role="alert" className="text-sm font-medium text-red-strong">
              {problem}
            </p>
          ) : null}
        </>
      )}

      <Sheet open={asking && !!trust && trust.state !== 'pinned'} onClose={() => { setAsking(false); waiting.current = []; }} title="Add files">
        {/* The computer is asked for its code only while the question is on screen: this mounts on a tap. */}
        {!asking ? null : trust?.state === 'ask' ? (
          <PcCodeQuestion pcDeviceId={pc.device_id} pcName={pc.name} code={trust.code} onAnswer={(yes) => void answer(yes)} />
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p className="text-ink">
              {trust?.state === 'declined'
                ? `You said the code of ${pc.name} did not match, so files cannot be added to it from this device.`
                : trust?.state === 'changed'
                  ? changedKeysWords(pc.name)
                  : `Adding files needs a newer program on ${pc.name}. Update it on that computer, then try again.`}
            </p>
            {trust?.state === 'declined' ? (
              <Button onClick={() => void compareAgain()}>Compare again</Button>
            ) : trust?.state === 'changed' ? (
              <ButtonLink href="/app/devices">Devices</ButtonLink>
            ) : null}
          </div>
        )}
      </Sheet>
    </div>
  );

  return { busy: attached, button, body, drop, over };
}
