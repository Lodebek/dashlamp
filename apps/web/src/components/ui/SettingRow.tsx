'use client';

import { useId } from 'react';
import { cn } from '@/lib/cn';
import { Switch } from './Switch';

/** A label, one plain line of explanation, and an on/off switch. The switch is named by the label. */
export function SettingRow({
  label,
  hint,
  checked,
  onChange,
  divided,
  disabled,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  divided?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={cn('flex items-center justify-between gap-3 py-1', divided && 'border-t border-line')}>
      <div className="min-w-0">
        <p id={`${id}-l`} className="text-sm font-medium text-ink">
          {label}
        </p>
        <p id={`${id}-d`} className="text-xs text-ink-2">
          {hint}
        </p>
      </div>
      <Switch checked={checked} onChange={onChange} labelledBy={`${id}-l`} describedBy={`${id}-d`} disabled={disabled} />
    </div>
  );
}
