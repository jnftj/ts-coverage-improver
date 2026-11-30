import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import type { GitHubSignIn, GitHubSignInState } from '../application/github-sign-in';
import { Problem } from '../domain/errors';
import { DIRECTORY_ACCESS, type DirectoryAccess, GITHUB_SIGN_IN } from './tokens';

@Controller('api/github')
export class GithubController {
  constructor(
    @Inject(DIRECTORY_ACCESS) private readonly directory: DirectoryAccess,
    @Inject(GITHUB_SIGN_IN) private readonly signIn: GitHubSignIn | null,
  ) {}

  @Get('connection')
  connection() {
    return { state: this.directory().githubConnection() };
  }

  @Get('sign-in')
  signInStatus(): GitHubSignInState {
    return this.signIn?.status() ?? { state: 'idle' };
  }

  @Post('sign-in')
  @HttpCode(202)
  startSignIn(): GitHubSignInState {
    if (this.directory().githubConnection() !== 'sign-in-required') return { state: 'idle' };
    if (!this.signIn) throw new Problem('unavailable', 'GitHub sign-in is unavailable.');
    return this.signIn.start();
  }
}
