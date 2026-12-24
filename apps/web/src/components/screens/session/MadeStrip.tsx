'use client';

/**
 * The files made in one turn, under that turn: a full-width card each, with the picture or the
 * first page of the PDF. Several scroll sideways. A card on screen on a trusted device loads its
 * preview by itself (up to 3 MB, three a visit, and only while "Preview files automatically" is
 * on); any other shows its name and size with Open. The whole card opens the full-screen viewer.
 * Other kinds of file are listed by name and size.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { MadeFile } from '@/lib/core';
import { cn } from '@/lib/cn';
import { fileDetail } from '@/lib/made-files';
import { usePreviewPref, readPreviewPref } from '@/lib/preview-pref';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { PdfPage, loadPdf } from './PdfPage';
import { AUTO_PREVIEW_MAX_BYTES, type MadeCache, type OpenedFile } from './use-made-files';

/** The share of the screen a preview may take; with its one line under it the card stays near half. */
const PREVIEW_SCREEN_SHARE = 0.45;

export function MadeStrip({ files, cache, pcName, onOpen }: { files: MadeFile[]; cache: MadeCache; pcName: string; onOpen: (files: MadeFile[], at: number) => void }) {
  const openable = files.filter((f) => f.type !== null);
  const listed = files.filter((f) => f.type === null);
  const several = openable.length > 1;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 py-1" data-made-files>
      {openable.length ? (
        <ul
          aria-label="Files made"
          className={cn('flex min-w-0 items-start gap-2', several && 'snap-x snap-mandatory overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:thin]')}
        >
          {openable.map((f, i) => (
            <li key={f.id} className={cn('min-w-0', several ? 'w-[78%] shrink-0 snap-start' : 'w-full')}>
              <MadeCard file={f} cache={cache} pcName={pcName} onOpen={() => onOpen(openable, i)} />
            </li>
          ))}
        </ul>
      ) : null}
      {listed.length ? (
        <ul className="flex flex-col gap-0.5 text-xs text-ink-2" aria-label={`Other files made. Open them on ${pcName}.`}>
          {listed.map((f) => (
            <li key={f.id} className="wrap-anywhere">
              <span className="font-medium text-ink">{f.name}</span> · {fileDetail(f)} · Open on {pcName}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type Loading = { kind: 'idle' } | { kind: 'declined' } | { kind: 'loading' } | { kind: 'problem'; words: string };

function MadeCard({ file, cache, pcName, onOpen }: { file: MadeFile; cache: MadeCache; pcName: string; onOpen: () => void }) {
  const [auto] = usePreviewPref();
  const [load, setLoad] = useState<Loading>({ kind: 'idle' });
  const root = useRef<HTMLDivElement>(null);
  const fetching = useRef<AbortController | null>(null);
  const opened = cache.get(file);
  const small = file.size <= AUTO_PREVIEW_MAX_BYTES;
  const { open, want } = cache;
  const fileRef = useRef(file);
  fileRef.current = file;

  const start = useCallback(() => {
    fetching.current?.abort();
    const ctl = new AbortController();
    fetching.current = ctl;
    setLoad({ kind: 'loading' });
    const fail = (words: string) => {
      if (fetching.current !== ctl || ctl.signal.aborted) return;
      setLoad({ kind: 'problem', words });
      ctl.abort();
    };
    // A preview does not wait for a PC that is away: it says so, and offers to try again.
    open(fileRef.current, ctl.signal, (w) => w.phase === 'unreachable' && fail(`${pcName} is not reachable, so there is no preview yet.`)).then(
      () => !ctl.signal.aborted && setLoad({ kind: 'idle' }),
      (e: unknown) => fail(e instanceof Error ? e.message : 'This file could not be opened.'),
    );
  }, [open, pcName]);

  const has = !!opened;
  useEffect(() => {
    // The stored choice is read directly: the state above starts as "on" until the page has loaded it.
    const el = root.current;
    if (!el || has || !small || !auto || !readPreviewPref()) return;
    let cancel: (() => void) | null = null;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      cancel = want(fileRef.current, (go) => (go ? start() : setLoad({ kind: 'declined' })));
    });
    seen.observe(el);
    return () => {
      seen.disconnect();
      cancel?.();
      fetching.current?.abort();
    };
  }, [file.id, file.at, has, small, auto, want, start]);

  useEffect(() => () => fetching.current?.abort(), []);

  const willLoad = !opened && small && auto && (load.kind === 'idle' || load.kind === 'loading');
  return (
    <div ref={root} data-made-card className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full min-w-0 flex-col text-left hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        {opened ? (
          <Preview opened={opened} />
        ) : willLoad ? (
          <span data-preview-skeleton className="flex h-48 w-full flex-col items-center justify-center gap-2 bg-surface-2 px-3 text-center">
            <span aria-hidden="true" className="h-24 w-32 animate-shimmer rounded-lg bg-surface-3" />
            <span className="text-xs text-ink-2">Getting a preview from {pcName}…</span>
          </span>
        ) : null}
        <span className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-sm">
          <Icon name="eye" size={16} className="shrink-0 text-ink-2" />
          <span className="min-w-0 truncate font-medium text-ink">{file.name}</span>
          <span className="shrink-0 text-xs text-ink-2">{fileDetail(file)}</span>
          {!opened && !willLoad ? (
            <span className="ml-auto shrink-0 rounded-lg border border-line-strong/60 px-3 py-1 text-sm font-semibold text-ink">Open</span>
          ) : null}
        </span>
      </button>
      {load.kind === 'problem' && !opened ? (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2 text-sm text-ink-2">
          <span>{load.words}</span>
          <Button size="sm" variant="ghost" icon="refresh" onClick={start}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The whole picture, or the whole first page, fitted: never cropped. */
function Preview({ opened }: { opened: OpenedFile }) {
  if (opened.type === 'pdf') return <PdfPreview bytes={opened.bytes} />;
  return (
    <span className="flex w-full justify-center bg-surface-2">
      {/* A picture from this device's memory; next/image has nothing to add to it. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={opened.url} alt="" className="h-auto w-auto max-w-full object-contain" style={{ maxHeight: `${PREVIEW_SCREEN_SHARE * 100}dvh` }} />
    </span>
  );
}

function PdfPreview({ bytes }: { bytes: Uint8Array }) {
  const box = useRef<HTMLSpanElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  const [room, setRoom] = useState({ w: 0, h: 0 });

  useEffect(() => {
    let gone = false;
    let loaded: PDFDocumentProxy | null = null;
    loadPdf(bytes).then(
      (d) => {
        loaded = d;
        if (gone) void d.loadingTask.destroy();
        else setDoc(d);
      },
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
      void loaded?.loadingTask.destroy();
    };
  }, [bytes]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setRoom({ w: el.clientWidth, h: Math.round(window.innerHeight * PREVIEW_SCREEN_SHARE) });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <span ref={box} className="relative flex min-h-24 w-full items-center justify-center bg-surface-2">
      {failed ? <span className="px-3 py-6 text-sm text-ink-2">This PDF could not be drawn here.</span> : null}
      {doc ? <PdfPage doc={doc} page={1} width={room.w} height={room.h} label="First page" zoom={1} /> : null}
      {doc && doc.numPages > 1 ? (
        <span className="absolute right-2 bottom-2 rounded-full bg-black/70 px-2 py-0.5 text-xs font-medium text-white">1 of {doc.numPages}</span>
      ) : null}
    </span>
  );
}
