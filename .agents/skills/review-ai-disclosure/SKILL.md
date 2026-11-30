---
name: review-ai-disclosure
description: Review the staged TS Coverage Improver implementation for disclosing AI assistance and making engineering decisions explainable. Return findings for this requirement.
metadata:
  checks: "disclosure"
---

# AI assistance and technical decisions

Review whether the staged change preserves this requirement. Start at the README AI-use note and generated-test evidence. Follow changed callers and tests when they affect the result.

1. Check that the documentation identifies how AI assisted development, how application-time generation differs from the deterministic fixture, and how output was verified.
2. Trace the stated verification claims to a test, an inspectable assertion or a recorded run. A mock must be described as a mock.
3. Use the code to explain why the worker serializes jobs, why publication is isolated and how a restart recovers a PR.
4. Check that the architecture document gives the reason and accepted cost for each decision the change touches.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [Codex noninteractive execution](https://developers.openai.com/codex/noninteractive/).
