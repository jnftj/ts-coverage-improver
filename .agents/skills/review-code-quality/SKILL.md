---
name: review-code-quality
description: Review the staged TS Coverage Improver implementation for keeping the implementation modular, readable and maintainable. Return findings for this requirement.
metadata:
  checks: "stageclaims layers quality routing"
---

# Code quality

Review whether the staged change preserves this requirement. Start at changed TypeScript, supporting scripts, callers and regression tests. Follow changed callers and tests when they affect the result.

1. Follow the staged diff through the public entry points. Look for regressions in existing callers, supported inputs, errors, cleanup and old persisted state.
2. Check strict compilation, meaningful names, bounded responsibilities and duplicated business decisions across Nest, SQLite and React. Identify a concrete maintenance cost before requesting a refactor.
   Trace the decisions a reader has to hold in mind at once. Flag nested conditionals, repeated predicates or interacting flags when they obscure precedence or make a change hard to verify. Check that extracted functions own a coherent decision and that their callers read clearly.
3. Verify tests assert externally observable behavior and would fail if the changed rule were inverted. Check that doubles cover real adapter contracts and build output is current.
4. Report correctness or maintainability findings with a file, a triggering condition and a consequence. A clean typecheck is one piece of evidence.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [TypeScript strict checking](https://www.typescriptlang.org/tsconfig/strict.html) · [Nest testing](https://docs.nestjs.com/fundamentals/testing) · [Node test runner](https://nodejs.org/api/test.html).
