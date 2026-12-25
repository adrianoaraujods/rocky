#!/usr/bin/env bash
# merge-tree.sh <slug> "<summary>": merges agent/<slug> into the branch new-tree.sh
# made it from, in the main checkout, one merge at a time. Exits with 2 (RETRY)
# when that branch has moved on.
set -euo pipefail
slug=${1:?usage: merge-tree.sh <slug> \"<summary>\"}
summary=${2:?a one-line summary is needed}
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
tree=$main/.claude/worktrees/$slug
branch=agent/$slug
stop() {
  echo "$1" >&2
  exit "${2:-1}"
}

exec 9>/tmp/rocky-merge.lock
flock 9
base=$(git -C "$main" config "branch.$branch.rockybase") ||
  stop "$branch was not made by new-tree.sh; stop and report"
[ "$(git -C "$main" branch --show-current)" = "$base" ] ||
  stop "the main checkout is not on $base; stop and report"
# The commit hook refuses these too, but only once the merge is under way.
case $(git -C "$main" var GIT_AUTHOR_IDENT) in
agent\ *) stop "the git identity is 'agent'; stop and report" ;;
esac
[ -z "$(git -C "$tree" status --porcelain)" ] ||
  stop "the worktree has uncommitted changes"
git -C "$main" merge-base --is-ancestor "$base" "$branch" ||
  stop "RETRY: run 'git merge $base' in the worktree, test again, then call this again" 2
(cd "$tree" && sh .githooks/check-range "$base" "$branch") ||
  stop "a commit breaks the commit rules"

git -C "$main" merge --no-ff -m "Merge $branch: $summary" "$branch"

# Hand over a wasm build made from the merged Rust sources.
for pair in engine:rocky-engine client:rocky-wasm; do
  wasm=packages/${pair%%:*}/wasm
  hash=$(node "$main/tooling/wasm/sources.mjs" "${pair#*:}")
  [ "$(cat "$main/$wasm/sources.sha256" 2>/dev/null)" = "$hash" ] && continue
  if [ "$(cat "$tree/$wasm/sources.sha256" 2>/dev/null)" = "$hash" ]; then
    mkdir -p "$main/$wasm"
    cp "$tree/$wasm"/* "$main/$wasm/"
    echo "copied $wasm to the main checkout"
  else
    echo "$wasm in the main checkout is out of date: run 'pnpm build' there"
  fi
done
echo "MERGED $branch into $base"
