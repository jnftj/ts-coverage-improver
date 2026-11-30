export class DatabaseUnavailable extends Error {
  constructor(cause?: unknown) {
    super('The database is temporarily unavailable.', { cause });
    this.name = 'DatabaseUnavailable';
  }
}

export interface StorageFailureHandling {
  isTemporary(error: unknown): boolean;
  unavailable(error: unknown): void;
}
