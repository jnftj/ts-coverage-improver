---
name: review-credentials
description: Review the staged TS Coverage Improver implementation for limiting credentials to their intended components. Return findings for this requirement.
metadata:
  checks: "githuboauth oauthui relaysecret relaystart credentials localauth localapi claudeauth setupenv setupcredentials"
---

# Credential handling

Review whether the staged change preserves this requirement. Start at `scripts/start.cjs`, the individual npm entry points, GitHub client and Docker environment builder. Follow changed callers and tests when they affect the result.

1. Trace real launch paths for the combined app, independent API and worker. Verify that the GitHub and AI CLIs use their respective saved logins, the Docker runner receives no operator credentials, and the webhook secret stays with the receiver and relay. Follow the GitHub credential from sign-in to PR publication.
2. Use synthetic sentinel values in boundary tests. Inspect argv, standard input, client responses, error messages, Git artifacts, SQLite fields and example environment files for secret exposure. Avoid printing secret values.
3. Check repository-scoped permissions and documented provider disclosure. Repository code and the frontend must have no route to operator credentials.
4. Confirm tests use local doubles or deliberately scoped inputs without touching live credentials.
5. Check that the dashboard binds to loopback, rejects non-local hostnames and cross-origin writes, and can be opened in independent browser windows without a login.
6. Check browser-triggered GitHub sign-in for local-origin enforcement and a single shared device flow. The loopback dashboard may display the short-lived code. OAuth credentials and command output stay outside the browser API.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [GitHub repository token permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) · [Docker container runtime controls](https://docs.docker.com/engine/containers/run/) · [Codex noninteractive execution](https://developers.openai.com/codex/noninteractive/).
