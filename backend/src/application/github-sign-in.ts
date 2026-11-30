import type { GitHubSignInState } from '@tscoverage/contract';
export type { GitHubSignInState } from '@tscoverage/contract';

export interface GitHubSignIn {
  status(): GitHubSignInState;
  start(): GitHubSignInState;
}
