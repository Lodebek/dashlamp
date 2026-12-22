'use client';

import { SESSION_MODES, type SessionMode } from '@/lib/notify-prefs';
import { cn } from '@/lib/cn';
import { SegmentedControl } from './SegmentedControl';

/**
 * How one session notifies this phone: Watch, Normal or Quiet, exactly one. The words under the
 * choice say what the selected one does. Used on the session page, in the Queue's row sheet and in
 * Settings, so the three places always read the same.
 */
export function SessionNotifyChoice({
  mode,
  onChange,
  label = 'Notifications',
  hideLabel = false,
  size = 'md',
  className,
}: {
  mode: SessionMode;
  onChange: (mode: SessionMode) => void;
  label?: string;
  hideLabel?: boolean;
  size?: 'md' | 'sm';
  className?: string;
}) {
  const current = SESSION_MODES.find((m) => m.value === mode) ?? SESSION_MODES[1]!;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <SegmentedControl<SessionMode>
        label={label}
        hideLabel={hideLabel}
        fullWidth
        size={size}
        value={mode}
        onChange={onChange}
        options={SESSION_MODES.map((m) => ({ value: m.value, label: m.label }))}
      />
      <p className="text-sm text-ink-2" aria-live="polite">
        {current.hint}
      </p>
    </div>
  );
}
