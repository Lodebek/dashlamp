'use client';

/**
 * A made file, full screen, in this page: no other program and no frame. Pinch or double-tap to
 * zoom, drag to move, swipe sideways for the next page or the next file of the same turn. Buttons
 * and arrow keys do the same. Download saves the file under its own name; Share opens the device's
 * share sheet with the file attached, where the browser can. Both act on the bytes already held.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { MadeFile } from '@/lib/core';
import { Icon } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/Spinner';
import { canShareFile, shareFile } from '@/lib/file-share';
import { unreachableText, type FileWait } from '@/lib/file-fetch';
import { PdfPage, loadPdf } from './PdfPage';
import type { MadeCache, OpenedFile } from './use-made-files';

const MAX_ZOOM = 6;
/** How far a finger must travel sideways to mean "next". */
const SWIPE_PX = 50;

interface View {
  scale: number;
  x: number;
  y: number;
}
const FIT: View = { scale: 1, x: 0, y: 0 };

export interface FileViewerProps {
  /** The openable files of one turn, in order. */
  files: MadeFile[];
  start: number;
  cache: MadeCache;
  pcName: string;
  onClose: () => void;
  /** Stands in for the device's share sheet (the public demo, which never opens the real one). */
  onShare?: ((file: MadeFile) => void) | undefined;
}

const barButton =
  'inline-flex h-11 min-w-11 items-center justify-center rounded-xl px-3 text-sm font-medium text-white hover:bg-white/10 disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-white';

