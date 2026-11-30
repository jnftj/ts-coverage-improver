import type { ComponentPropsWithoutRef } from 'react';

const tones = {
  neutral: 'bg-paper text-muted',
  brand: 'bg-tint text-brand',
  success: 'bg-verified-tint text-verified',
  merged: 'bg-merged-tint text-merged',
  danger: 'bg-red-100 text-danger',
};

export function Badge({
  tone = 'neutral',
  className = '',
  children,
  ...props
}: ComponentPropsWithoutRef<'span'> & {
  tone?: keyof typeof tones;
}) {
  return (
    <span
      {...props}
      className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-xs font-medium ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
