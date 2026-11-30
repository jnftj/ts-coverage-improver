import { DatabaseUnavailable } from '../application/storage-error';
export { DatabaseUnavailable } from '../application/storage-error';

/** SQLite extended result codes retain their primary result in the low byte. */
export function sqliteCode(error: unknown) {
  if (
    typeof error !== 'object' ||
    !error ||
    !('code' in error) ||
    error.code !== 'ERR_SQLITE_ERROR'
  )
    return;
  if ('errcode' in error && typeof error.errcode === 'number') return error.errcode;
}

export function temporaryDatabaseError(error: unknown): boolean {
  if (error instanceof DatabaseUnavailable) return true;
  const code = sqliteCode(error);
  // SQLITE_IOERR_DATA and SQLITE_IOERR_CORRUPTFS report corruption, not temporary I/O failures.
  if (code === undefined || code === 8202 || code === 8458) return false;
  // SQLITE_BUSY, LOCKED, READONLY, IOERR, FULL, CANTOPEN and PROTOCOL.
  return [5, 6, 8, 10, 13, 14, 15].includes(code & 255);
}

/** Only translate filesystem failures at the database path, never arbitrary application I/O. */
export function databaseFile<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      [
        'ENOENT',
        'ENOTDIR',
        'EACCES',
        'EPERM',
        'EBUSY',
        'EIO',
        'ESTALE',
        'ENOSPC',
        'EROFS',
        'ETIMEDOUT',
      ].includes(String(error.code))
    ) {
      throw new DatabaseUnavailable(error);
    }
    throw error;
  }
}
