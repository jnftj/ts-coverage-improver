import type { RepositoryDirectory } from '../application/repositories';

// Resolve on each request so a recovered database supplies the current directory.
export type DirectoryAccess = () => RepositoryDirectory;
export const DIRECTORY_ACCESS = Symbol('DirectoryAccess');
export const GITHUB_SIGN_IN = Symbol('GitHubSignIn');
