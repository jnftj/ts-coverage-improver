---
name: review-github-publication
description: Review the staged TS Coverage Improver implementation for publishing the validated test as one recoverable GitHub pull request. Return findings for this requirement.
metadata:
  checks: "prheadretry prheadsync prheadbrowser checkpoint publication recovery openpr prbrowser resolve"
---

# GitHub pull requests

Review whether the staged change preserves this requirement. Start at `GitHub.publish`, `Worker.publish` and the publication tests. Follow changed callers and tests when they affect the result.

1. Follow saved bytes to the Git tree, commit parent and job-specific branch. Confirm the target base branch and measured revision and inspect the exact one-file diff.
2. Trace head/base lookup and remote commit/tree checks on retry. Compare the head in the successful create response with the verified tree and parent. Exercise a head change during creation and a lost HTTP response followed by a retarget of the existing PR. Require recovery to keep the original PR URL. Check that the saved head, PR link and verification evidence survive a restart.
3. Check how stale bases, authentication failures and rate limits surface. Confirm that a successful outcome carries a URL for the configured repository and that the PR body identifies the measurements.
4. Request an improvement twice for the same file across scans. Check that an existing open coverage PR blocks generation and publication, the dashboard links to it, and a rescan after closure releases the file. Change the open PR’s head while keeping the base fixed. Verify that polling retains file ownership and the PR link, and that coverage credit requires the observed head to match the verified revision. Repeat after removing the label.
5. Follow Resolve on a stale PR. Confirm that it verifies the candidate on the new default revision before updating the existing branch. Check both parents, the exact tree, the fast-forward ref update and checkpoint recovery after a lost response. Check that a changed head, stale base or unrelated PR files stop publication.
6. Record which evidence comes from a transport double. A real pull request and its diff need a live check against GitHub.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [GitHub Git trees](https://docs.github.com/en/rest/git/trees) · [GitHub pull requests](https://docs.github.com/en/rest/pulls/pulls) · [GitHub REST client practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api).
