import type { OperationalLogger } from '../application/operational-log';
import { diagnostic } from '../application/text';

export const operationalLog: OperationalLogger = {
  log(level, event, fields, error) {
    const record = {
      time: new Date().toISOString(),
      level,
      event,
      ...fields,
      ...(error instanceof Error && { error: diagnostic(error.stack ?? error.message) }),
    };
    console[level](JSON.stringify(record));
  },
};
