---
name: review-isolation
description: Review the staged TS Coverage Improver implementation for isolating untrusted dependency, Jest and AI CLI execution. Return findings for this requirement.
metadata:
  checks: "isolation cleanup e2e localauth claudeauth"
---

# Execution isolation

Review whether the staged change preserves this requirement. Start at `DockerRunner`, the local CLI adapters, the sandbox and the registry fetcher. Follow changed callers and tests when they affect the result.

1. Trace repository text, manifests, dependencies, generated tests and configuration across host and container boundaries. Check that the host never executes repository-provided install scripts or Jest.
2. Inspect real launch arguments for a non-root user, read-only root, bounded writable space, dropped capabilities, resource/time/output limits and cleanup. Check mounts, Docker socket and network separately for each process. Distinguish normal cleanup, timeout and a lost worker. Verify which resources startup can reclaim.
3. Verify locked registry-only fetches, integrity checking, offline installation and offline test execution. The generator receives selected text rather than a writable repository.
4. Use ordinary configuration and containment probes. State the trust assumption for project-provided Jest reports and the generator's provider connectivity.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [Docker container runtime controls](https://docs.docker.com/engine/containers/run/) · [npm clean installs](https://docs.npmjs.com/cli/v10/commands/npm-ci/) · [Codex noninteractive execution](https://developers.openai.com/codex/noninteractive/).
