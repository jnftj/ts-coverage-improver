export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;

export interface OperationalLogger {
  log(level: 'info' | 'warn' | 'error', event: string, fields?: LogFields, error?: unknown): void;
}
