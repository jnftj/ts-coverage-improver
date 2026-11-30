---
name: review-ai-generation
description: Review the staged TS Coverage Improver implementation for using a real AI CLI to produce a proposed TypeScript test. Return findings for this requirement.
metadata:
  checks: "specsuffix testdirectory failures localauth claudeauth"
---

# AI-generated tests

Review whether the staged change preserves this requirement. Start at the local provider factory, `LocalCodexGenerator`, `LocalClaudeGenerator` and `Worker.measure`. Follow changed callers and tests when they affect the result.

1. Trace setup's Codex or Claude Code selection through the live adapter factory. Inspect the CLI invocation, standard input, final-message extraction, failure and timeout handling, and model context.
2. Inspect the CLI environment, scratch directory and enabled tools. Verify that private repository text reaches the provider only through the selected prompt, and that repository tests still run in the offline runner.
3. Trace a measured source, uncovered lines, test examples and a collision-checked destination into generation. The application owns the path and bounds the returned content. Check that the destination matches the target’s resolved Jest discovery rules before the CLI runs. Exercise a spec-only configuration and a dedicated test directory. Verify that the generator receives the source and destination paths and that the generated imports resolve from the chosen location.
4. Inspect the assertion in a representative generated proposal. Identify an observable result and the regression that would make it fail. Coverage alone cannot establish test quality.
5. Check both adapters with the local CLI doubles. Use the setup generation check or a recorded live run for evidence from a signed-in CLI. Report separately which providers have live evidence.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [Codex noninteractive execution](https://developers.openai.com/codex/noninteractive/) · [Claude Code CLI](https://code.claude.com/docs/en/cli-reference) · [Jest test discovery](https://jestjs.io/docs/29.7/configuration#testmatch-arraystring) · [Jest matchers and assertions](https://jestjs.io/docs/29.7/expect).
