'use client';

import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useRef,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '@/lib/cn';
import { formatCount } from '@/lib/time';
import { Icon } from './icons';

const control =
  'w-full rounded-xl border border-line-strong/70 bg-surface px-3.5 text-base text-ink placeholder:text-ink-3 ' +
  'transition-[border-color,box-shadow] duration-150 ' +
  'focus:border-accent focus:outline-none focus-visible:outline-none focus:ring-3 focus:ring-accent/25 ' +
  'disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-ink-2 ' +
  'aria-invalid:border-red aria-invalid:focus:ring-red/25';

interface FieldFrameProps {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** Visually hide the label (it is still read out). */
  hideLabel?: boolean;
  trailing?: ReactNode;
  children: ReactNode;
}

function FieldFrame({ id, label, hint, error, hideLabel, trailing, children }: FieldFrameProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className={cn('flex items-baseline justify-between gap-3', hideLabel && 'sr-only')}>
        <label htmlFor={id} className="text-sm font-medium text-ink">
          {label}
        </label>
        {trailing}
      </div>
      {children}
      {error ? (
        <p id={`${id}-error`} className="flex items-start gap-1.5 text-sm text-red-strong">
          <Icon name="alert" size={16} className="mt-0.5" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-sm text-ink-2">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  hideLabel?: boolean;
  id?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, hideLabel, id: idProp, className, ...rest },
  ref,
) {
  const auto = useId();
  const id = idProp ?? auto;
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error} hideLabel={hideLabel}>
      <input
        ref={ref}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={cn(control, 'h-12', className)}
        {...rest}
      />
    </FieldFrame>
  );
});

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id' | 'value' | 'onChange'> {
  label: ReactNode;
  value: string;
  onValueChange: (value: string) => void;
  maxChars?: number;
  hint?: ReactNode;
  error?: ReactNode;
  hideLabel?: boolean;
  id?: string;
  /** Grow with the text up to this many lines, then scroll. */
  maxRows?: number;
  mono?: boolean;
  /** Only show the character count once the text is at least this long. */
  countFrom?: number;
}

/** Text area with a live character count and auto-grow. The count turns amber near the limit. */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { label, value, onValueChange, maxChars, hint, error, hideLabel, id: idProp, maxRows = 8, rows = 3, mono, countFrom = 0, className, ...rest },
  forwardedRef,
) {
  const auto = useId();
  const id = idProp ?? auto;
  const inner = useRef<HTMLTextAreaElement | null>(null);

  const setRefs = useCallback(
    (el: HTMLTextAreaElement | null) => {
      inner.current = el;
      if (typeof forwardedRef === 'function') forwardedRef(el);
      else if (forwardedRef) forwardedRef.current = el;
    },
    [forwardedRef],
  );

  useEffect(() => {
    const el = inner.current;
    if (!el) return;
    // A box inside a closed or still-opening sheet has no size to measure: measuring it then left it
    // a sliver tall once the sheet opened. So an unsized box keeps its `rows`, and it is measured
    // again when it gets a width.
    const fit = (): void => {
      if (!el.clientWidth) {
        el.style.height = '';
        return;
      }
      el.style.height = 'auto';
      const line = parseFloat(getComputedStyle(el).lineHeight) || 24;
      const max = line * maxRows + 24;
      const min = line * Number(rows) + 24;
      el.style.height = `${Math.max(min, Math.min(el.scrollHeight + 2, max))}px`;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const seen = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [value, maxRows, rows]);

  const count = value.length;
  const near = maxChars ? count > maxChars * 0.9 : false;
  const over = maxChars ? count > maxChars : false;
  const countId = `${id}-count`;

  const counter = maxChars && count >= countFrom ? (
    <span
      id={countId}
      className={cn('tabular text-xs', over ? 'font-semibold text-red-strong' : near ? 'font-semibold text-amber-strong' : 'text-ink-2')}
      aria-live={near ? 'polite' : 'off'}
    >
      {formatCount(count)} / {formatCount(maxChars)}
      <span className="sr-only"> characters</span>
    </span>
  ) : null;

  const describedBy = [error ? `${id}-error` : hint ? `${id}-hint` : null, counter ? countId : null].filter(Boolean).join(' ');

  return (
    <FieldFrame id={id} label={label} hint={hint} error={error} hideLabel={hideLabel} trailing={hideLabel ? undefined : counter}>
      <textarea
        ref={setRefs}
        id={id}
        rows={rows}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        aria-invalid={error || over ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={cn(control, 'resize-none py-3 leading-6', mono && 'font-mono text-[0.9375rem]', className)}
        {...rest}
      />
      {hideLabel && counter ? <div className="flex justify-end">{counter}</div> : null}
    </FieldFrame>
  );
});
