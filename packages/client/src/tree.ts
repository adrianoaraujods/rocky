/**
 * The vault's tree, kept from one `Client.tree` to the next: the core only
 * sends the folders that changed since, as the whole tree of a large vault is
 * tens of megabytes. Every transport uses it.
 */
import type { TreeNode } from "./types.ts"

/**
 * A node as the core sends it: without the path of one that is where its name
 * says, in what lists it, without the kind of a file and without an empty
 * `children`. That is a third of what a large vault's tree takes otherwise.
 */
export type SentNode = Omit<TreeNode, "path" | "kind" | "children"> & {
  path?: string
  kind?: TreeNode["kind"]
  children?: SentNode[]
}

/** `TreeChanges` of `rocky-core`; keep the two in step. */
export type TreeChanges = {
  /** Names the tree as it is now, to ask for what changes after it. */
  revision: string
  /** All of it, when there is nothing to start from or most of it changed. */
  whole?: SentNode
  /**
   * The folders that list something else than before, outer ones first. The
   * folders in them come without what those list: it is as it was, or they are
   * here themselves.
   */
  folders: SentNode[]
}

/** Puts back in `node` what it was sent without; `lister` lists it. */
function filled(node: SentNode, lister = ""): TreeNode {
  node.path ??= lister ? `${lister}/${node.name}` : node.name
  node.kind ??= "file"
  node.children ??= []
  for (const child of node.children) filled(child, node.path)
  return node as TreeNode
}

/** Gives the tree as it is now, going by what `ask` says changed in it. */
export function treeReader(
  ask: (since?: string) => Promise<TreeChanges>,
): () => Promise<TreeNode> {
  let known: { revision: string; tree: TreeNode } | undefined
  let reading: Promise<unknown> = Promise.resolve()
  /** One that has yet to ask, so whoever else wants the tree can have it too. */
  let next: Promise<TreeNode> | undefined

  async function read(): Promise<TreeNode> {
    let changes = await ask(known?.revision)
    let tree = changes.whole
      ? filled(changes.whole)
      : known &&
        changed(
          known.tree,
          changes.folders.map((folder) => filled(folder)),
        )
    if (!tree) {
      // Not the tree that these changes are for.
      changes = await ask()
      tree = changes.whole && filled(changes.whole)
    }
    if (!tree) throw new Error("The vault did not give its files")
    known = { revision: changes.revision, tree }
    return tree
  }

  return () => {
    // One after the other: each starts from the tree of the one before.
    next ??= reading.then(() => {
      next = undefined
      return read()
    })
    reading = next.catch(() => {})
    return next
  }
}

/**
 * `tree` with what `folders` say. What did not change is the same object as
 * before. Undefined when it has no place for one of them.
 */
export function changed(
  tree: TreeNode,
  folders: readonly TreeNode[],
): TreeNode | undefined {
  if (folders.length === 0) return tree
  const sent = new Map(folders.map((folder) => [folder.path, folder]))
  /** The folders that hold one of them, at any depth, and they themselves. */
  const above = new Set([""])
  for (const { path } of folders)
    for (let at = path; at && !above.has(at); at = holder(at)) above.add(at)

  function take(known: TreeNode): TreeNode {
    if (!above.has(known.path)) return known
    const now = sent.get(known.path)
    sent.delete(known.path)
    let children = known.children
    if (now) {
      const inside = new Map(
        known.children.flatMap((child) =>
          isHome(child) ? [[child.path, child]] : [],
        ),
      )
      children = now.children.map((child) => {
        const before = isHome(child) ? inside.get(child.path) : undefined
        if (!before) return child
        return OF_ITSELF.every((key) => before[key] === child[key])
          ? before
          : { ...child, extras: before.extras, children: before.children }
      })
    }
    return {
      ...known,
      ...(now && { extras: now.extras }),
      children: children.map((child) => (isHome(child) ? take(child) : child)),
    }
  }
  const taken = take(tree)
  return sent.size === 0 ? taken : undefined
}

/** Whether `node` is a folder with what is in it: a clone comes without. */
const isHome = (node: TreeNode) => node.kind === "folder" && !node.clone

/** What is said of a folder, besides its name, which is its path's, and what it
 * lists. */
const OF_ITSELF = [
  "title",
  "icon",
  "open",
  "folderNote",
  "folderNoteChosen",
  "folderNoteIcon",
  "showAs",
  "inline",
] as const satisfies readonly (keyof TreeNode)[]

function holder(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf("/"), 0))
}
