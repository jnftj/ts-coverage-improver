export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly jobId?: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function unavailable(error: unknown): error is HttpError {
  return (
    error instanceof HttpError &&
    (error.status === 0 || error.status === 408 || error.status >= 500)
  );
}

export async function request(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  method = body === undefined ? 'GET' : 'POST',
): Promise<unknown> {
  const timeout = AbortSignal.timeout(10000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch(path, {
      signal: requestSignal,
      method,
      ...(body === undefined
        ? { cache: 'no-store' }
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    });
    if (!response.ok) {
      // A gateway may return plain text or HTML while the API is down.
      const value: unknown = await response.json().catch(() => null);
      const { message, jobId, code } = isRecord(value) ? value : {};
      throw new HttpError(
        response.status,
        typeof message === 'string' && message ? message : 'Request failed',
        typeof jobId === 'string' ? jobId : undefined,
        typeof code === 'string' ? code : undefined,
      );
    }
    if (response.status === 204) return undefined;
    return await response.json();
  } catch (error) {
    if (signal?.aborted || error instanceof HttpError) throw error;
    throw new HttpError(0, 'The dashboard could not be reached.');
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function requestJson<T>(
  path: string,
  guard: (value: unknown) => value is T,
  ...options: [body?: unknown, signal?: AbortSignal, method?: string]
): Promise<T> {
  const value = await request(path, ...options);
  if (!guard(value)) throw new HttpError(502, 'The dashboard returned an unexpected response.');
  return value;
}
