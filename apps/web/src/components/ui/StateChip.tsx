import { cn } from '@/lib/cn';
import type { StateLabel, StateTone } from '@/lib/queue-groups';

const chip: Record<StateTone, string> = {
  amber: 'bg-amber-soft text-amber-strong ring-amber-line/40',
  red: 'bg-red-soft text-red-strong ring-red/30',
  blue: 'bg-blue-soft text-blue-strong ring-blue/30',
  green: 'bg-green-soft text-green-strong ring-green/25',
  neutral: 'bg-surface-2 text-ink-2 ring-line-strong/25',
};

/** The state in words (NEEDS YOU, FAILED, NEW, WORKING, READY, IDLE) so colour is never the only signal. */
export function StateChip({ label, tone, className }: { label: StateLabel; tone: StateTone; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[0.6875rem] leading-none font-bold tracking-wide whitespace-nowrap ring-1 ring-inset',
        chip[tone],
        className,
      )}
    >
      {label}
    </span>
  );
}

/** The left edge colour of a row, for the state it is in (the plain colour; the chip carries the words). */
export const stripeClass: Record<StateTone, string> = {
  amber: 'shadow-[inset_3px_0_0_var(--color-amber)]',
  red: 'shadow-[inset_3px_0_0_var(--color-red)]',
  blue: 'shadow-[inset_3px_0_0_var(--color-blue)]',
  green: 'shadow-[inset_3px_0_0_var(--color-green)]',
  neutral: 'shadow-[inset_3px_0_0_var(--color-line)]',
};

/** The small dot beside a list heading. Decorative: the heading's words say the same. */
export const dotClass: Record<StateTone, string> = {
  amber: 'bg-amber',
  red: 'bg-red',
  blue: 'bg-blue',
  green: 'bg-green',
  neutral: 'bg-line-strong',
};
