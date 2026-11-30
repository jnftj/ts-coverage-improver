import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { sqliteCode } from './sqlite-errors';

// All callers supply finite SQL shapes and bind user input separately.
const statementsByConnection = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

export function prepare(db: DatabaseSync, sql: string): StatementSync {
  let statements = statementsByConnection.get(db);
  if (!statements) {
    statements = new Map();
    statementsByConnection.set(db, statements);
  }
  const cached = statements.get(sql);
  if (cached) return cached;
  const compile = () => db.prepare(sql);
  const statement = retryingConnections.has(db) ? withBusyRetry(retryBusy(compile)) : compile();
  statements.set(sql, statement);
  return statement;
}

const retryingConnections = new WeakSet<DatabaseSync>();

export function retryBusyStatements(db: DatabaseSync) {
  retryingConnections.add(db);
}

export function retryBusy<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    // Retry only SQLITE_BUSY. Extended codes such as BUSY_SNAPSHOT need a new transaction.
    if (sqliteCode(error) !== 5) throw error;
    return operation();
  }
}

function withBusyRetry(statement: StatementSync): StatementSync {
  return new Proxy(statement, {
    get(target, property) {
      const method = Reflect.get(target, property, target);
      if (typeof method !== 'function') return method;
      const invoke = (...args: unknown[]) => Reflect.apply(method, target, args);
      if (property === 'run' || property === 'all' || property === 'get')
        return (...args: unknown[]) => retryBusy(() => invoke(...args));
      return invoke;
    },
  });
}