export function FileViewer({ files, start, cache, pcName, onClose, onShare }: FileViewerProps) {
  const [at, setAt] = useState(start);
  const file = files[Math.min(at, files.length - 1)]!;
  const [opened, setOpened] = useState<OpenedFile | null>(null);
  const [wait, setWait] = useState<FileWait>({ phase: 'asking' });
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  /** Going back from the first page of a file lands on the last page of the one before. */
  const lastPageNext = useRef(false);
  const [view, setView] = useState<View>(FIT);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const stage = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { open } = cache;
  const fileId = file.id;
  const fileRef = useRef(file);
  fileRef.current = file;

  useEffect(() => {
    const ctl = new AbortController();
    setOpened(null);
    setDoc(null);
    setProblem(null);
    setPage(1);
    setView(FIT);
    setWait({ phase: 'asking' });
    let loaded: PDFDocumentProxy | null = null;
    void (async () => {
      try {
        const got = await open(fileRef.current, ctl.signal, (w) => !ctl.signal.aborted && setWait(w));
        if (ctl.signal.aborted) return;
        if (got.type === 'pdf') {
          loaded = await loadPdf(got.bytes);
          if (ctl.signal.aborted) return void loaded.loadingTask.destroy();
          if (lastPageNext.current) setPage(loaded.numPages);
          setDoc(loaded);
        }
        lastPageNext.current = false;
        setOpened(got);
      } catch (e) {
        if (!ctl.signal.aborted) setProblem(e instanceof Error && e.name !== 'InvalidPDFException' ? e.message : 'This file could not be opened.');
      }
    })();
    return () => {
      ctl.abort();
      void loaded?.loadingTask.destroy();
    };
  }, [fileId, attempt, open]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, []);

  const pages = doc?.numPages ?? 1;
  // Asked only once the bytes are here: a browser that cannot share this file gets no Share button.
  const shareable = !!opened && (!!onShare || canShareFile(file.name, opened));
  const canPrev = page > 1 || at > 0;
  const canNext = page < pages || at < files.length - 1;

  const prev = useCallback(() => {
    setView(FIT);
    if (page > 1) setPage(page - 1);
    else if (at > 0) {
      lastPageNext.current = true;
      setAt(at - 1);
    }
  }, [page, at]);
  const next = useCallback(() => {
    setView(FIT);
    if (page < pages) setPage(page + 1);
    else if (at < files.length - 1) setAt(at + 1);
  }, [page, pages, at, files.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'ArrowRight') next();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, prev, next]);

  // Gestures. The stage takes over touch entirely, so the page behind never scrolls or zooms.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ from: View; x: number; y: number; dist: number; pinched: boolean } | null>(null);
  const lastTap = useRef(0);

  const clamp = (v: View): View => {
    const scale = Math.min(MAX_ZOOM, Math.max(1, v.scale));
    const mx = ((scale - 1) * box.w) / 2;
    const my = ((scale - 1) * box.h) / 2;
    return { scale, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) };
  };
  const middle = () => {
    const p = [...pointers.current.values()];
    const x = p.reduce((s, q) => s + q.x, 0) / p.length;
    const y = p.reduce((s, q) => s + q.y, 0) / p.length;
    return { x, y, dist: p.length > 1 ? Math.hypot(p[0]!.x - p[1]!.x, p[0]!.y - p[1]!.y) : 0 };
  };
  const begin = (pinched: boolean) => {
    gesture.current = { from: view, ...middle(), pinched };
  };
  const onDown = (e: ReactPointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    begin(pointers.current.size > 1 || (gesture.current?.pinched ?? false));
  };
  const onMove = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (!g || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const m = middle();
    const scale = g.dist && m.dist ? g.from.scale * (m.dist / g.dist) : g.from.scale;
    if (scale === 1 && pointers.current.size === 1) return; // unzoomed, one finger: a swipe, judged on release
    setView(clamp({ scale, x: g.from.x + m.x - g.x, y: g.from.y + m.y - g.y }));
  };
  const onUp = (e: ReactPointerEvent) => {
    const g = gesture.current;
    const start = pointers.current.get(e.pointerId);
    if (!g || !start) return;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size) return begin(true);
    gesture.current = null;
    if (g.pinched) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (g.from.scale === 1 && Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx < 0) next();
      else prev();
      return;
    }
    if (Math.hypot(dx, dy) > 10) return;
    if (e.timeStamp - lastTap.current < 300) {
      lastTap.current = 0;
      setView(view.scale > 1 ? FIT : { scale: 2.5, x: 0, y: 0 });
    } else lastTap.current = e.timeStamp;
  };
  const onCancel = (e: ReactPointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (!pointers.current.size) gesture.current = null;
  };

  let waiting: string | null = null;
  if (!opened && !problem) {
    if (wait.phase === 'unreachable') waiting = unreachableText(pcName);
    else if (wait.phase === 'receiving') waiting = wait.parts > 1 ? `Receiving from ${pcName}: part ${wait.have} of ${wait.parts}.` : `Receiving from ${pcName}…`;
    else waiting = `Asking ${pcName} for the file…`;
  }

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={file.name} data-file-viewer className="fixed inset-0 z-[100] flex h-dvh flex-col bg-black text-white">
      <div className="flex items-center gap-2 px-2 pt-[env(safe-area-inset-top)]">
        <button ref={closeRef} type="button" className={barButton} onClick={onClose}>
          <Icon name="x" size={20} className="mr-1.5" />
          Close
        </button>
        <p className="min-w-0 flex-1 truncate text-sm">{file.name}</p>
        {files.length > 1 ? <p className="shrink-0 pr-2 text-xs text-white/70">{`File ${at + 1} of ${files.length}`}</p> : null}
        {shareable ? (
          <button type="button" data-share className={barButton} onClick={() => (onShare ? onShare(file) : void shareFile(file.name, opened!))}>
            <Icon name="share" size={20} className="sm:mr-1.5" />
            <span className="max-sm:sr-only">Share</span>
          </button>
        ) : null}
        {opened ? (
          <a className={barButton} href={opened.url} download={file.name} data-download>
            <Icon name="download" size={20} className="sm:mr-1.5" />
            <span className="max-sm:sr-only">Download</span>
          </a>
        ) : null}
      </div>
      <div
        ref={stage}
        className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden select-none"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
      >
        {waiting !== null ? (
          <div role="status" className="flex max-w-sm flex-col items-center gap-3 px-6 text-center text-sm">
            {wait.phase === 'unreachable' ? <Icon name="alert" size={24} /> : <Spinner size={24} />}
            <p>{waiting}</p>
          </div>
        ) : null}
        {problem ? (
          <div role="alert" className="flex max-w-sm flex-col items-center gap-3 px-6 text-center text-sm">
            <p>{problem}</p>
            <button type="button" className={`${barButton} border border-white/40`} onPointerDown={(e) => e.stopPropagation()} onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        ) : null}
        {opened ? (
          <div
            data-zoom={view.scale.toFixed(2)}
            className="flex h-full w-full items-center justify-center"
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          >
            {opened.type === 'pdf' ? (
              doc ? (
                <PdfPage doc={doc} page={Math.min(page, pages)} width={box.w} height={box.h} label={`${file.name}, page ${page} of ${pages}`} />
              ) : null
            ) : (
              // A picture from this device's memory; next/image has nothing to add to it.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={opened.url} alt={file.name} draggable={false} className="max-h-full max-w-full object-contain" />
            )}
          </div>
        ) : null}
      </div>
      {pages > 1 || files.length > 1 ? (
        <div className="flex items-center justify-center gap-3 pb-[env(safe-area-inset-bottom)]">
          <button type="button" className={barButton} onClick={prev} disabled={!canPrev}>
            Previous
          </button>
          <p className="min-w-24 text-center text-sm" aria-live="polite">
            {pages > 1 ? `Page ${Math.min(page, pages)} of ${pages}` : `${at + 1} of ${files.length}`}
          </p>
          <button type="button" className={barButton} onClick={next} disabled={!canNext}>
            Next
          </button>
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
