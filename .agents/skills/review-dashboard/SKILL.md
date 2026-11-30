---
name: review-dashboard
description: Review the staged TS Coverage Improver implementation for displaying file percentages, job progress and the resulting PR. Return findings for this requirement.
metadata:
  checks: "oauthui prheadbrowser dashboard pendingbar filterstates e2e browser mergebrowser mergeoutcomes sharedwindows busyqueue stalequeue outagebrowser dashboardpages cursorui meteredge branchretry"
---

# React dashboard

Review whether the staged change preserves this requirement. Start at `frontend/src/views/repository/repository-view.tsx`, its coverage components and `CoverageService.status`. Follow changed callers and tests when they affect the result.

1. Follow a scan and an improvement through the rendered controls and HTTP payload. Check file identity, exact counts, displayed percentage, eligibility and errors. Exercise a ratio just below the threshold that rounds to the threshold at one decimal place.
2. Check event-stream cleanup, polling fallback, stale responses and refresh recovery. A stage comes from persisted job state and a repeated click must not duplicate active work.
3. Verify accessible control names, keyboard action, readable statuses and announcement of changes. Check empty, loading, unmeasured and failure states.
4. Does each excluded row explain its reason, and does the percentage filter select only files with measured percentages?
5. Follow the resulting link and compare the scanned baseline with the proposal. A local preview must be visibly identified. Click Improve in Chromium against the real API and worker, refresh during the job, then open the verified test directly from the source row. Also queue a second file while the first runs. Follow an open PR through merge and rescan in one browser document. Verify the pending gain survives until measurement, the measured segment absorbs only the verified lines, and reduced-motion users see the same outcome. Keep the base unchanged and move the open PR head. Check that both bars withdraw its projected gain while the PR link and historical measurement remain visible. Compare the settled file row with job history after a partial gain. Check a second improvement uses the new scan, and distinguish meeting the threshold from covering every line.
6. Advance the scanned default commit while an improvement PR remains open and the measured line counts stay the same. Check the current coverage, the visible explanation and the historical PR link. The pending area must disappear in both meters until there is matching verification evidence. Select Resolve in one window and verify that both windows follow the same job, then restore the pending gain on the existing PR without reloading.
7. Open the dashboard in two independent browser windows. Add a repository and change its coverage target in one. Check the other window updates automatically. Follow an improvement and a second file's queue position across windows. Race Improve on the same file with an empty queue and on another file while work is running. For an already-running file, confirm both stale windows get a file-specific alert and recover the running state. Check that a failed job offers Retry and that its diagnostic is available on demand. Follow a pending PR gain and merge in both windows. Observe a database or API outage and a missed repository change. Check the visible cause, retained measurement, suspended actions, automatic recovery and matching final counts.
8. Merge two proposals for the same file in succession and check that Pull requests shows both with the verified counts for each. Repeated work on the same PR must appear once there. Page through files and activity independently, check that a new scan restarts file paging and that global totals include results beyond the page. Verify the 100% target leaves a clean end on each fill and that an interior target remains visible.
9. Verify that directory cards, the repository summary and file rows identify line and branch numbers separately. Check a row with 100% lines and partial branches, the zero and unavailable states, and branch evidence in a proposal. Changing branch coverage preserves the meaning of the line target, filter, and pending bar.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [React effect lifecycle](https://react.dev/reference/react/useEffect) · [W3C status messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html).
