import { Artifact } from '../../domain/coverage';
import { JobRecord as Job } from '../../domain/job';
import { PullRevision } from '@tscoverage/contract';

export interface PullObservation extends PullRevision {
  state: 'open' | 'closed' | 'merged';
}
export interface PublishedPull extends PullObservation {
  url: string;
}
export interface OpenCoveragePull extends PullRevision {
  jobId?: string;
  target: string;
  url: string;
}
export interface RemoteCoveragePull extends PullRevision {
  jobId: string;
  url: string;
  target?: string;
}
export interface Publisher {
  publish(
    job: Job,
    artifact: Artifact,
    saveVerifiedHead: (sha: string) => void,
  ): Promise<PublishedPull | null>;
}

export interface PullInspector {
  openPulls(): Promise<RemoteCoveragePull[]>;
  inspectPull(url: string): Promise<PullObservation | undefined>;
}

export interface ResolutionPublisher {
  resolutionSource(
    url: string,
    baseBranch: string,
    path: string,
  ): Promise<{
    headSha: string;
    content: Buffer;
  }>;
  publishResolution(
    job: Job,
    artifact: Artifact,
    saveVerifiedHead: (sha: string) => void,
  ): Promise<PublishedPull>;
}

export type PublicationAdapter = Publisher & Partial<PullInspector & ResolutionPublisher>;

export interface PullClosure {
  repository: string;
  delivery: string;
  number: number;
  mergedIntoDefault: boolean;
  sourceJob?: string;
  headSha?: string | null;
  baseBranch?: string | null;
}

export type GitHubLoginState =
  { state: 'connected'; token: string } | { state: 'sign-in-required' | 'checking' };

export interface GitHubCredentials {
  check(): Promise<GitHubLoginState>;
  reject(token?: string): void;
}
