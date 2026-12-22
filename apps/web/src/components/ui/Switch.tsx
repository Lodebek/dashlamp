'use client';

import { cn } from '@/lib/cn';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Accessible name. Use labelledBy instead when visible text already names it. */
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
  /** Show "On"/"Off" next to the switch, so state is not shown by colour or position alone. */
  showState?: boolean;
}

export function Switch({ checked, onChange, label, labelledBy, describedBy, disabled, showState = true }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group inline-flex h-11 shrink-0 items-center gap-2 rounded-xl px-1 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        className={cn(
          'relative inline-flex h-7 w-12 items-center rounded-full border transition-colors',
          checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface-2',
        )}
      >
        <span
          className={cn(
            'inline-block size-5 rounded-full shadow-raised transition-transform',
            checked ? 'translate-x-[1.4rem] bg-accent-ink' : 'translate-x-1 bg-ink-3',
          )}
        />
      </span>
      {showState ? (
        <span aria-hidden="true" className={cn('w-7 text-left text-sm font-medium', checked ? 'text-ink' : 'text-ink-2')}>
          {checked ? 'On' : 'Off'}
        </span>
      ) : null}
    </button>
  );
}
