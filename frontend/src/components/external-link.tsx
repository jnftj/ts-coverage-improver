import type { ComponentPropsWithoutRef } from 'react';

type LinkProps = Omit<ComponentPropsWithoutRef<'a'>, 'target' | 'rel'> & { href: string };

export function ExternalLink({ children, ...props }: LinkProps) {
  return (
    <a {...props} target="_blank" rel="noreferrer">
      {children} <span aria-hidden="true">↗</span>
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function PullRequestLink(props: Omit<LinkProps, 'children'>) {
  const number = /\/pull\/(\d+)(?:[/?#]|$)/.exec(props.href)?.[1];
  return <ExternalLink {...props}>View pull request{number ? ' #' + number : ''}</ExternalLink>;
}
