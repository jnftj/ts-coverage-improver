import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { Observable } from 'rxjs';

/** A dedicated read-only connection sees commits from both the API and the worker. */
export function dashboardChanges(directory: string): Observable<void> {
  const filename = join(directory, 'coverage.sqlite');
  return new Observable((subscriber) => {
    let connection: DatabaseSync | undefined;
    let statement: StatementSync | undefined;
    let identity: string | undefined;
    let lastVersion: number | undefined;
    let unavailable = false;
    let timer: NodeJS.Timeout;

    function close() {
      connection?.close();
      connection = undefined;
      statement = undefined;
      lastVersion = undefined;
    }

    function check() {
      try {
        // An open descriptor can survive a volume outage or file replacement.
        const file = statSync(filename, { bigint: true });
        const currentIdentity = file.dev + '/' + file.ino;
        if (!statement || identity !== currentIdentity) {
          close();
          connection = new DatabaseSync(filename, { readOnly: true });
          statement = connection.prepare('PRAGMA data_version');
          identity = currentIdentity;
        }
        const version = Number(statement.get()!.data_version);
        unavailable = false;
        if (version !== lastVersion) {
          lastVersion = version;
          subscriber.next();
        }
      } catch {
        close();
        if (!unavailable) subscriber.next();
        unavailable = true;
      }
      if (!subscriber.closed) timer = setTimeout(check, unavailable ? 2000 : 350);
    }

    check();
    return () => {
      clearTimeout(timer);
      close();
    };
  });
}
