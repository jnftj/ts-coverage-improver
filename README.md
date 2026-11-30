# TS Coverage Improver

Scan a GitHub repository for under-covered TypeScript files, generate one Jest test with Codex or Claude Code, and open a pull request after Jest verifies the gain. **Coverage desk**, the React dashboard, follows the worker’s progress and keeps the coverage evidence available after a restart.

## Quick start

1. Install Git, Make, GitHub CLI, Docker with Linux containers, and at least one of Codex or Claude Code. Use Node **22.23.5** or newer with npm **10** or newer. The Node pin in `.nvmrc` includes the SQLite WAL fix. On Linux or WSL 2, install Bubblewrap, RootlessKit, and slirp4netns, and enable unprivileged user namespaces.
2. Run `make setup`. It installs the locked dependencies, builds the app and runner image, confirms the selected AI CLI can generate a test in isolation, and starts the services. Follow the login prompts when needed. Choose a GitHub account allowed to push branches and open PRs in the repository you plan to use.
3. Open the dashboard URL printed by setup. Select **Add repository** and paste a GitHub URL, SSH remote, or `owner/repository`. The worker queues the first scan automatically.
4. Open the repository, select a file below your coverage target, and choose **Improve**. Use **Preview**, then **View test preview** and **Publish as pull request**, to approve the proposed test before publication. The dashboard shows progress and any captured failure output.
5. Open the link in the dashboard when the PR is ready. After you merge it, the next scan updates the measured coverage.

The `fixture/` directory is a standalone npm repository with under-covered files. Push it to a GitHub repository you own to try the workflow end to end.

| Command | Effect |
| --- | --- |
| `make start` | Start the managed dashboard, worker, and configured webhook relays |
| `make status` | Show managed service state and the dashboard URL |
| `make logs` | Read the API, worker, and relay logs |
| `make restart` | Restart managed services |
| `make stop` | Ask managed services to shut down |
| `make auth-github` | Reconnect the GitHub CLI account |
| `make webhook-github REPO=owner/repository` | Forward signed GitHub events for one repository |

Set installation defaults in the gitignored `.env` using [the example settings](.env.example). The dashboard defaults to http://127.0.0.1:4317, the line target defaults to 80%, and SQLite data goes in `data/`. Set individual repository targets in the dashboard. For sign-in, webhook setup, retention, recovery, and troubleshooting, see the [operator guide](docs/operations.md).

## Supported targets

- Single-package npm projects with a v2 or v3 lockfile and local Jest and jest-circus **29.5 or later**. The runner pins Node 22 so dependency installation and coverage use the same reproducible runtime as the application. It installs public npm registry tarballs with resolved URLs and SHA-256 or SHA-512 integrity. The suite must run offline with lifecycle scripts disabled. Workspaces, custom npm configuration, symlinks, and submodules are outside this profile.
- Source files use `.ts` or `.tsx`. Declaration, configuration, generated, and test files and conventional output directories are excluded from source discovery. Files using `.mts` and `.cts` are outside the supported profile. Set the **Coverage filter** to **100%** to show all source files, including ignored and unmeasured rows.
- The worker fetches the complete tracked snapshot at a pinned SHA, including binary assets and file modes. The checkout rejects case-colliding or unsafe paths and checked-in `node_modules`.
- Jest selects a new test destination. Candidates use `.test.ts` or `.spec.ts`, with `.tsx` variants preferred for JSX-bearing TypeScript targets. The worker leaves existing tests intact and falls back to a job-suffixed filename when needed.
- The generated test must import the target and add coverage on the same executable lines. When the baseline has uncovered function or class-initializer lines, the candidate must cover at least one of them. The full suite must pass, and the new test file must execute a passing assertion. A gain can qualify below the coverage target. Repository Jest coverage budgets are reported separately.
- You can scan read-only repositories and preview tests. Opening or updating a pull request requires push access to the target repository. The worker checks that permission before checkout and test generation. The supported publication path uses a branch in the target repository.
- The application serves GitHub repositories. The deterministic fixture mode is reserved for automated tests.

## Architecture and glossary

The [architecture diagrams](docs/architecture.md) cover repository import, scans, the worker pool, the verification and repair loop, PR updates, and merge recovery. The dashboard, API and worker share explicit contracts. The framework-independent domain supplies coverage and lifecycle rules. The API uses NestJS and Fastify, background execution runs in a separate Node process, and SQLite provides the durable queue.

