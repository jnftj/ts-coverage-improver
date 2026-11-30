---
name: review-stack
description: Review the staged TS Coverage Improver implementation for using NestJS, Node.js, SQLite and React on the shipped runtime path. Return findings for this requirement.
metadata:
  checks: "stack dashboard e2e"
---

# Required technology stack

Review whether the staged change preserves this requirement. Start at workspace manifests, composition roots, `package-lock.json` and the production bundle. Follow changed callers and tests when they affect the result.

1. Build both workspaces from the lockfile. Confirm backend and frontend TypeScript configurations compile and Node satisfies the pinned runtime requirements.
2. Trace a real Nest controller through application providers to a temporary file-backed SQLite database and separate worker. Verify these technologies participate in the supported flow.
3. Inspect the browser entry point, production build output, static serving and React interaction. A dependency declaration by itself is insufficient.
4. Check the root scripts, backend/ layout and documented launch command against the artifacts produced from the staged tree.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [Nest custom providers](https://docs.nestjs.com/fundamentals/custom-providers) · [npm clean installs](https://docs.npmjs.com/cli/v10/commands/npm-ci/) · [React effect lifecycle](https://react.dev/reference/react/useEffect).
