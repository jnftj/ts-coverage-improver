import type { JobRecord as Job } from './job';

import type { SyncRecord } from '@tscoverage/contract';

export class RepositorySync {
  constructor(private readonly record: SyncRecord) {}

  requestedCheck(branchPushed = false): SyncRecord | undefined {
    if (this.record.phase === 'retrying') return;
    return {
      ...this.record,
      nextCheckAt: null,
      phase: branchPushed && this.record.phase === 'current' ? 'checking' : this.record.phase,
    };
  }

  observedHead(measured: { sha: string; branch: string }, tracked?: Job): SyncRecord {
    const { record } = this;
    if (this.matches(measured)) return { ...record, phase: 'current', reason: null, jobId: null };
    if (tracked?.stage === 'failed' || tracked?.stage === 'cancelled')
      return { ...record, phase: 'scan-failed', reason: tracked.reason, jobId: tracked.id };
    // Reuse a tracked scan. A different running scan may have captured an older head.
    return {
      ...record,
      phase: 'pending',
      reason: null,
      jobId: tracked && tracked.stage !== 'scanned' ? tracked.id : null,
    };
  }

  completedScan(job: Job, measured: { sha: string; branch: string }): SyncRecord | undefined {
    const { record } = this;
    if (this.matches(measured) && (record.phase === 'pending' || record.phase === 'scan-failed'))
      return { ...record, phase: 'current', reason: null, jobId: null };
    const observedDifferentHead =
      (record.headSha !== null && measured.sha !== record.headSha) ||
      (record.headBranch !== null && measured.branch !== record.headBranch);
    if (observedDifferentHead && (record.jobId === job.id || record.phase === 'current'))
      return { ...record, phase: 'checking', nextCheckAt: null, jobId: null, reason: null };
  }

  private matches(measured: { sha: string; branch: string }) {
    return measured.sha === this.record.headSha && measured.branch === this.record.headBranch;
  }
}
