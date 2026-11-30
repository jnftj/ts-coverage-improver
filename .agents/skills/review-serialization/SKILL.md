---
name: review-serialization
description: Review the staged TS Coverage Improver implementation for serializing scan and improvement execution for each repository. Return findings for this requirement.
metadata:
  checks: "stageclaims serialization collision recovery sharedwindows busyqueue stalequeue"
---

# Per-repository serialization

Review whether the staged change preserves this requirement. Start at `SqliteStore.claim`, unique indexes and `lockWorker`. Follow changed callers and tests when they affect the result.

1. Use two independent database connections with distinct eligible jobs. Attempt a second claim while one job is active and then after its release. An empty queue alone cannot demonstrate serialization.
2. Inspect the short write transaction and database-enforced uniqueness for active requests and running jobs. Confirm the predicates include both job kinds.
3. Check overlapping worker startup and lock release after shutdown or crash. One worker process can execute jobs across repositories while each repository runs one job at a time.
4. Race two open dashboard windows against the same eligible file with an empty queue and while a different file is running. Confirm exactly one request creates the job. The other receives 409 with its ID. Both windows follow durable progress and queue order. If both windows have stale state for an already-running file, both requests return its existing job ID and the Improve action gives way to the running stage.
5. Keep checkout, npm, Jest, AI and GitHub calls outside SQLite write transactions.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [SQLite transactions](https://www.sqlite.org/lang_transaction.html) · [SQLite partial unique indexes](https://www.sqlite.org/partialindex.html) · [SQLite WAL](https://www.sqlite.org/wal.html).
