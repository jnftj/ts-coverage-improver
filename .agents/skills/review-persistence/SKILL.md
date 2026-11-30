---
name: review-persistence
description: Review the staged TS Coverage Improver implementation for preserving coverage snapshots, improvement artifacts and jobs in SQLite. Return findings for this requirement.
metadata:
  checks: "prheadsync persistence recovery dashboardpages branchupgrade"
---

# SQLite persistence

Review whether the staged change preserves this requirement. Start at `SqliteStore` initialization, migrations and transaction boundaries. Follow changed callers and tests when they affect the result.

1. Check foreign keys on each connection, schema versioning, parameter binding and behavior on an unknown schema. Review compatibility with databases created before a change.
2. Follow snapshot insertion, per-file counts and job completion as one atomic operation. Exercise rollback after a partial write and verify data after closing and reopening the database.
3. Check missing measurements and zero counts round-trip distinctly. Inspect saved test bytes, base SHA, counts, URL, timestamps and retry state.
4. Check lock contention, busy handling and WAL assumptions for the single-host deployment. Keep slow work outside the main database transaction.
5. Check the query plans for initial and deep dashboard pages against a synthetic history. Verify that index-backed cursors bound returned rows, repository totals match the complete snapshot, and public job lists omit stored test bytes.
6. Upgrade a database populated before branch measurement. Check that branch counts stay unknown until a new measurement succeeds, that a same-revision scan can fill the missing counts, and that committed zero counts survive reopening.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [SQLite foreign keys](https://www.sqlite.org/foreignkeys.html) · [SQLite transactions](https://www.sqlite.org/lang_transaction.html) · [SQLite WAL](https://www.sqlite.org/wal.html).
