# Operating TS Coverage Improver

## Setup and maintenance

With nvm, run `nvm install` once from the checkout. The Make commands use the installed repository pin. On macOS use Docker Desktop. On Linux use Docker Engine and install Bubblewrap, RootlessKit and slirp4netns on `PATH`. Enable unprivileged user namespaces and configure the subordinate user and group ID ranges required by RootlessKit. On WSL 2 use Docker integration and the same sandbox prerequisites. [RootlessKit installation](https://github.com/rootless-containers/rootlesskit#installation)

Run `make setup AI_PROVIDER=claude` or `make setup AI_PROVIDER=codex` to select a provider explicitly. Setup creates a dedicated AI profile and prompts for its login in a terminal. Noninteractive setup reuses a previously authenticated dedicated profile. Setup saves the provider and observed CLI version in `.env`. Rerun setup after upgrading the AI CLI. A version mismatch reports the expected and installed versions while scans remain available. GitHub authentication uses the saved `gh` login. The launcher ignores `GH_TOKEN` and `GITHUB_TOKEN` and strips AI provider keys.

Rebuild the app and runner image for a source upgrade.

```sh
npm ci
npm run build
npm run images:runner
```

The image uses a digest-pinned Node base and a local tag derived from `sandbox/` inputs. The build step compiles the tag resolver used by the image command.

`make logs` reads service output from `data/service.log`. Job activity includes **Show output** when a bounded diagnostic is available. `make stop` signals the API and worker to shut down. The worker asks in-flight jobs to stop and requeues interrupted work at a safe checkpoint without consuming an attempt. Publication can finish during the 20-second supervisor grace period. The supervisor then terminates services that remain active. At startup the worker recovers interrupted jobs and resumes publication from the saved test. `make status` reports whether it has exited. Run `npm start` for the foreground supervisor or `npm run api` and `npm run worker` to start the processes separately.

## Reconnect GitHub and follow background work

When GitHub sign-in expires, the dashboard keeps the latest snapshot visible. Select **Reconnect GitHub** and **Continue on GitHub**, then enter the one-time code. The worker detects the refreshed login and resumes queued jobs. A publication retry reuses its exact stored test and checks for an existing PR using the job branch. Before clearing an abandoned branch after a terminal failure, the worker checks that the ref still points at the verified test and that GitHub shows no pull request for it. GitHub's REST deletion is best effort because it does not support an atomic expected-SHA condition.

Open two dashboard windows to follow the same job. If both request an improvement on the same file at once, one queues it and the other receives a conflict with the existing job ID. Other files can wait in that repository’s queue. Cancel a queued job immediately or request cancellation while a job is preparing, measuring, generating, or verifying. The worker stops at the next safe point and records `cancelled`. Jobs with a saved publication checkpoint stay recoverable until their PR outcome is recorded. Delete a repository after its job or GitHub check has finished. Removal hides the repository and deletes its local rows in short SQLite transactions. The worker resumes any cleanup interrupted by shutdown. Its managed relay stops after removal. A repository seeded from `GITHUB_REPOSITORY` stays removed across restarts. Add it from the dashboard to scan it again. Existing pull requests on GitHub remain available.

The worker runs up to `WORKER_CONCURRENCY` repositories at once. Jobs and reconciliation take turns within each repository. A due reconciliation runs before the next queued job for that repository. With the default of two concurrent jobs and the default container settings, budget up to four aggregate CPUs and about 3 GiB of concurrent container memory.

The API checks SQLite’s data version every 350 milliseconds through a dedicated reader and sends a change notification when it sees a commit. It slows down during storage outages and checks the identity of the database file across remounts. Visible browser tabs also poll as a fallback. Hidden tabs refresh when they become visible.

## GitHub webhooks and catch-up

`make setup` stores a signing secret in the gitignored `.env.webhook` file. The receiver listens on `127.0.0.1:4318` by default. Set `WEBHOOK_PORT` to use another port. An explicitly configured `GITHUB_WEBHOOK_SECRET` takes precedence.

The managed launcher starts a local development webhook forwarder for each saved repository and stops its forwarder when the repository is removed. This uses GitHub’s relay and requires webhook administration permission in the target repository. The relay logs a successful signed ping and periodically checks its connection. If the API and worker are launched independently, start a repository forwarder explicitly.

```sh
make webhook-github REPO=owner/repository
```

For a persistent receiver, forward its listener through an HTTPS endpoint reachable from GitHub. In the repository settings, add a webhook with payload path `/webhooks/github`, JSON content, and the same signing secret. Subscribe to pushes and pull requests. [GitHub webhook setup](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks)

Default-branch pushes wake reconciliation. A signed default-branch merge marks the tracked PR as merging and queues a scan. Several deliveries can share one refresh. Startup and periodic checks recover changes even without the webhook permission or relay. Checks default to every five minutes after the first successful scan and wait for any running job on the same repository. Pull discovery examines up to ten pages of 100 open PRs. If a repository hits that bound, reconciliation preserves the previously tracked state and records an error. Signed webhook deliveries are deduplicated by their GitHub delivery ID.

Coverage desk shows the time since GitHub was last checked. Hover over the time to see the exact timestamp. **Live updates configured** means the receiver has a signing secret. Signed deliveries can trigger a check early, and scheduled checks continue whether or not the relay is reachable.

## Execution boundaries

The API serves a trusted local machine through loopback. The worker resolves the default branch through GitHub, fetches its pinned commit with shallow Git, streams the complete tracked snapshot into a non-root container, and runs the offline Jest suite there. The container receives neither GitHub nor AI credentials. It receives read-only public npm tarballs after integrity validation. Each run installs dependencies in a fresh filesystem. The tarball cache is keyed by integrity and bounded on disk. Set `RUNNER_PACKAGE_CACHE_MIB=0` to disable it. Runner CPU, memory, process counts, download and Jest timeouts are configured in [.env.example](../.env.example). The runner tmpfs holds the repository, dependencies and npm cache. Its used pages count against `RUNNER_MEMORY_MIB`, so leave enough headroom above `RUNNER_TMPFS_MIB` for Node and Jest.

The AI CLI runs in an empty temporary home with tools disabled and a minimal environment. Setup defaults to `ai-profile/codex` or `ai-profile/claude` under `DATA_DIR`, which defaults to `data`. Use `CODEX_HOME` or `CLAUDE_CONFIG_DIR` for a different dedicated directory. The launcher rejects everyday profiles and symlinks to them. The CLI can write only its temporary workdir and dedicated profile. Codex uses file-backed credentials. Claude uses a scoped macOS Keychain login. An authentication-status check on Claude Code 2.1.332 found the everyday profile signed in and an empty dedicated profile signed out under the same macOS account.

On macOS, the OS sandbox permits selected reads, executables and system services, and blocks outbound loopback and Unix socket connections. On Linux, Bubblewrap restricts the filesystem and RootlessKit provides a private network namespace with host loopback access disabled. Outbound networking remains available to the configured AI provider. Dashboard writes require a local browser origin. The sandbox canary verifies separately that the CLI cannot connect to the local service or a Unix socket or access everyday profile files. [Sandbox canary](../backend/test/generator-isolation.test.ts)

The AI provider receives bounded source excerpts, uncovered lines, dependency context, test guidance and passing examples. Candidate failures can add the previous candidate and a scrubbed tail of Jest output to a repair prompt.

The sandbox isolates repository execution from the host. The Jest harness and repository code share the measurement environment, so the coverage report remains evidence produced by repository-controlled execution. The pull request is the human review point for the code and its claims.

## Coverage evidence and test guidance

Jest coverage rules and Istanbul file exclusions appear as **Ignored**. Files missing from the report are **Unmeasured**. Files with zero executable lines display **N/A** for line coverage. Branch outcomes are measured separately. A file with no instrumented branch outcomes displays **No branches**.

The worker looks for test conventions in tracked Markdown. A heading such as **Writing tests** helps it identify guidance. Directory-scoped `AGENTS.md` and `CONTEXT.md` guidance applies to the source or test destination. The worker fingerprints the excerpts so unchanged guidance can be reused across revisions.

A pending gain requires the observed pull head and target branch to match the verified test and current measured snapshot. A changed base, PR head, or target branch withdraws the projected gain. The historical measurement and PR link remain in activity. Use **Resolve** to revalidate or adapt the generated test and update the same PR. After a merge the dashboard shows the newly measured coverage once the scan completes.

## Storage and recovery

| Situation | Recovery |
| --- | --- |
| Browser offline or API temporarily unreachable | Visible coverage stays on screen. Reads resume when the browser reconnects. Use job activity to check a write whose acknowledgment was lost |
| Database volume unavailable | Restore the original database volume. HTTP returns 503 with a retry hint until the connection is restored |
| GitHub check delayed | Check the displayed reason. The worker backs off and recovers missed events on a later check |
| Coverage scan failed | Review job detail. Retry the scan or request a forced scan to remeasure an already recorded commit |
| Worker interrupted during generation or verification | The supervisor restarts the worker. Durable state drives retry or cancellation after the lock is recovered |
| Worker interrupted during publication | The worker reuses the stored artifact and checks for the existing PR before publishing again |

SQLite uses WAL with `synchronous=FULL` to protect publication checkpoints from power loss. API and worker writes wait up to five seconds for a competing writer. The worker retries a statement that still reports a busy database once before reopening the connection. The singleton worker holds an OS-backed lock in a separate SQLite file. The worker clears its interrupted reconciliation reservations and recovers jobs at startup.

Hourly retention keeps file rows and cached baseline test paths for the latest 10 snapshots per repository and for snapshots referenced by active jobs or open or merging PRs. Historical snapshot headers, closed pull requests, and job records keep their coverage evidence. A saved test can contain up to 64 KB of generated source. For example, 1,000 jobs with maximum-size saved tests retain up to 64 MB of source before JSON encoding, coverage arrays, and SQLite overhead. The baseline cache stores up to 1 MiB per retained snapshot and falls back to a fresh measurement for larger suites. The worker prunes webhook receipts older than 30 days while retaining the latest receipt per repository to preserve the high-water mark. It checkpoints WAL and runs incremental vacuum where enabled. Older databases reuse freed pages. An offline SQLite `VACUUM` can shrink their files after backup.

For an initialized installation with a dedicated volume, set `REQUIRE_EXISTING_DATABASE=true` to prevent a failed mount from creating a fresh database at that path. Keep a verified SQLite backup. Stop the services before restoring the database and verify that the intended volume is present before restarting.

Coverage path search scans the rows for one saved coverage snapshot. Results use cursor pagination, with 50 files per page. The cost of matching a path substring grows with the files in that snapshot.

## Frontend development

Build the backend and start the API. In a second shell run `npm run dev -w frontend`. Vite proxies API requests to `http://127.0.0.1:4317` by default. Export `PORT` in the Vite process if you run the API on another port.
