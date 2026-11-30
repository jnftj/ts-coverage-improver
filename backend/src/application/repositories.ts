import type { DashboardStatus, SavedRepository } from '@tscoverage/contract';
import { Problem } from '../domain/errors';
import { parseRepositoryId } from '../domain/repository-id';
export { parseRepositoryId as githubRepository } from '../domain/repository-id';
import type { PullClosure, RepositoryStore } from './ports';
import { CoverageService } from './service';

export type { GitHubConnection, ListedRepository, SavedRepository } from '@tscoverage/contract';
export type { RepositoryStore } from './ports';
export class RepositoryDirectory {
  constructor(
    private readonly store: RepositoryStore,
    readonly threshold: number,
    readonly initial?: SavedRepository,
    private readonly repositorySaved?: (id: string) => void,
    private readonly repositoryRemoved?: (id: string) => void,
    readonly syncSettings?: DashboardStatus['syncSettings'],
  ) {
    if (initial) store.seedRepository(initial);
  }
  list() {
    return this.store.repositories(this.threshold);
  }
  githubConnection() {
    return this.store.githubConnection();
  }
  add(input: unknown) {
    const repo = this.store.register({ id: parseRepositoryId(input), mode: 'github' }, true);
    this.repositorySaved?.(repo.id);
    return repo;
  }
  remove(id: string) {
    const repo = this.store.repository(id);
    if (!repo || !this.store.removeRepository(repo.id))
      throw new Problem('missing', 'Repository not found');
    this.repositoryRemoved?.(repo.id);
  }
  cancel(id: string) {
    this.job(id);
    if (!this.store.requestCancellation(id))
      throw new Problem(
        'conflict',
        'This job has finished or reached publication and cannot be cancelled.',
      );
  }
  publishPreview(id: string) {
    this.job(id);
    if (!this.store.publishPreview(id))
      throw new Problem('conflict', 'Only a current, verified GitHub preview can be published.');
    return { jobId: id };
  }
  branchPushed(id: string, delivery: string) {
    const repo = this.store.repository(id);
    return repo?.mode === 'github' && this.store.requestBranchCheck(repo.id, delivery);
  }
  pullRevisionChanged(id: string, delivery: string, number: number, sourceJob?: string) {
    const repo = this.store.repository(id);
    if (!repo || repo.mode !== 'github') return false;
    return this.store.invalidatePullRevision(
      repo.id,
      delivery,
      'https://github.com/' + repo.id + '/pull/' + number,
      sourceJob,
    );
  }
  pullClosed({ repository, number, ...closure }: PullClosure) {
    const repo = this.store.repository(repository);
    if (!repo || repo.mode !== 'github') return;
    const url = 'https://github.com/' + repo.id + '/pull/' + number;
    return this.store.receivePullClosure({ ...closure, repository: repo.id, url });
  }
  service(id: string) {
    const repo = this.store.repository(id);
    if (!repo) throw new Problem('missing', 'Repository not found');
    return new CoverageService(repo.id, this.threshold, repo.mode, this.store);
  }
  job(id: string) {
    const job = this.store.get(id);
    if (!job) throw new Problem('missing', 'Job not found');
    return job;
  }
}
