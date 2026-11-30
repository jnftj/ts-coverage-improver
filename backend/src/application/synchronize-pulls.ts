import type { OpenCoveragePull, PullInspector, PullSynchronizationStore } from './ports';

export type PullSynchronizer = (
  repo: string,
  store: PullSynchronizationStore,
  scanJob?: string,
) => Promise<OpenCoveragePull[]>;

export function pullSynchronizer(adapter: Partial<PullInspector>): PullSynchronizer {
  if (!adapter.openPulls) return async () => [];
  const inspector: PullInspector = {
    openPulls: adapter.openPulls.bind(adapter),
    inspectPull: adapter.inspectPull?.bind(adapter) ?? (async () => undefined),
  };
  return (repo, store, scanJob) => synchronizePulls(repo, store, inspector, scanJob);
}

async function synchronizePulls(
  repo: string,
  store: PullSynchronizationStore,
  inspector: PullInspector,
  scanJob?: string,
) {
  const revision = store.pullRevision(repo);
  const previouslyOpen = store.openPulls(repo);
  const remote = await inspector.openPulls();
  const pulls: OpenCoveragePull[] = remote.flatMap((pull) => {
    const original = store.get(pull.jobId);
    const target =
      original?.repo === repo && original.kind === 'improvement' ? original.target : pull.target;
    return target ? [{ ...pull, target }] : [];
  });
  const listed = new Set(pulls.map((p) => p.url.toLowerCase()));
  for (const pull of previouslyOpen) {
    if (listed.has(pull.url.toLowerCase())) continue;
    // GitHub's open list alone cannot distinguish a merge from a rejected PR.
    const observation = await inspector.inspectPull(pull.url);
    if (!observation) continue;
    if (observation.state === 'open') pulls.push({ ...pull, ...observation });
    else store.recordPullInspection(repo, pull.url, observation, revision, scanJob);
  }
  store.replaceOpenPulls(repo, pulls, revision);
  return store.openPulls(repo);
}
