import { join } from 'node:path';
import { DashboardEvents } from './presentation/dashboard-events';
import { dashboardChanges } from './infrastructure/dashboard-changes';
import { RepositoryDirectory } from './application/repositories';
import { DatabaseConnection } from './infrastructure/database-availability';
import { temporaryDatabaseError } from './infrastructure/sqlite-errors';
import { config } from './infrastructure/config';
import { createWebhookReceiver } from './presentation/webhook';
import { createApi } from './presentation/http';
import { GitHubBrowserSignIn } from './infrastructure/github-browser-sign-in';
import { operationalLog } from './infrastructure/operational-log';

async function main() {
  const c = config();
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  const storage = new DatabaseConnection(c.dir, c.requireExistingDatabase);
  let cached:
    { store: ReturnType<DatabaseConnection['open']>; directory: RepositoryDirectory } | undefined;
  const requestRelay = (repo: string) => {
    if (secret && process.connected) process.send?.({ type: 'github-repository', repo }, () => {});
  };
  const stopRelay = (repo: string) => {
    if (secret && process.connected)
      process.send?.({ type: 'github-repository-removed', repo }, () => {});
  };
  const directory = () => {
    const store = storage.open();
    if (cached?.store !== store) {
      const directory = new RepositoryDirectory(
        store,
        c.threshold,
        c.initial,
        requestRelay,
        stopRelay,
        { webhooksConfigured: Boolean(secret), checkIntervalSeconds: c.reconcileIntervalMs / 1000 },
      );
      if (secret && process.connected) {
        for (const repo of directory.list()) requestRelay(repo.id);
      }
      cached = { store, directory };
    }
    return cached.directory;
  };
  const unavailable = (error: unknown) => storage.unavailable(error);
  const storageFailures = { isTemporary: temporaryDatabaseError, unavailable };
  try {
    directory();
  } catch (error) {
    if (!temporaryDatabaseError(error)) throw error;
    unavailable(error);
    operationalLog.log('warn', 'dashboard.database_unavailable');
  }
  const githubSignIn = new GitHubBrowserSignIn();
  const events = new DashboardEvents(dashboardChanges(c.dir));
  const app = await createApi(
    directory,
    join(c.root, 'frontend/dist'),
    storageFailures,
    githubSignIn,
    events,
    operationalLog,
    true,
  );
  const receiver = secret
    ? await createWebhookReceiver(directory, secret, storageFailures, operationalLog)
    : undefined;
  try {
    await app.listen(c.port, '127.0.0.1');
    if (receiver) await receiver.listen(c.webhookPort, '127.0.0.1');
  } catch (error) {
    await app.close();
    await receiver?.close();
    storage.close();
    throw error;
  }
  const url = 'http://127.0.0.1:' + c.port;
  console.log('Dashboard at ' + url);
  if (process.connected) process.send?.({ type: 'dashboard-ready', url }, () => {});
  async function stop() {
    githubSignIn.close();
    await receiver?.close();
    await app.close();
    storage.close();
  }
  function shutdown() {
    void stop().catch((error: unknown) => {
      operationalLog.log('error', 'dashboard.shutdown_failed', undefined, error);
      process.exitCode = 1;
    });
  }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
main().catch((error) => {
  operationalLog.log('error', 'dashboard.startup_failed', undefined, error);
  process.exitCode = 78;
});
