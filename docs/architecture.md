# TS Coverage Improver architecture

[System overview](#system-overview) · [Layers](#layers) · [Job lifecycle](#job-lifecycle) · [Import and scan](#import-and-scan) · [Improve and open a PR](#improve-and-open-a-pr) · [Merge and reconcile](#merge-and-reconcile) · [Resolve an open PR](#resolve-an-open-pr) · [Failure handling](#failure-handling) · [Decisions](#decisions)

## System overview

`make start` launches the supervisor for the API and one worker. The same supervisor runs in the foreground with `npm start`. The API queues commands and serves reads. SQLite is the durable handoff between the processes. The worker has a configurable pool with two job lanes by default and a separate reconciliation loop. Lanes reserve a repository while they use it. A due reconciliation has priority over the next job for that repository. SQLite also enforces one running job per repository and one active improvement or resolution per file.

```mermaid
flowchart TB
  accTitle: TS Coverage Improver system overview
  accDescr: The React dashboard and worker share SQLite through the API. Independent job lanes use GitHub, the offline Jest runner, and the sandboxed AI CLI. A separate loop reconciles GitHub changes.

  UI["React dashboard"]
  EVENTS["GitHub webhooks"]
  subgraph LOCAL["Local service"]
    RELAY["Per-repository webhook forwarder"]
    API["NestJS / Fastify API and signed webhook receiver"]
    DB[("SQLite<br/>repositories, jobs, scans, PRs, test guidance")]
    W["Worker pool<br/>one active job per repository"]
    SYNC["Reconciliation loop"]
    CACHE[("Integrity-keyed npm tarball cache")]
  end
  GH["GitHub API"]
  JEST["Offline Jest container"]
  AI["OS-sandboxed<br/>Codex or Claude Code"]

  UI -->|"REST commands and reads"| API
  API -->|"Server-sent change notifications"| UI
  EVENTS -->|"Signed deliveries"| RELAY
  RELAY -->|"Forward signed payloads"| API
  API <-->|"Enqueue and read"| DB
  DB <-->|"Claim work and persist results"| W
  DB <-->|"Track revisions and wake scans"| SYNC
  SYNC -->|"Read current heads and PRs"| GH
  W <-->|"Revisions and PRs"| GH
  W <-->|"Verify and stage read-only tarballs"| CACHE
  W --> JEST
  W --> AI
```

Both processes handle signals explicitly so they can stop accepting work, abort measurements, requeue claims, and preserve publication checkpoints before closing. The supervisor allows up to 20 seconds for cooperative shutdown.

Jest executes repository code in an offline container without GitHub or model credentials. The sandbox protects the host. Repository code and the generated test still share the Jest execution environment, so the measurement assumes an honest harness. Review the actual assertions and coverage evidence before merging. AI CLIs receive selected source text and run in a sandbox that blocks the host dashboard and Docker socket.

The dashboard is a single-user loopback service. Origin checks limit cross-site browser requests. Local processes with access to loopback can still call the API. The AI sandbox specifically denies that access. [Execution boundaries](operations.md#execution-boundaries)

## Layers

Dependencies point inward. Lint rules reject imports that cross a layer in the wrong direction.

| Layer | Holds | Depends on |
| --- | --- | --- |
| [Domain](../backend/src/domain) | Job transitions, eligibility, verified gain, pull and sync rules | Shared kernel only |
| [Application](../backend/src/application) | Worker use cases, request service, reconciliation, ports | Domain |
| [Infrastructure](../backend/src/infrastructure) | SQLite, GitHub, Docker runner, AI CLIs, sandbox, worker runtime | Application ports |
| [Presentation](../backend/src/presentation) | Nest controllers, validation pipes, HTTP error mapping, webhook receiver | Application |
| [Shared kernel](../packages/contract/src) | Serializable stages, coverage counts, pull and sync vocabulary | Nothing |

**Domain aggregates.** [Job](../backend/src/domain/job.ts) owns job transitions and publication checkpoints. [CoverageRepository](../backend/src/domain/repository.ts) guards repository removal and preview approval. [CoveragePull](../backend/src/domain/pull-lifecycle.ts) and [RepositorySync](../backend/src/domain/repository-sync.ts) decide how pull revisions, webhooks and scans affect verified coverage.

**Value objects.** [CoverageCounts](../backend/src/domain/coverage.ts) validates numerator and denominator, compares the exact ratio to a target, and measures gain over a previous count. Repository IDs, commit SHAs, file paths, and percentage targets are validated primitives that stay simple to serialize. [Repository ID](../backend/src/domain/repository-id.ts) · [Commit SHA](../backend/src/domain/commit-sha.ts) · [File path](../backend/src/domain/paths.ts)

**Use cases.** [ScanRepository](../backend/src/application/scan-repository.ts), [ImproveFile](../backend/src/application/improve-file.ts), [ResolvePull](../backend/src/application/resolve-pull.ts), [VerifyProposal](../backend/src/application/verify-proposal.ts) and [PublishProposal](../backend/src/application/publish-proposal.ts) run inside the [Worker](../backend/src/application/worker.ts), which claims a job, watches for cancellation and records the outcome.

**Ports.** Use cases see the outside world only through [ports](../backend/src/application/ports/index.ts).

| Port group | Interfaces | Adapter |
| --- | --- | --- |
| [Source](../backend/src/application/ports/source.ts) | `SourceHost`, `Tree`, `Checkout` | GitHub API and shallow Git |
| [Execution](../backend/src/application/ports/execution.ts) | `Runner`, `Generator` | Docker Jest runner, Codex or Claude Code |
| [Publication](../backend/src/application/ports/publication.ts) | `Publisher`, `ResolutionPublisher`, `PullInspector` | GitHub API |
| [Storage](../backend/src/application/ports/storage.ts) | `JobQueue`, `PullRegistry`, `SnapshotStore`, `SyncStore`, `RepositoryCatalog`, `WebhookInbox`, `CoverageReadModel`, `GuidanceStore`, `WorkScheduler` | One SQLite adapter per port on a shared connection |

Nest controllers validate requests with injectable pipes and call the current repository directory through a provider. The directory is rebuilt on database reconnect and constructs a request-specific coverage service for the selected repository. The worker runs in its own Nest application context.

## Job lifecycle

A job is a scan, an improvement or a resolution. The [Job](../backend/src/domain/job.ts) aggregate rejects any transition outside this diagram. Any active stage can also move to `failed`.

```mermaid
stateDiagram-v2
  accTitle: Job stages
  accDescr: A queued job is claimed, measured, and for test jobs generated, verified and published. Retries return to queued. Cancellation is allowed until a verified test is saved.

  state "preview ready" as preview
  state "PR opened / PR updated" as published
  state "PR already open" as existing

  [*] --> queued
  queued --> preparing: claim, attempt + 1
  preparing --> measuring
  preparing --> existing: open PR found for the file
  preparing --> publishing: resume from saved test
  measuring --> scanned: scan
  measuring --> generating: improvement or resolution
  generating --> verifying
  verifying --> generating: repair round
  verifying --> publishing: verified test saved
  verifying --> preview: dry run
  preview --> queued: approved in dashboard
  publishing --> published
  publishing --> existing
  preparing --> queued: transient failure, sign-in, shutdown
  queued --> cancelled
  measuring --> cancelled: on request
  scanned --> [*]
  published --> [*]
  existing --> [*]
  cancelled --> [*]
```

- **Attempts.** A claim counts as an attempt and a job has three. A transient failure requeues it with a delay of one second doubled per attempt, or GitHub's stated retry time if later. The third transient failure is final.
- **Checkpoint.** Entering `publishing` saves the exact verified test bytes and measurements. From then on the job cannot be cancelled, and every retry republishes the same bytes.
- **Cancellation.** A queued job cancels immediately. A running job is checked every 300 ms and stops at the next safe point, up to the checkpoint.
- **Repair rounds.** Only a rejected candidate returns `verifying` to `generating`, up to `AI_REPAIR_ROUNDS` (default 2).

## Import and scan

Adding a new repository saves it and queues the first scan in the same transaction. GitHub provides the default branch and commit. The worker measures that pinned revision, and each open dashboard reads the persisted result.

```mermaid
sequenceDiagram
  accTitle: First coverage scan after repository import
  accDescr: Adding a repository commits a queued scan. The worker fetches a pinned GitHub revision with shallow Git, runs Jest offline, and saves line and branch counts. The dashboard fetches the committed result after a change notification.
  participant UI as Dashboard
  participant API as NestJS API
  participant DB as SQLite
  participant W as Worker
  participant GH as GitHub
  participant J as Offline Jest

  UI->>API: Add repository with GitHub URL
  API->>DB: Save repository and queue initial scan
  API-->>UI: Return saved repository
  W->>DB: Claim scan and persist stages
  W->>GH: Resolve default branch and fetch pinned commit
  W->>DB: Record checked revision and refresh changed test guidance
  W->>J: Mount cached tarballs and run offline install and suite
  alt Measurement succeeds
    J-->>W: Line and branch counts with exclusions
    W->>DB: Commit snapshot and mark scan complete
  else Measurement fails
    J-->>W: Report execution or measurement failure
    W->>DB: Record failure and preserve any prior snapshot
  end
  API-->>UI: Notify connected dashboards of committed changes
  UI->>API: Read coverage and activity
  API->>DB: Read snapshot, sync status and job pages
  API-->>UI: Show measured coverage or failure details
```

The dashboard measures file eligibility against the configured line target. Branch coverage is recorded and displayed alongside line coverage. A refresh at the same commit can reuse the snapshot when branch data is already available. A forced scan measures it again. If a normal scan is in progress, a forced request queues one follow-up scan. [Repository registration](../backend/src/infrastructure/sqlite-repositories.ts) · [Scan orchestration](../backend/src/application/scan-repository.ts) · [Jest runner adapter](../backend/src/infrastructure/docker.ts)

## Improve and open a PR

The worker verifies one new test against the measured commit. Static checks require the candidate to exercise the target and reject coverage bypasses. Jest must pass the full suite and a passing assertion in the new file. The target must gain a covered executable line. An uncovered function or class initializer takes priority when one is available. A matching scan can supply the baseline. A discovery-only run still asks Jest where it will pick up the candidate.

```mermaid
sequenceDiagram
  accTitle: Verified improvement and GitHub pull request
  accDescr: A durable job pins the measured revision, uses the selected AI CLI to produce one test, and proves its line-coverage gain with Jest. The worker checkpoints that test before publishing on GitHub.
  participant UI as Dashboard
  participant API as NestJS API
  participant DB as SQLite
  participant W as Worker
  participant GH as GitHub
  participant J as Offline Jest
  participant AI as AI CLI

  UI->>API: Improve or preview with scan ID and file path
  API->>DB: Check snapshot, eligibility, PR and active job
  alt Command rejected
    API-->>UI: Explain rejection or return active job ID on collision
  else Job accepted
    API-->>UI: HTTP 202 and job ID after enqueue
    W->>DB: Claim job
    W->>GH: Check open PRs, push permission and base
    W->>GH: Fetch pinned commit
    W->>DB: Reuse baseline for exact commit and runner when available
    W->>J: Discover test path and measure baseline on cache miss
    W->>AI: Request one test with scoped guidance and passing examples
    AI-->>W: Return proposed test contents
    W->>J: Rerun full suite with the added test
    loop Bounded repair for candidate failures
      J-->>W: Bounded failure output
      W->>AI: Request repair with the previous candidate and diagnostic
      AI-->>W: Return a revised candidate
      W->>J: Rerun full suite with the revised test
    end
    alt Suite passes and target gains covered lines
      W->>DB: Save verified test bytes and measurements
      opt Dry run requested
        W->>DB: Mark preview ready and release worker lane
        UI->>API: Approve verified preview
        API->>DB: Check current snapshot and queue publication
        W->>DB: Claim publication with the same artifact
      end
      W->>GH: Find existing PR or prepare the job branch
      W->>DB: Save verified PR head SHA
      W->>GH: Open PR if needed after checking the base
      GH-->>W: Return PR URL, head and target branch
      W->>DB: Check and record publication outcome
    else Verification rejects the candidate
      W->>DB: Record failure and reason
    end
  end
  API-->>UI: Notify connected dashboards of committed changes
  UI->>API: Read coverage and activity
  API-->>UI: Show job status, PR link and eligible pending gain
```

The saved test lets a retried job resume publication with the same bytes. The job branch identifies the PR if GitHub created it before the worker received the response. The dashboard credits pending line coverage only while the stored measurement and verified PR evidence match the current snapshot and observed PR head and base. [Verification](../backend/src/application/verify-proposal.ts) · [Checkpoint](../backend/src/application/publish-proposal.ts) · [GitHub publisher](../backend/src/infrastructure/github-publication.ts) · [Pending coverage rule](../backend/src/domain/coverage-projection.ts)

**A test is never published against a moved base.** The default branch is compared with the measured commit at four points, and each mismatch ends the job with a conflict instead of a PR.

| When | Check | Result on mismatch |
| --- | --- | --- |
| Request | The scan ID is the latest snapshot and the last GitHub check matches it | HTTP 409, nothing queued |
| Job start | GitHub's head equals the snapshot commit and branch | Job fails: stale base |
| Preview approval | Head still equals the commit the preview was verified on | Job fails: preview a new test |
| Publication | Head rechecked before creating the branch and again before opening the PR | Job fails, and the unreferenced job branch is removed |

## Merge and reconcile

A signed merge delivery can queue a scan immediately. Startup and periodic reconciliation also compare the saved snapshot and tracked PRs against GitHub, so missed deliveries can be recovered. The periodic check defaults to five minutes. It waits for an active job on the same repository while checks for other repositories continue.

```mermaid
sequenceDiagram
  accTitle: Sync coverage after a merge or missed webhook
  accDescr: Signed events schedule refreshes and startup or periodic checks recover missed changes. The worker scans the default branch again. Both dashboards refresh the saved coverage on a change notification or fallback poll.
  participant GH as GitHub
  participant Hook as Relay and receiver
  participant DB as SQLite
  participant W as Worker
  participant API as NestJS API
  participant UI as Open dashboards

  alt Signed delivery arrives
    GH->>Hook: Send default-branch push or PR event
    Hook->>DB: Record valid delivery and wake check or queue scan
    Note over Hook,DB: A tracked merge awaits a fresh scan
  else Startup or periodic check
    W->>DB: Pick a due repository that already has a snapshot
  end
  opt Reconciliation is due or requested
    W->>GH: Read current branch head and tracked PRs
    W->>DB: Reconcile PRs and queue a scan if the revision changed
  end
  opt A refresh is queued
    W->>DB: Claim refresh scan
    Note over GH,W: Measure the pinned default branch with offline Jest
    W->>DB: Save actual coverage and settle tracked merges on success
  end
  API-->>UI: Notify connected dashboards of committed changes
  UI->>API: Read coverage and activity
  API->>DB: Read current sync status and latest good snapshot
  API-->>UI: Show updated numbers or catch-up status
```

A PR head change or retarget invalidates the observation used by the pending bar. A successful merge scan takes its numbers from Jest on the default branch. [Webhook validation](../backend/src/presentation/webhook.ts) · [Periodic checks](../backend/src/application/reconciliation.ts) · [Scan completion](../backend/src/infrastructure/sqlite-snapshots.ts)

Each repository has one sync phase, decided by [RepositorySync](../backend/src/domain/repository-sync.ts). Improvements are accepted only in `current`, and in `checking` while the last observed head still matches the snapshot.

```mermaid
stateDiagram-v2
  accTitle: Repository sync phases
  accDescr: A check compares the GitHub head with the measured snapshot. A difference waits for a scan. A failed check backs off and a failed scan waits for a retry.

  state "scan-failed" as scanfailed
  [*] --> checking
  checking --> current: head equals snapshot
  checking --> pending: head differs, scan queued
  checking --> retrying: GitHub check failed
  retrying --> checking: after backoff
  pending --> current: scan measured that head
  pending --> scanfailed: scan failed or cancelled
  scanfailed --> current: retried scan succeeds
  current --> checking: interval, push or PR delivery
```

A pull moves `open` → `merging` → `merged` when it merges into the default branch and the following scan succeeds, or `open` → `closed` otherwise. `merging` keeps the file blocked until real coverage is measured.

## Resolve an open PR

An open PR can lose its pending gain when the default branch advances or the PR head changes. **Resolve** queues a job against the latest scan and reuses the same PR.

```mermaid
flowchart TD
  accTitle: Resolve a stale coverage pull request
  accDescr: Resolve fetches the open proposal and current base. The worker keeps an existing test that still proves a gain or adapts the original generated test. It persists the new evidence before updating the same PR.
  COMMAND["Claim Resolve job and check revisions"]
  VERIFY{"Can existing test<br/>still prove a gain?"}
  EDIT{"Test manually<br/>edited?"}
  GENERATE["Adapt test and rerun Jest"]
  GAIN{"Verified gain?"}
  SAVE["Save the verified proposal"]
  UPDATE["Fast-forward the same PR branch"]
  REVIEW["Request manual changes on GitHub"]
  FAIL["Record verification failure"]

  COMMAND --> VERIFY
  VERIFY -->|Yes| SAVE
  VERIFY -->|No| EDIT
  EDIT -->|Yes| REVIEW
  EDIT -->|No| GENERATE --> GAIN
  GAIN -->|Yes| SAVE
  GAIN -->|No| FAIL
  SAVE --> UPDATE
```

The worker saves the verified test, measurements and expected PR head before updating the branch. The GitHub adapter rejects PRs with unrelated changes and rechecks the base and PR head before updating. If the base now contains the old generated path, the worker can discover a different test destination. The dashboard records **PR updated** in activity and restores eligible pending gain. [Resolution orchestration](../backend/src/application/resolve-pull.ts) · [GitHub resolution checks](../backend/src/infrastructure/github-resolution.ts)

## Failure handling

Every expected failure is a [Problem](../backend/src/domain/errors.ts) with one of eight codes. The code alone decides the HTTP status for a request and the recovery for a job, so adapters classify and the worker never inspects messages.

| Code | Meaning | HTTP | In a job |
| --- | --- | --- | --- |
| `invalid` | Malformed or ineligible request | 400 | Not raised |
| `missing` | Unknown repository or job | 404 | Not raised |
| `conflict` | State moved: stale scan, open PR, active job, stale base, edited PR test | 409, with the active `jobId` on a collision | Fails, no retry |
| `candidate` | The generated test was rejected | 502 | Repair round, then fails |
| `execution` | The repository or runner cannot do this: unsupported project, failing baseline suite, no push access | 502 | Fails, no retry |
| `transient` | GitHub network, 5xx or rate limit, package download, Docker cleanup | 503 | Requeued with backoff, fails on the third attempt |
| `github-auth` | The `gh` credential was rejected | 401 | Requeued with the attempt refunded, all lanes pause |
| `unavailable` | A feature is not configured, such as sign-in | 503 | Not raised |

Anything that is not a `Problem` is logged as unexpected and fails the job with a generic reason. A temporary SQLite error is handled separately: the API answers 503 `storage_unavailable` with `Retry-After`, and the worker rethrows it instead of recording a failure.

**What rejects a candidate.** Each of these is a `candidate` problem, so each can trigger a repair round with the reason and a scrubbed tail of the Jest output.

- The file is not parseable TypeScript, or does not import the target at runtime.
- It uses a coverage bypass or contains no meaningful call into the target.
- The full suite fails with the new test added.
- The new file executes no passing assertion.
- The target gains no covered line, or misses every uncovered function when one exists.

A baseline suite that already fails before the new test is added is an `execution` problem and is not sent for repair.

**Recovery by situation.**

| Situation | What the system does | What the dashboard shows |
| --- | --- | --- |
| Scan fails | Keeps the previous snapshot. Sync phase becomes `scan-failed` and improvements are refused | Last good numbers and **Retry scan** |
| Verification fails after repair rounds | Job `failed` with reason and up to 8 KB of runner output. Nothing is published | Failure reason and **Show output** |
| GitHub check fails | Sync phase `retrying`. Backoff from 5 seconds doubling to 15 minutes, honouring GitHub's retry time | **GitHub check delayed** with the reason |
| GitHub sign-in expires | Jobs return to the queue. The worker polls for a new login every 5 seconds | **Reconnect GitHub**, snapshot stays visible |
| PR response lost during publication | Retry finds the PR by its job branch and records it | Job continues to **PR opened** |
| Published PR differs from the verified head or base | Job fails and no pending gain is credited | Failure reason on the job |
| Publication fails for good | Deletes the job branch only if it still points at the verified commit and has no PR | Failure reason on the job |
| PR closed during resolution, or its test was edited by hand | Job fails with a conflict. The PR is left untouched | Reason asking for a manual update |
| Webhook missed, late or duplicated | Deliveries are deduplicated by ID. The periodic check finds the same change | No visible difference |
| Bad webhook signature, malformed or compressed delivery | 403, 400 or 415. Nothing is recorded | Nothing |
| More than 1,000 open PRs in a repository | Keeps the previously tracked state and records a check error | **GitHub check delayed** |
| Worker stopped by `make stop` | Running jobs return to the queue with the attempt refunded. A checkpointed job resumes publication | Job shows queued, then continues |
| Worker crashes | On restart, running jobs return to the queue. A job on its third attempt without a checkpoint fails as interrupted | Job retried or failed |
| Database volume unavailable | API returns 503. The worker reopens with backoff from 0.5 to 10 seconds and verifies it is the same database file | Visible data stays, reads resume |
| Two dashboards improve the same file | A unique index admits one. The other gets 409 with the winning job ID | Both follow the same job |

## Decisions

| Decision | Reason | Cost accepted |
| --- | --- | --- |
| SQLite is the queue and the store | One file, no broker. A claim is a short transaction, so a crash cannot lose or duplicate a job | One writer at a time. A single worker process, enforced by an OS-backed lock |
| Separate API and worker processes | A request returns 202 after a durable enqueue. Long Jest and AI runs cannot block reads | A supervisor, and change detection by polling SQLite's data version |
| One running job per repository, several repositories in parallel | A job's measurements stay tied to one commit, and two jobs cannot race on PR state | Files in one repository queue behind each other |
| Save the verified test before touching GitHub | Publication can be retried or resumed after a crash with identical bytes | A checkpointed job cannot be cancelled |
| Deterministic job branch `coverage/job-<id>` | A lost response is recovered by looking up the branch, so a retry cannot open a second PR | Branch names expose job IDs |
| The timed GitHub check is the baseline and webhooks only bring it forward | Webhooks need a relay and a secret, can be missed, and say nothing about a PR closed without merging | A change can take up to the interval to appear without webhooks |
| Coverage comes from running Jest, never from a model or a PR description | The gain shown is a measurement on a pinned commit | Each improvement costs at least one full suite run |
| Compare integer line counts on the same executable lines | Rounding or a changed denominator cannot fake a gain | Tests that only cover new helper lines do not qualify |
| Pending gain shown only while PR head, base and snapshot all match the verified evidence | The dashboard never credits coverage that a later push may have removed | A moved base hides the gain until **Resolve** |
| Offline container for Jest, with integrity-checked public tarballs | Repository code runs without network, credentials or host access | Private registries, lifecycle scripts and workspaces are unsupported |
| OS sandbox and a dedicated profile for the AI CLI | The model sees selected text only and cannot reach the dashboard, Docker or the everyday profile | Per-platform sandbox setup on macOS and Linux |
| Only the GitHub adapter holds the GitHub credential | A compromised test or prompt cannot push | Publication must happen in the worker, outside both sandboxes |
| Static gate plus measured gain for candidates | Cheap checks reject bypasses before a suite run, and the measurement is the final word | Some unusual but valid test styles are rejected and repaired |
| Bounded repair, only for candidate failures | A second attempt with the diagnostic often succeeds. Environment failures would not improve | Up to `AI_REPAIR_ROUNDS` extra AI and Jest runs |
| One error type with a closed set of codes | Retry, HTTP status and repair behaviour follow from the code in one place | Adapters must classify every failure they raise |
| Loopback only, no user accounts | A single-operator local tool. Origin checks stop cross-site requests | Any local process can call the API |


