import { useId, type ComponentPropsWithRef } from 'react';

type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: 'primary' | 'secondary' | 'link';
  density?: 'default' | 'compact' | 'small';
  emphasis?: 'medium' | 'semibold';
  pausedReason?: string;
};
const buttonStyles = {
  primary: 'rounded-lg bg-brand text-white shadow-sm hover:bg-deep',
  secondary: 'rounded-lg border border-rule bg-white hover:border-brand hover:text-brand',
  link: 'text-brand underline decoration-brand/40 underline-offset-3 hover:decoration-brand',
};
const defaultSpacing = { primary: 'min-h-10 px-4', secondary: 'min-h-9 px-3', link: '' };
export function Button({
  variant = 'secondary',
  density = 'default',
  emphasis = 'semibold',
  className = '',
  pausedReason,
  ...props
}: ButtonProps) {
  const reasonId = useId();
  const appearance = pausedReason
    ? 'cursor-not-allowed rounded-lg border border-rule bg-rule/50 text-muted shadow-none'
    : 'cursor-pointer disabled:cursor-default disabled:opacity-65 aria-disabled:cursor-not-allowed aria-disabled:opacity-65 ' +
      buttonStyles[variant];
  const spacing =
    density === 'default'
      ? 'gap-2 text-sm ' +
        defaultSpacing[pausedReason && variant === 'link' ? 'secondary' : variant]
      : density === 'small'
        ? 'min-h-8 gap-1 px-1 text-xs'
        : 'min-h-6 gap-1 text-xs';
  const weight = emphasis === 'medium' ? 'font-medium' : 'font-semibold';
  const button = (
    <button
      {...props}
      aria-describedby={
        pausedReason
          ? [props['aria-describedby'], reasonId].filter(Boolean).join(' ')
          : props['aria-describedby']
      }
      className={`inline-flex items-center justify-center motion-safe:transition-colors [@media(pointer:coarse)]:min-h-8 ${weight} ${spacing} ${appearance} ${className}`}
    />
  );
  return (
    <>
      {button}
      {pausedReason && (
        <span id={reasonId} className="text-xs text-muted">
          {pausedReason}
        </span>
      )}
    </>
  );
}
