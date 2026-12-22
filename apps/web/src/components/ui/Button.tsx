import Link from 'next/link';
import { forwardRef, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from './icons';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-soft' | 'amber';
export type ButtonSize = 'sm' | 'md' | 'lg';

const base =
  'inline-flex items-center justify-center gap-2 rounded-xl font-medium select-none whitespace-nowrap ' +
  'transition-[background-color,border-color,color,box-shadow] duration-150 ' +
  'disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-ink hover:bg-accent-hover active:bg-accent-hover shadow-card',
  secondary:
    'bg-surface text-ink border border-line-strong/60 hover:bg-surface-2 active:bg-surface-3 shadow-card',
  ghost: 'bg-transparent text-ink hover:bg-surface-2 active:bg-surface-3',
  danger: 'bg-red text-red-ink hover:bg-red-hover active:bg-red-hover shadow-card',
  'danger-soft': 'bg-surface text-red-strong border border-red/50 hover:bg-red-soft active:bg-red-soft',
  amber: 'bg-amber text-amber-ink hover:brightness-95 active:brightness-90 shadow-card',
};

// 44 px minimum on touch screens for every size; "sm" only gets smaller with a mouse.
const sizes: Record<ButtonSize, string> = {
  sm: 'h-11 pointer-fine:h-9 px-3 text-sm',
  md: 'h-11 px-4 text-[0.9375rem]',
  lg: 'h-13 px-5 text-base',
};

export function buttonClasses(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', fullWidth = false) {
  return cn(base, variants[variant], sizes[size], fullWidth && 'w-full');
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  iconRight?: IconName;
  loading?: boolean;
  /** Read by screen readers while loading, e.g. "Signing". */
  loadingLabel?: string;
  fullWidth?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, iconRight, loading, loadingLabel, fullWidth, className, children, disabled, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      className={cn(buttonClasses(variant, size, fullWidth), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner size={size === 'lg' ? 20 : 18} /> : icon ? <Icon name={icon} size={size === 'lg' ? 20 : 18} /> : null}
      <span className={cn(loading && loadingLabel ? 'sr-only' : undefined)}>{children}</span>
      {loading && loadingLabel ? <span>{loadingLabel}</span> : null}
      {iconRight && !loading ? <Icon name={iconRight} size={18} /> : null}
    </button>
  );
});

export interface ButtonLinkProps extends ComponentProps<typeof Link> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  iconRight?: IconName;
  fullWidth?: boolean;
  children: ReactNode;
}

export function ButtonLink({ variant = 'secondary', size = 'md', icon, iconRight, fullWidth, className, children, ...rest }: ButtonLinkProps) {
  return (
    <Link className={cn(buttonClasses(variant, size, fullWidth), className)} {...rest}>
      {icon ? <Icon name={icon} size={size === 'lg' ? 20 : 18} /> : null}
      <span>{children}</span>
      {iconRight ? <Icon name={iconRight} size={18} /> : null}
    </Link>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  /** Required: what the button does, read by screen readers and shown as a tooltip. */
  label: string;
  variant?: 'ghost' | 'secondary';
  size?: 'md' | 'sm';
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, variant = 'ghost', size = 'md', className, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-xl text-ink-2 transition-colors hover:text-ink',
        'disabled:cursor-not-allowed disabled:opacity-50',
        size === 'md' ? 'size-11' : 'size-11 pointer-fine:size-9',
        variant === 'ghost'
          ? 'hover:bg-surface-2 active:bg-surface-3'
          : 'border border-line-strong/60 bg-surface hover:bg-surface-2',
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={20} />
    </button>
  );
});
