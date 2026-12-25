# Parallel work

How several agents work on Rocky at once, each in its own worktree. The orchestrator
starts them and gives each one problem; it points them at this file and at `AGENTS.md`.

## The orchestrator

1. `gh run list --branch <branch> --limit 3`, for the branch the work is for. A red run
   goes to the top of the queue: agents that build on it can't tell their failures from
   the ones already there.
2. Give each problem a slug and a port, and run `tooling/worktrees/new-tree.sh <slug>` for
   it. The tree starts from the branch the main checkout is on, and is merged back there.
3. Keep what is in progress, known but not fixed, or waiting for the user in
   `.claude/worktrees/_shared/QUEUE.md`, which git ignores. Rules go in this file, so that
   they are reviewed and stay true.
4. Done when every tree is merged and removed, or is in the queue with the reason.

## Each agent

1. **Reproduce** the problem with a failing test. If it does not reproduce, report the
   evidence and stop.
2. **Fix** that problem only, committing often: a usage limit can stop you without
   warning. Report other bugs you see, marked reproduced or not. Update the ADRs and
   `CONTEXT.md` when a decision changes.
3. **Review** your changes since the base branch with the `code-review` skill at `medium`,
   and fix what it finds.
4. **Check**: `git merge <base branch>`, keep both sides' behaviour in a conflict,
   `pnpm install` if the lockfile changed, then the checks in `AGENTS.md`, with the
   Playwright files your change affects in both browsers. The Rust checks can be left out
   when no Rust changed.
5. **Read the results**, and only then, in a separate call, run
   `tooling/worktrees/merge-tree.sh <slug> "<one-line summary>"`. A failure you can't
   explain blocks the merge. On `RETRY`, go back to step 4.
6. **Clean up**: `git worktree remove <tree>` (`--force` only when nothing but ignored files
   is left), then `git branch -d agent/<slug>`, from the main checkout.
7. **Report**, in under 200 words: cause, fix, test results with numbers, what was skipped,
   other bugs seen.

## Building and testing in a tree

- `export ROCKY_CLIENT_WASM_PREBUILT=1 ROCKY_ENGINE_WASM_PREBUILT=1`, always: the copied
  wasm is used while it matches the Rust sources, and built again when it does not. Leave
  `CARGO_TARGET_DIR` unset.
- Playwright tests the built app, so build after each change:
  `pnpm --filter @rocky/excalidraw-frame --filter @rocky/spreadsheet-frame build`, then
  `pnpm --filter @rocky/web build`.
- Web suite: `ROCKY_E2E_PORT=<port> pnpm --filter @rocky/web exec playwright test
  --project=<chromium|firefox> --workers=3 <files>`. The server suite is in
  `docs/agents/builds.md`; give it your own `ROCKY_SERVER_E2E_PORT`.
- The machine is shared: at most two heavy jobs at once, one Playwright run at a time in a
  tree, `CARGO_BUILD_JOBS=8`. Run independent checks side by side within that.
- A 5 s timeout can come from the load: run that test alone before judging it. Tests tagged
  `@network` fail where a firewall blocks the package registry.

## Limits

- Work only in your own tree, by absolute path; the main checkout, other worktrees and other
  branches belong to someone else. `git worktree prune` can break theirs.
- Stop only processes you started, by PID. The git stash is shared between trees: use a
  commit instead.
- Pushing, pull requests and issues are the user's decision.
- `fixtures/Vault`, where it exists, is private: read only, and its text and file names stay
  out of tests, commits and reports. Tests use invented content.
- A test keeps its meaning: fix the cause instead of adding a retry, a sleep or a longer
  timeout.
