# AGENTS.md

**Before writing or reviewing code, read `CODING_STANDARDS.md`**: the few rules behind most of Rocky's repeated bugs.

## Agent skills

- Naming a domain concept, or making a design decision: `docs/agents/domain.md` (how to use `CONTEXT.md` and `docs/adr/`).
- Reading or writing issues and specs, which are GitHub issues: `docs/agents/issue-tracker.md`.
- Triage labels: `docs/agents/triage-labels.md`.
- Running several agents at once, or working in a `.claude/worktrees/` tree: `docs/agents/parallel-work.md`.

## Checks

All of these pass before a PR; CI runs them too. Run `pnpm build` first: it makes the gitignored wasm that the typecheck and tests need.

- `pnpm lint`, `pnpm format:check` (`pnpm format` fixes), `pnpm typecheck`, `pnpm test`
- `pnpm e2e [spec files]`: builds, runs the two Playwright suites and prints only failures. `@rocky/server` runs most of the `@rocky/web` specs again after signing in, so a changed web spec or helper has to pass in both.
- `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`
- After changing `crates/rocky-core`: `cargo test -p rocky-core --target wasm32-unknown-unknown`

`docs/agents/builds.md` has the setup when a tool or system library is missing, how to run part of the server suite, and the desktop and Android builds with their launch tests.

## Commits

`type(scope): summary` (types in `CONTRIBUTING.md`), as the user and not the sandbox's `agent`, without `Co-Authored-By`; a git hook checks all three. Never add `Signed-off-by`: it is a person's legal statement.

Versions are pinned exactly; an upgrade is its own commit.
