import { cn } from '@/lib/cn';

export interface FingerprintProps {
  /** Five groups of four hex digits, e.g. "a1b2-c3d4-e5f6-0718-293a". */
  value: string;
  size?: 'sm' | 'md' | 'lg';
  /** Read before the digits, e.g. "This phone's fingerprint". */
  label?: string;
  className?: string;
}

/**
 * A key fingerprint laid out for comparing by eye with the same code on the PC. Screen readers
 * hear it one character at a time, group by group.
 */
export function Fingerprint({ value, size = 'md', label = 'Fingerprint', className }: FingerprintProps) {
  const groups = value.split('-');
  const spoken = groups.map((g) => g.split('').join(' ')).join(', ');
  return (
    <p className={cn('min-w-0', className)}>
      <span className="sr-only">
        {label}: {spoken}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'flex flex-wrap font-mono font-semibold tracking-[0.06em] text-ink',
          size === 'sm' && 'gap-1 text-[0.8125rem]',
          size === 'md' && 'gap-1.5 text-[0.9375rem]',
          size === 'lg' && 'gap-1.5 text-[clamp(0.9375rem,3.8vw,1.375rem)] sm:gap-2',
        )}
      >
        {groups.map((g, i) => (
          <span
            key={i}
            className={cn(
              'rounded-lg border border-line bg-surface-2',
              size === 'sm' ? 'px-1.5 py-0.5' : size === 'md' ? 'px-2 py-1' : 'px-1.5 py-1 sm:px-2.5 sm:py-1.5',
            )}
          >
            {g}
          </span>
        ))}
      </span>
    </p>
  );
}
