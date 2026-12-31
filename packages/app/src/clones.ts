import type { TreeNode } from "@rocky/client"

import { parentFolder } from "./tree-rows.ts"

/** A file or folder at `path` that `folder` shows too. */
type Position = { folder: string; path: string }

function positionsIn(tree: TreeNode): Position[] {
  const positions: Position[] = []
  function walk(node: TreeNode) {
    if (node.clone || node.kind !== "folder") return
    for (const child of node.children)
      if (child.clone) positions.push({ folder: node.path, path: child.path })
      else walk(child)
  }
  walk(tree)
  return positions
}

const isIn = (path: string, folder: string) =>
  path === folder || path.startsWith(`${folder}/`)

/**
 * Tells of a folder or note whether what is at `path` can be shown there too: not
 * where it is already, and not in what it shows itself, in it or through clones
 * at any depth. A folder there would show inside itself, which the core refuses
 * (`Vault::add_clone`).
 */
export function placesFor(
  tree: TreeNode | undefined,
  path: string | undefined,
): (place: string) => boolean {
  if (!tree || path === undefined) return () => false
  const positions = positionsIn(tree)
  const there = new Set([parentFolder(path)])
  for (const position of positions)
    if (position.path === path) there.add(position.folder)
  // A set goes on over what is added to it meanwhile.
  const shown = new Set([path])
  for (const at of shown)
    for (const position of positions)
      if (isIn(position.folder, at)) shown.add(position.path)
  return (place) =>
    !there.has(place) && ![...shown].some((at) => isIn(place, at))
}

/** What shows the folder `place`: the folders it is in, and those that show one
 * of these through clones at any depth. */
export function showing(tree: TreeNode, place: string): ReadonlySet<string> {
  const positions = positionsIn(tree)
  const folders = new Set<string>()
  function add(folder: string) {
    for (let at = folder; at; at = parentFolder(at)) folders.add(at)
  }
  add(place)
  for (const at of folders)
    for (const { folder, path } of positions) if (path === at) add(folder)
  return folders
}
