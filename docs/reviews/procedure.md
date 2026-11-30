# Review before a pull request

Run `npm run review:pr` before opening a pull request or whenever you need a full requirements review. The command exports the exact Git index, installs locked dependencies and runs the acceptance suite. The index contains the committed branch plus any staged edits. Keep the index clean to review the committed branch alone. The default comparison is the merge base with `origin/main`, or `HEAD` in a checkout without that remote-tracking ref. Pass `--base origin/release` for a different PR target.

The [requirement catalog](requirements.md) lists 18 review skills. The local command applies each rubric to the branch changes after the tests pass, using a signed-in Codex CLI or a review receipt for the same tree. The configured Codex service receives the rubrics, changed paths and relevant staged text. Without a reviewed merge base, it receives the staged textual project. The CLI uses an empty working directory with shell and web search disabled. Application credentials stay outside the review process.

GitHub Actions runs the executable suite on pull requests, pushes to `main`, and through **Run workflow**, without a model login. Use `npm test` for the full suite in your checkout or `npm run review:pr -- --checks-only` to test the exact index. Each skill's metadata identifies the evidence it requires. A missing, skipped or failed required test fails the suite. The suite uses Docker and the npm registry with local doubles for GitHub and model responses. [Workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)

Run `npm run lint:complexity` to report functions above complexity 20 or 120 lines, signatures with more than five parameters, and nesting beyond three blocks. GitHub Actions reports these findings as warnings during the initial cleanup.

## Review in the current session

1. Run `npm run review:pr -- --list` to obtain the Git tree ID and skill names. Inspect the branch diff from its merge base and include any staged edits. Use `git show :path` when a staged file also has unstaged changes.
2. Open each listed SKILL.md in turn. Follow its questions through affected code and tests. Identify a concrete reference for each verdict. Restage any fixes and use the resulting tree ID.
3. Run `npm run review:pr -- --checks-only` for executable evidence.
4. Record a JSON array of findings. Each entry contains `skill`, `verdict` and `evidence`. Use `pass` for a satisfied requirement. Resolve code findings before opening the PR.
5. Run `npm run review:pr -- --record TREE_ID /path/to/findings.json` to save the review receipt. A change to the index produces a new tree ID and requires a fresh review.

Example entry for one requirement:

```json
{"skill":"review-ddd","verdict":"pass","evidence":"The staged domain transition rejects publication without a verified artifact. The lifecycle test invokes the policy without Nest or SQLite."}
```

The export uses a temporary Git index. Dependencies, builds, transient fixtures and databases stay outside the working tree. [Git checkout-index](https://git-scm.com/docs/git-checkout-index)
