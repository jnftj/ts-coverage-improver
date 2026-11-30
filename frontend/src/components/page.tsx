import type { PropsWithChildren } from 'react';

export function Page({ children }: PropsWithChildren) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto max-w-7xl px-4 pt-4 pb-8 sm:px-8 lg:px-12"
    >
      {children}
    </main>
  );
}
