'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { IconButton } from './Button';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** Actions. On phones they sit at the bottom, within thumb reach. */
  footer?: ReactNode;
  size?: 'md' | 'lg';
  /** False while something is in progress that should not be abandoned by a stray tap. */
  dismissible?: boolean;
}

/**
 * Bottom sheet on phones, centred dialog on wider screens. Built on the native <dialog>
 * element opened with showModal(): the rest of the page becomes inert (focus cannot leave),
 * Escape closes it, and focus returns to whatever opened it.
 */
export function Sheet({ open, onClose, title, description, children, footer, size = 'md', dismissible = true }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissible) onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      onClick={(e) => {
        // A click on the dialog element itself (not its content) is a click on the backdrop.
        if (e.target === ref.current && dismissible) onClose();
      }}
      className={cn(
        'fixed m-0 mt-auto max-h-[92dvh] w-full max-w-none overflow-hidden rounded-t-3xl border border-line bg-surface p-0 text-ink shadow-sheet',
        'sm:m-auto sm:max-h-[85dvh] sm:rounded-3xl',
        size === 'md' ? 'sm:max-w-lg' : 'sm:max-w-2xl',
        'open:flex open:flex-col open:animate-sheet-up',
      )}
    >
      <div className="flex items-start gap-3 border-b border-line px-5 pt-3 pb-3 sm:pt-5">
        <div className="min-w-0 flex-1 pt-2 sm:pt-0">
          <div aria-hidden="true" className="mx-auto -mt-1 mb-3 h-1.5 w-10 rounded-full bg-line sm:hidden" />
          <h2 id={titleId} className="text-lg font-semibold text-ink">
            {title}
          </h2>
          {description ? (
            <p id={descId} className="mt-1 text-sm text-ink-2">
              {description}
            </p>
          ) : null}
        </div>
        {dismissible ? <IconButton icon="x" label="Close" onClick={onClose} className="-mr-2 mt-1 sm:mt-0" /> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
      {footer ? (
        <div className="flex flex-col-reverse gap-2 border-t border-line bg-surface px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:pb-4">
          {footer}
        </div>
      ) : null}
    </dialog>
  );
}
