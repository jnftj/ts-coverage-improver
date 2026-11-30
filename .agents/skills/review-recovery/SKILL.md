---
name: review-recovery
description: Review the staged TS Coverage Improver implementation for recovering from interrupted jobs and external failures. Return findings for this requirement.
metadata:
  checks: "oauthui githuboauth relaystart relay prheadretry prheadsync dockerretry checkpoint failures recovery backoff rate publication crashrestart dboutage coldstart workeroutage missedchanges syncretry outagebrowser service serviceownership servicecrash relaydisconnect"
---

# Failure handling and restart

Review whether the staged change preserves this requirement. Start at `Worker.tick`, SQLite recovery and GitHub reconciliation. Follow changed callers and tests when they affect the result.

1. Walk failures before and after each durable publication checkpoint. A resumed worker must reuse verified bytes and recognize an already-created PR before creating another.
2. Exercise transient failures and bounded retries with backoff. Separate unsupported targets, stale scans, failed tests and no gain from retryable transport failures.
3. Inspect what a client sees after a process restart, the last retry, and a lost remote acknowledgement. Failures must preserve the last successful snapshot and actionable reason.
4. Check that retries are safe when base or branch state has changed and that neither a database write transaction nor a worker claim is stranded.
5. Disconnect the database and API independently while two browser windows have a prior measurement. Verify storage faults leave accepted work intact, stale counts remain timestamped, and both windows recover without a reload. Check a missed merge, a later push during the scan, and upstream retry deadlines across restart.

6. Disconnect a local GitHub forwarder. Verify it reconnects, accepts a new signed ping and cleans up only its own hook. Check that the dashboard catches up through periodic reconciliation when the merge occurs during the disconnect.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [GitHub REST client practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) · [SQLite transactions](https://www.sqlite.org/lang_transaction.html) · [GitHub pull requests](https://docs.github.com/en/rest/pulls/pulls).
