'use client';

/**
 * One page of a PDF drawn onto a canvas with the bundled pdf.js. Only the drawing layer is used:
 * no links, no forms, and none of the PDF's own scripts (the part of pdf.js that runs them is never
 * loaded). Nothing is fetched from anywhere else.
 */
import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc ||= new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString();
  // A copy: pdf.js hands the buffer it is given to its worker.
  return pdfjs.getDocument({ data: bytes.slice(), enableXfa: false }).promise;
}

/** The longest side of the canvas: sharp when zoomed, without running a phone out of memory. */
const MAX_SIDE = 3000;

export function PdfPage({ doc, page, width, height, label, zoom = 2 }: { doc: PDFDocumentProxy; page: number; width: number; height: number; label: string; /** How far past the screen's own sharpness to draw, for zooming in. */ zoom?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    if (width <= 0 || height <= 0) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    setFailed(false);
    void (async () => {
      try {
        const p = await doc.getPage(page);
        const el = canvas.current;
        if (cancelled || !el) return;
        const natural = p.getViewport({ scale: 1 });
        const fit = Math.min(width / natural.width, height / natural.height);
        const sharp = Math.min(Math.min(window.devicePixelRatio || 1, 3) * zoom, MAX_SIDE / (Math.max(natural.width, natural.height) * fit));
        const viewport = p.getViewport({ scale: fit * sharp });
        // Drawn off screen first: one canvas cannot take two drawings at once.
        const buffer = document.createElement('canvas');
        buffer.width = Math.ceil(viewport.width);
        buffer.height = Math.ceil(viewport.height);
        task = p.render({ canvas: buffer, viewport });
        await task.promise;
        if (cancelled) return;
        el.width = buffer.width;
        el.height = buffer.height;
        el.getContext('2d')?.drawImage(buffer, 0, 0);
        el.dataset['drawn'] = String(page);
        setSize({ w: natural.width * fit, h: natural.height * fit });
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page, width, height, zoom]);

  if (failed) return <p className="px-6 text-center text-sm">This page could not be drawn.</p>;
  return (
    <canvas
      ref={canvas}
      role="img"
      aria-label={label}
      className="max-w-none bg-white"
      style={size ? { width: size.w, height: size.h } : { width: 0, height: 0 }}
    />
  );
}
