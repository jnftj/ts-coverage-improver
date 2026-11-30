import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Observable } from 'rxjs';
import { dashboardChanges } from '../src/infrastructure/dashboard-changes';
import { DashboardEvents } from '../src/presentation/dashboard-events';

test('dashboard windows share one watcher and see committed updates from another process', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-dashboard-events-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = join(dir, 'coverage.sqlite');
  const database = new DatabaseSync(filename);
  t.after(() => database.close());
  database.exec('PRAGMA journal_mode=WAL; CREATE TABLE sample (value INTEGER)');
  let readers = 0;
  const events = new DashboardEvents(
    new Observable((subscriber) => {
      readers++;
      const watcher = dashboardChanges(dir).subscribe(subscriber);
      return () => {
        watcher.unsubscribe();
        readers--;
      };
    }),
  );
  t.after(() => events.onModuleDestroy());
  let a = 0;
  let b = 0;
  const first = events.messages.subscribe(() => a++);
  const second = events.messages.subscribe(() => b++);
  assert.deepEqual([readers, a, b], [1, 1, 1]);
  database.exec('BEGIN; INSERT INTO sample VALUES (1)');
  await delay(450);
  database.exec('ROLLBACK');
  await delay(450);
  assert.deepEqual([a, b], [1, 1]);
  execFileSync(process.execPath, [
    '-e',
    `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec('INSERT INTO sample VALUES (2)');
    db.close();
  `,
    filename,
  ]);
  const deadline = Date.now() + 3000;
  while (a === 1 && Date.now() < deadline) await delay(50);
  assert.deepEqual([a, b], [2, 2]);
  first.unsubscribe();
  assert.equal(readers, 1);
  second.unsubscribe();
  assert.equal(readers, 0);
  database.exec('INSERT INTO sample VALUES (3)');
  const reconnected = events.messages.subscribe(() => a++);
  assert.equal(a, 3);
  events.onModuleDestroy();
  assert.equal(reconnected.closed, true);
  assert.equal(readers, 0);
});
