---
name: review-documentation
description: Review the staged TS Coverage Improver implementation for providing reproducible setup, instructions, assumptions and a domain glossary or diagram. Return findings for this requirement.
metadata:
  checks: "documentation stack setupchoice setupenv service"
---

# Operator documentation

Review whether the staged change preserves this requirement. Start at `README.md`, `.env.example` and package scripts. Follow changed callers and tests when they affect the result.

1. Walk a first-time operator through the prerequisites and `make setup`, including provider selection, login, build and readiness. Check start, status, logs and stop, then scan, improve and inspect the output. Compare names, paths, ports and environment defaults with the running code.
2. Check repository support, credential scopes, network needs, local fixture behavior and GitHub publication steps. Resolve differences in commands or reported outcomes.
3. Compare the architecture diagram or glossary against actual domain concepts, workers, persistence and isolation. Check known limitations and the proposed way to close each material gap.
4. Verify sample values are placeholders, documented commands exist, and the quick start can be followed from a fresh checkout.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [GitHub repository READMEs](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes) · [npm clean installs](https://docs.npmjs.com/cli/v10/commands/npm-ci/).
