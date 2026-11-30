# Dashboard

Use persisted stages and display scanned and proposed measurements separately. A refresh must recover progress from the API. Use readable text alongside coverage marks, preserve focus during updates and label the verified test preview explicitly.

| Directory         | Owns                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `src/app/`        | Browser entry point, providers, shell and view selection                                     |
| `src/views/`      | Repository list and detail screens, plus components, hooks and state specific to each screen |
| `src/components/` | Shared UI primitives such as buttons, paging controls, feedback and coverage meters          |
| `src/features/`   | Dashboard live updates, connection recovery and GitHub sign-in                               |
| `src/lib/`        | Shared API client, query keys, pagination hooks and coverage helpers                         |
| `src/styles/`     | Tailwind theme, base styles and shared component CSS                                         |

Keep screen-specific code with its view. Shared components and helpers should never import a view or the app shell. Use sibling imports within the owning folder and the `@/` alias for other folders in `src/`.

Use shared controls from `src/components/` and theme tokens from `src/styles/dashboard.css`. TanStack Query owns API results. The shared SSE subscription invalidates active queries after database commits and polling covers disconnections. Keep transient form, filter and dialog state in the owning component.

Use **Measured** for coverage from the latest default-branch scan, **Proposed** for coverage from a verified test awaiting merge, and **Verified** for provenance. Put both metrics in the shared coverage format, use the shared stage labels for job states, and label PR links “View pull request #N”.
