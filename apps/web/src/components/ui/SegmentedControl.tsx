'use client';

import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from './icons';

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: IconName;
  /** Extra words for screen readers, e.g. a count. */
  srLabel?: string;
}

export interface SegmentedControlProps<T extends string> {
  label: string;
  hideLabel?: boolean;
  options: Array<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  fullWidth?: boolean;
  size?: 'md' | 'sm';
}

/**
 * Built on native radio buttons, so arrow keys, Tab and screen readers behave as expected
 * without extra code.
 */
export function SegmentedControl<T extends string>({
  label,
  hideLabel = true,
  options,
  value,
  onChange,
  disabled,
  fullWidth,
  size = 'md',
}: SegmentedControlProps<T>) {
  const name = useId();
  return (
    <fieldset className={cn('min-w-0', fullWidth && 'w-full')} disabled={disabled}>
      <legend className={cn(hideLabel ? 'sr-only' : 'mb-1.5 text-sm font-medium text-ink')}>{label}</legend>
      <div
        className={cn(
          'flex gap-1 rounded-xl border border-line bg-surface-2 p-1',
          fullWidth ? 'w-full' : 'inline-flex',
          disabled && 'opacity-60',
        )}
      >
        {options.map((opt) => {
          const checked = opt.value === value;
          return (
            <label
              key={opt.value}
              className={cn(
                'relative flex items-center justify-center gap-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors',
                fullWidth ? 'min-w-0 flex-auto' : 'shrink-0',
                size === 'md' ? 'h-10 px-3' : 'h-9 px-2.5 pointer-coarse:h-10',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-accent',
                checked ? 'bg-surface text-ink shadow-raised' : 'text-ink-2 hover:text-ink',
                disabled ? 'cursor-not-allowed' : 'cursor-pointer',
              )}
            >
              <input
                type="radio"
                name={name}
                value={opt.value}
                checked={checked}
                onChange={() => onChange(opt.value)}
                className="sr-only"
              />
              {opt.icon ? <Icon name={opt.icon} size={16} /> : null}
              <span className="truncate">{opt.label}</span>
              {opt.srLabel ? <span className="sr-only">{opt.srLabel}</span> : null}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