| Term | Meaning |
| --- | --- |
| Snapshot | Measured default branch, commit SHA, timestamp, and per-file counts |
| Eligibility | A measured source file with executable lines, coverage below its target, and no active work or open coverage PR blocking a new improvement |
| Verified gain | More covered lines on the same executable-line set after a passing full suite and a passing assertion in the added test |
| Measured coverage | Line and branch counts from the latest successful scan of the default branch |
| Proposed coverage | The gain measured with a proposed test before it merges. For published tests, the measured base, observed PR head, and target branch must match |
| Verified on | The commit where the proposed test passed verification |
| Job | A durable scan, improvement, or resolution request with a stage, timestamps, and attempt count |
| Artifact | The exact proposed test path and contents, with its measured base and coverage evidence |
| Resolution | A job that revalidates or adapts the test on the latest measured base and updates the existing PR |
| Pull state | `open` is actionable, `merging` is awaiting a coverage refresh, `merged` has settled after a scan, and `closed` ended without a default-branch merge |
| Sync phase | The dashboard’s knowledge of the GitHub revision and measurement, from checking through current, pending, retrying, or scan-failed |
| Test guidance | Applicable conventions extracted from tracked Markdown and passed as bounded context to the selected AI CLI |

## HTTP interface

Use the URL-encoded repository name as `:id`, for example `acme%2Fparcel`. The [OpenAPI description](docs/openapi.json) includes parameters and status codes.

| Method and path | Response |
| --- | --- |
| GET /api/health | API liveness |
| GET /api/repositories | Saved repositories, latest coverage totals, file counts below each target, and synchronization state |
| POST /api/repositories | Register a GitHub repository with a JSON `url` field and queue the first scan |
| DELETE /api/repositories/:id | Remove the repository and local data, returning 204. Wait for running work or a GitHub check to finish |
| GET /api/repositories/:id/coverage | Up to 50 files from the latest snapshot. Use `cutoff=target` to follow the saved target or an integer from 0 to 99 to list measured files strictly below that percentage. A cutoff of 100, `all`, or an omitted cutoff includes every file. Optional `search` filters paths. Use `sort=coverage-asc`, `coverage-desc`, `path-asc`, or `path-desc`. Pass `filePage.next` as `after` with the same filters |
| GET /api/repositories/:id/activity | Up to 30 entries. Use `scope=jobs` or `scope=prs`, optionally with a source `file`. Pass `next` as `before` |
| PUT /api/repositories/:id/coverage-target | Save a whole-number `threshold` from 1 to 100 |
| POST /api/repositories/:id/scans | Queue a scan or reuse the active scan, returning 202 and a `jobId`. Send `{"force":true}` to remeasure a commit already covered by a snapshot |
| POST /api/repositories/:id/improvements | Send `scanId`, `path`, and optional `dryRun`. Returns 202 with a `jobId` |
| POST /api/repositories/:id/resolutions | Send `scanId`, `path`, and the open coverage PR’s `url`. Returns 202 with a `jobId` |
| GET /api/jobs/:id | Stage, timestamps, reason, optional bounded failure detail, coverage evidence, and PR URL |
| DELETE /api/jobs/:id | Accept cancellation of queued or running work before publication, returning 204. Poll the job to see when a running job stops |
| GET /api/jobs/:id/preview | Retrieve the verified artifact for a preview-ready job |
| POST /api/jobs/:id/publish | Queue publication of a verified preview against the current snapshot, returning 202 |
| GET /api/github/connection | Worker GitHub connection state |
| GET or POST /api/github/sign-in | Read the shared GitHub sign-in state or start device sign-in |
| GET /api/dashboard/events | Subscribe to change notifications from the dashboard API |

## Verification and AI disclosure

```sh
npm run lint
npm run lint:complexity
npm run format:check
npm run test:sanity
npm run test:sanity -- --browser
npm test
```

The full test suite uses Docker and Chromium. To install Playwright’s matching browser on Linux, run `npx --no-install playwright-core install --with-deps chromium`. The suite reports backend and shared-kernel coverage and enforces a 70% line floor. GitHub Actions runs lint, formatting, and the full suite on pull requests, pushes to `main`, and manual dispatch. [CI runs](https://github.com/jnftj/ts-coverage-improver/actions/workflows/verify.yml)

Before opening a pull request, run `npm run review:pr` for the full suite and the 18 requirement reviews. The [sanity checklist](docs/reviews/sanity.md) maps regressions to checks and describes the live workflow. The [review procedure](docs/reviews/procedure.md) covers the clean export and reviewer access.

Frontend verification uses JSDOM and Chromium against the built dashboard, including pure helpers consumed by its views. The Node coverage collector covers the modules loaded directly by the Node test runner. Frontend source is compiled with Vite aliases into the browser bundle, so measuring individual helpers would require a separate instrumentation pass.

AI assisted with implementation, tests, and documentation. The automated tests use deterministic fixtures for repeatable measurements. Live generation uses the selected CLI’s saved login. The worker’s GitHub adapter uses the GitHub CLI credential.
