import { Module, type DynamicModule } from '@nestjs/common';
import type { GitHubSignIn } from '../application/github-sign-in';
import { type DirectorySource, directoryProvider } from './availability';
import { GithubController } from './github.controller';
import { HealthController } from './health.controller';
import { DashboardEvents, DashboardEventsController } from './dashboard-events';
import { JobsController } from './jobs.controller';
import { RepositoriesController } from './repositories.controller';
import { DIRECTORY_ACCESS, GITHUB_SIGN_IN } from './tokens';

@Module({
  controllers: [RepositoriesController, JobsController, GithubController, HealthController],
})
export class DashboardModule {
  static register(
    directory: DirectorySource,
    githubSignIn?: GitHubSignIn,
    events?: DashboardEvents,
  ): DynamicModule {
    return {
      module: DashboardModule,
      controllers: events ? [DashboardEventsController] : [],
      providers: [
        { provide: DIRECTORY_ACCESS, useValue: directoryProvider(directory) },
        { provide: GITHUB_SIGN_IN, useValue: githubSignIn ?? null },
        ...(events ? [{ provide: DashboardEvents, useValue: events }] : []),
      ],
    };
  }
}
