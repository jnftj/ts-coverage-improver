---
name: review-background-jobs
description: Review the staged TS Coverage Improver implementation for returning promptly and exposing durable progress independently of the browser. Return findings for this requirement.
metadata:
  checks: "e2e recovery webhook mergebrowser"
---

# Background jobs

Review whether the staged change preserves this requirement. Start at `Api.scan`, `Api.improve`, `Store` and the worker entry point. Follow changed callers and tests when they affect the result.

1. Trace the HTTP request to a committed queued job before 202. Verify the caller can retrieve its identifier and state before a worker runs.
2. Locate long-running checkout, AI, Jest and publication operations in the worker process. Check that closing or refreshing the client does not cancel work.
3. Exercise duplicate active requests and a separate SQLite connection reading the job. Look for persisted timestamps, intermediate stages, terminal reasons and the result.
4. Queue two different files in one repository. Observe which file is running and which is waiting in the open dashboard. Verify that the second job starts automatically when the first completes.
5. Check invalid, missing and stale inputs against their HTTP responses and confirm that failures do not create phantom pending jobs.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [HTTP 202 semantics](https://www.rfc-editor.org/rfc/rfc9110.html#name-202-accepted) · [Nest testing](https://docs.nestjs.com/fundamentals/testing) · [SQLite transactions](https://www.sqlite.org/lang_transaction.html).
