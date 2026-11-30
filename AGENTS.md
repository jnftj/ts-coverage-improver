# TS Coverage Improver

Choose the row that matches the change. Read that guide when entering its area, including when starting at the repository root. For a cross-layer change, follow only the affected rows. Keep implementation details in their owning guide.

| Area or task | Context |
| --- | --- |
| Coverage eligibility, evidence or job lifecycle | [Domain](backend/src/domain/AGENTS.md) |
| Requests, worker orchestration or ports | [Application](backend/src/application/AGENTS.md) |
| SQLite, sandbox/, AI, GitHub or worker startup | [Infrastructure](backend/src/infrastructure/AGENTS.md) |
| HTTP contract, validation or server wiring | [Presentation](backend/src/presentation/AGENTS.md) |
| Dashboard and polling | [Frontend](frontend/AGENTS.md) |
| Fixture, end-to-end run or verifying a coverage change | [Verification skill](.agents/skills/verify-coverage-gain/SKILL.md) |

Before opening a pull request, follow the [requirement review procedure](docs/reviews/procedure.md). Run it on demand when an improvement needs a full requirements check. During ordinary implementation, open only the matching area guide and verify the behavior the change affects.

Use the root npm scripts. Operator setup lives in README.md. When adding a new area, add a route here only if it needs distinct guidance.

Use `npm run test:sanity` for quick feedback and add `-- --browser` for dashboard changes. The [sanity checklist](docs/reviews/sanity.md) lists the relevant checks for reported regressions and the live check.
