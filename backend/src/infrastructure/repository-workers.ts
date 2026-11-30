import type { SavedRepository } from '../application/repositories';

export class RepositoryWorkers {
  private readonly busy = new Set<string>();

  constructor(private readonly next: (busy: readonly string[]) => SavedRepository | undefined) {}

  async tick(
    run: (repository: SavedRepository) => Promise<void>,
    next = this.next,
  ): Promise<boolean> {
    const repository = next([...this.busy]);
    if (!repository) return false;
    this.busy.add(repository.id);
    try {
      await run(repository);
      return true;
    } finally {
      this.busy.delete(repository.id);
    }
  }
}
