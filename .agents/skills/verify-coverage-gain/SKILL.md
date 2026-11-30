---
name: verify-coverage-gain
description: Review the staged TS Coverage Improver implementation for validating a meaningful measured coverage gain before publication. Return findings for this requirement.
metadata:
  checks: "specsuffix testdirectory budget policy e2e failures resolvejest"
---

# Verified improvement

Review whether the staged change preserves this requirement. Start at `verifyGain`, `Worker.measure` and `sandbox/measure.cjs`. Follow changed callers and tests when they affect the result.

1. Compare fresh baseline and candidate on the same commit, lockfile, runtime, Jest arguments and source scope. Inspect the candidate tree for exactly one new test and unchanged original files.
2. Require the full suite to pass and a passing assertion in the newly named test file. Check target identity, a stable denominator, and a strictly higher covered count.
3. Trace failed generation, a failing test, a skipped new test, missing coverage, and no gain to terminal outcomes before publication. A real gain below the threshold still qualifies.
4. Report the fixture counts and one specific assertion. Check separately that the last default-branch snapshot stays unchanged.
5. Change the default revision so the original generated assertion fails. Confirm that Resolve publishes an adapted test only after the complete suite passes and the latest baseline shows a measured gain.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [Jest 29.7 coverage configuration](https://jestjs.io/docs/29.7/configuration#collectcoveragefrom-array) · [Jest matchers and assertions](https://jestjs.io/docs/29.7/expect).
