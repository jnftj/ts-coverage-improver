---
name: review-correctness
description: Review the staged TS Coverage Improver implementation for completing the requested scan-to-proposal workflow through public interfaces. Return findings for this requirement.
metadata:
  checks: "specsuffix testdirectory e2e dashboard publication"
---

# End-to-end correctness

Review whether the staged change preserves this requirement. Start at the Nest HTTP integration, worker fixture, GitHub contract and built React test. Follow changed callers and tests when they affect the result.

1. Start from a configured repository, request a scan, query the resulting coverage, select an eligible file and inspect the durable improvement outcome.
2. Compare the actual fixture counts, the proposed file bytes and the default-branch snapshot. Follow the same ports in live mode to the publisher and dashboard PR link.
3. Check rejected stale/ineligible requests and all publication gates for unwanted side effects. Verify the application can be operated without private test helpers.
4. Distinguish what runs end to end locally, what is covered by a protocol double, and what requires external acceptance evidence.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [HTTP 202 semantics](https://www.rfc-editor.org/rfc/rfc9110.html#name-202-accepted) · [Nest testing](https://docs.nestjs.com/fundamentals/testing) · [Jest matchers and assertions](https://jestjs.io/docs/29.7/expect).
