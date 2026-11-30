import type { PropsWithChildren } from 'react';

export function Empty({ children }: PropsWithChildren) {
  return (
    <p className="panel grid min-h-16 content-center px-5 py-4 text-sm text-muted">{children}</p>
  );
}
export function Alert({ children }: PropsWithChildren) {
  return (
    <p
      role="alert"
      className="my-3 rounded-lg border border-danger/20 bg-danger/5 px-3 py-2 text-sm text-danger"
    >
      {children}
    </p>
  );
}
