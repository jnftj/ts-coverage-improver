---
name: review-coverage-detection
description: Review the staged TS Coverage Improver implementation for accurate per-file TypeScript line coverage and eligibility. Return findings for this requirement.
metadata:
  checks: "budget policy reports scope e2e branchcounts"
---

# Low-coverage detection

Review whether the staged change preserves this requirement. Start at `sandbox/measure.cjs`, `parseMeasurement` and `eligible`. Follow changed callers and tests when they affect the result.

1. Trace Jest collection through normalized report paths into the stored snapshot. Include unimported production TypeScript and check supported exclusions against both Jest globs and domain discovery.
2. Inspect covered and total lines before display rounding. Exercise exactly 80%, just below, zero executable lines, unmeasured sources and a malformed report.
3. Use the real fixture result to identify the partially covered file and the entirely untested module. Verify that a failed suite cannot advance the latest scan.
4. Does each excluded file retain its Jest or Istanbul reason while a missing report stays unmeasured? Exercise ordered globs, path ignores and a string containing directive text.
5. Compare the documented metric and configurable threshold with what the HTTP endpoint uses to accept an improvement.
6. Compare the displayed branch counts with Jest’s report. Distinguish measured zero hits, files with zero outcomes, and unavailable measurements. Confirm the branch percentage uses covered and total outcomes from the same measurement.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [Jest 29.7 coverage configuration](https://jestjs.io/docs/29.7/configuration#collectcoveragefrom-array) · [Jest matchers and assertions](https://jestjs.io/docs/29.7/expect).
