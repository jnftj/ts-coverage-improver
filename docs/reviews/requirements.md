# Requirements

Each row selects one review skill. The end-to-end objective and the backend and dashboard span multiple rows.

| Review skill | Requirement assessed |
| --- | --- |
| [GitHub source acquisition](../../.agents/skills/review-repository-scan/SKILL.md) | Obtaining the intended github repository at a reproducible revision |
| [Low-coverage detection](../../.agents/skills/review-coverage-detection/SKILL.md) | Accurate per-file typescript line coverage and eligibility |
| [React dashboard](../../.agents/skills/review-dashboard/SKILL.md) | Displaying file percentages, job progress and the resulting pr |
| [AI-generated tests](../../.agents/skills/review-ai-generation/SKILL.md) | Using a real ai cli to produce a proposed typescript test |
| [Verified improvement](../../.agents/skills/verify-coverage-gain/SKILL.md) | Validating a meaningful measured coverage gain before publication |
| [GitHub pull requests](../../.agents/skills/review-github-publication/SKILL.md) | Publishing the validated test as one recoverable github pull request |
| [Background jobs](../../.agents/skills/review-background-jobs/SKILL.md) | Returning promptly and exposing durable progress independently of the browser |
| [Domain-driven design](../../.agents/skills/review-ddd/SKILL.md) | Domain-driven layering and a framework-independent business model |
| [Execution isolation](../../.agents/skills/review-isolation/SKILL.md) | Isolating untrusted dependency, jest and ai cli execution |
| [Credential handling](../../.agents/skills/review-credentials/SKILL.md) | Limiting credentials to their intended components |
| [Per-repository serialization](../../.agents/skills/review-serialization/SKILL.md) | Serializing scan and improvement execution for each repository |
| [SQLite persistence](../../.agents/skills/review-persistence/SKILL.md) | Preserving coverage snapshots, improvement artifacts and jobs in sqlite |
| [Failure handling and restart](../../.agents/skills/review-recovery/SKILL.md) | Recovering from interrupted jobs and external failures |
| [Required technology stack](../../.agents/skills/review-stack/SKILL.md) | Using nestjs, node.js, sqlite and react on the shipped runtime path |
| [Code quality](../../.agents/skills/review-code-quality/SKILL.md) | Keeping the implementation modular, readable and maintainable |
| [End-to-end correctness](../../.agents/skills/review-correctness/SKILL.md) | Completing the requested scan-to-proposal workflow through public interfaces |
| [Operator documentation](../../.agents/skills/review-documentation/SKILL.md) | Providing reproducible setup, instructions, assumptions and a domain glossary or diagram |
| [AI assistance and technical decisions](../../.agents/skills/review-ai-disclosure/SKILL.md) | Disclosing ai assistance and keeping engineering decisions explainable |
