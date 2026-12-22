'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from './icons';

export type ToastTone = 'success' | 'info' | 'error';

export interface ToastInput {
  title: string;
  description?: string;
  tone?: ToastTone;
}

interface ToastItem extends Required<Pick<ToastInput, 'title' | 'tone'>> {
  id: number;
  description?: string;
}

const ToastContext = createContext<(t: ToastInput) => void>(() => {});

/** Show a short confirmation. Errors that need action belong in a Banner, not a toast. */
export const useToast = () => useContext(ToastContext);

const toneIcon: Record<ToastTone, { icon: IconName; color: string }> = {
  success: { icon: 'checkCircle', color: 'text-green-strong' },
  info: { icon: 'info', color: 'text-accent-strong' },
  error: { icon: 'xCircle', color: 'text-red-strong' },
};

let seq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setItems((s) => s.filter((t) => t.id !== id));
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
  }, []);

  const show = useCallback(
    (input: ToastInput) => {
      const id = ++seq;
      const item: ToastItem = { id, title: input.title, description: input.description, tone: input.tone ?? 'success' };
      setItems((s) => [...s.slice(-2), item]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), item.tone === 'error' ? 9000 : 5000),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((t) => clearTimeout(t));
  }, []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className={cn(
          'pointer-events-none fixed inset-x-0 z-50 flex flex-col items-center gap-2 px-3',
          'top-[calc(0.5rem+env(safe-area-inset-top))] md:top-auto md:right-6 md:bottom-6 md:left-auto md:items-end md:px-0',
        )}
      >
        {items.map((t) => {
          const ti = toneIcon[t.tone];
          return (
            <div
              key={t.id}
              className="pointer-events-auto flex w-full max-w-sm animate-toast-in items-start gap-3 rounded-2xl border border-line bg-surface p-3 pl-4 shadow-raised"
            >
              <Icon name={ti.icon} size={20} className={cn('mt-0.5 shrink-0', ti.color)} />
              <div className="min-w-0 flex-1 py-0.5">
                <p className="font-medium text-ink">{t.title}</p>
                {t.description ? <p className="mt-0.5 text-sm text-ink-2">{t.description}</p> : null}
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="-my-1 -mr-1 inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-surface-2 hover:text-ink"
                aria-label="Dismiss"
              >
                <Icon name="x" size={18} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
