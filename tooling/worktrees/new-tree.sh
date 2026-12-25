#!/usr/bin/env bash
# new-tree.sh <slug>: a worktree in .claude/worktrees/<slug> on the new branch
# agent/<slug>, from the branch the main checkout is on, with node_modules and a
# copy of the wasm builds.
set -euo pipefail
slug=${1:?usage: new-tree.sh <slug>}
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
tree=$main/.claude/worktrees/$slug
base=$(git -C "$main" branch --show-current)
case $base in
"" | main)
  echo "the main checkout is on '${base:-no branch}'; switch it to the branch the work is for" >&2
  exit 1
  ;;
esac

exec 9>/tmp/rocky-tree.lock
flock 9
git -C "$main" worktree add -b "agent/$slug" "$tree" "$base"
# merge-tree.sh merges back into this branch only.
git -C "$main" config "branch.agent/$slug.rockybase" "$base"

for package in engine client; do
  if [ -d "$main/packages/$package/wasm" ]; then
    cp -r "$main/packages/$package/wasm" "$tree/packages/$package/wasm"
  fi
done

cd "$tree"
store=$main/node_modules/.pnpm-store
[ -d "$store" ] && set -- --store-dir "$store" || set --
CI=1 pnpm install --frozen-lockfile --prefer-offline "$@"
echo "READY $tree, on agent/$slug from $base"
