---
name: review-repository-scan
description: Review the staged TS Coverage Improver implementation for obtaining the intended GitHub repository at a reproducible revision. Return findings for this requirement.
metadata:
  checks: "checkout"
---

# GitHub source acquisition

Review whether the staged change preserves this requirement. Start at `GitHub.head`, `GitHub.checkout` and the scan worker. Follow changed callers and tests when they affect the result.

1. Follow repository identity from configuration to the default-branch ref, commit, tree and blobs. The selected revision must stay fixed while files are downloaded.
2. Check the fetched commit identity, Git object validation, path normalization, supported file modes, scratch cleanup and runner resource budgets. An unsupported tree must produce a reason.
3. Trace SHA, branch and repository through SQLite and the response. Check that a failed scan preserves the previous completed snapshot.
4. Inspect the pinned Git snapshot test with a branch that advances and the worker test above the former file cap and distinguish fixture evidence from a credentialed repository run.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [GitHub Git trees](https://docs.github.com/en/rest/git/trees) · [GitHub REST client practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api).
