import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';

/** The mark: a desk screen with the amber "needs you" light. Same drawing as the app icons. */
export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className={cn('shrink-0', className)}>
      <rect width="32" height="32" rx="9" className="fill-accent" />
      <rect x="7.5" y="9.5" width="15" height="10.5" rx="2.2" fill="none" className="stroke-accent-ink" strokeWidth="2" />
      <path d="M12 24h6.5M15.25 20v4" className="stroke-accent-ink" strokeWidth="2" strokeLinecap="round" />
      <circle cx="22.5" cy="9.5" r="4.6" className="fill-amber stroke-accent" strokeWidth="2.2" />
    </svg>
  );
}

export function Logo({ className, size = 28 }: { className?: string; size?: number }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5 font-semibold tracking-tight text-ink', className)}>
      <LogoMark size={size} />
      <span className="text-[1.0625rem]">{BRAND.name}</span>
    </span>
  );
}
