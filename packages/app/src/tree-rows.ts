import type { TreeNode } from "@rocky/client"

/** One visible line of the file tree. */
export type TreeRow = {
  /** Unique in the tree: a home row's path, or its place for a clone. */
  id: string
  node: TreeNode
  /** Depth, from 1. */
  level: number
  parentId?: string
  /** The folder this row is listed in ("" is the vault root). */
  folder: string
  /** Whether something is listed under it; an empty folder has nothing. */
  hasChildren: boolean
  /** Whether it can be opened and closed. */
  expandable: boolean
  expanded: boolean
  /** Its place among its siblings, from 1, and how many there are. */
  position: number
  siblings: number
}

/**
 * The files a row stands for where files are dropped: a folder's note, or else
 * the files directly in it.
 */
export function carriedFiles(node: TreeNode): string[] {
  if (node.kind !== "folder") return [node.path]
  if (node.folderNote) return [node.folderNote]
  return node.children
    .filter(({ kind, clone }) => kind !== "folder" && !clone)
    .map(({ path }) => path)
}

/** The rows that the user opened (true) or closed; the others are as the
 * settings of their folder say, or else closed. */
export type OpenedRows = ReadonlyMap<string, boolean>

/** The folder holding `path` ("" for the vault root). */
export function parentFolder(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
}

/**
 * The tree's visible rows from top to bottom: `nodes` listed in the folder
 * `root`, without what `visible` leaves out or what sits in a closed row.
 */
export function treeRows(
  nodes: readonly TreeNode[],
  options: {
    root: string
    opened: OpenedRows | "all"
    visible: (node: TreeNode) => boolean
  },
): TreeRow[] {
  const rows: TreeRow[] = []
  function add(
    list: readonly TreeNode[],
    level: number,
    folder: string,
    parentId?: string,
  ) {
    const shown = list.filter(options.visible)
    shown.forEach((node, index) => {
      // A clone shares its path with its home, so its place names it.
      const id = node.clone ? `${parentId ?? ""}>${node.path}` : node.path
      const isFolder = node.kind === "folder"
      const hasChildren = node.children.some(options.visible)
      const expandable = isFolder || hasChildren
      const expanded =
        expandable &&
        (options.opened === "all" ||
          (options.opened.get(id) ?? node.open ?? false))
      rows.push({
        id,
        node,
        level,
        parentId,
        folder,
        hasChildren,
        expandable,
        expanded,
        position: index + 1,
        siblings: shown.length,
      })
      if (expanded)
        add(node.children, level + 1, isFolder ? node.path : folder, id)
    })
  }
  add(nodes, 1, options.root)
  return rows
}

/** The row `id` of `rows` and those under it, at any depth. */
export function rowsWithin(rows: readonly TreeRow[], id: string): TreeRow[] {
  const at = rows.findIndex((row) => row.id === id)
  const top = rows[at]
  if (!top) return []
  const end = rows.findIndex(
    (row, index) => index > at && row.level <= top.level,
  )
  return rows.slice(at, end === -1 ? undefined : end)
}

/** The row showing `path`, or the closest visible folder above it. */
export function rowShowing(
  rows: readonly TreeRow[],
  path: string,
): TreeRow | undefined {
  for (let at = path; at; at = parentFolder(at)) {
    const row = rows.find(
      (candidate) =>
        candidate.id === at ||
        (!candidate.node.clone && candidate.node.folderNote === at),
    )
    if (row) return row
  }
  return undefined
}

/** What a key does to the tree, from the focused row. */
export type TreeMove =
  | { type: "focus"; id: string }
  | { type: "open" | "close"; id: string }

/** The WAI-ARIA tree keys: arrows, Home and End. */
export function treeMove(
  rows: readonly TreeRow[],
  id: string,
  key: string,
): TreeMove | undefined {
  const at = rows.findIndex((row) => row.id === id)
  const row = rows[at]
  if (!row) return undefined
  const focus = (target: TreeRow | undefined): TreeMove | undefined =>
    target && target !== row ? { type: "focus", id: target.id } : undefined
  switch (key) {
    case "ArrowDown":
      return focus(rows[at + 1])
    case "ArrowUp":
      return focus(rows[at - 1])
    case "Home":
      return focus(rows[0])
    case "End":
      return focus(rows.at(-1))
    case "ArrowRight": {
      if (!row.expandable) return undefined
      if (!row.expanded) return { type: "open", id }
      const next = rows[at + 1]
      return next?.parentId === id ? focus(next) : undefined
    }
    case "ArrowLeft":
      if (row.expandable && row.expanded) return { type: "close", id }
      return focus(rows.find((candidate) => candidate.id === row.parentId))
    default:
      return undefined
  }
}

/**
 * The next row whose name or title starts with the letters typed, wrapping
 * around.
 * One letter, or the same one repeated, moves on to the next match; a longer
 * text may stay on the focused row.
 */
export function typeAhead(
  rows: readonly TreeRow[],
  id: string | undefined,
  typed: string,
): TreeRow | undefined {
  const text = typed.toLowerCase()
  const repeated = [...text].every((letter) => letter === text[0])
  const wanted = repeated ? text.slice(0, 1) : text
  const at = rows.findIndex((row) => row.id === id)
  const start = repeated ? at + 1 : Math.max(at, 0)
  return [...rows.slice(start), ...rows.slice(0, start)].find((row) =>
    [row.node.name, row.node.title].some((name) =>
      name?.toLowerCase().startsWith(wanted),
    ),
  )
}

/** Whether dropping an entry in a folder moves it, or why it cannot. */
export type DropVerdict = "move" | "itself" | "current"

export function dropVerdict(path: string, folder: string): DropVerdict {
  if (folder === path || folder.startsWith(`${path}/`)) return "itself"
  return parentFolder(path) === folder ? "current" : "move"
}

/** The folder a drop on `row` goes to: itself, or the one it is listed in. */
export function dropFolder(row: TreeRow): string {
  return row.node.kind === "folder" ? row.node.path : row.folder
}

const SCROLL_EDGE = 36
const SCROLL_STEP = 10

/**
 * How far a drag at `y` scrolls a list spanning `top` to `bottom` in one
 * frame: nothing in the middle, faster the closer it is to an end.
 */
export function dragScrollStep(y: number, top: number, bottom: number): number {
  const edge = Math.min(SCROLL_EDGE, (bottom - top) / 4)
  if (edge <= 0) return 0
  const depth = (distance: number) =>
    Math.ceil(SCROLL_STEP * Math.min(1, (edge - distance) / edge))
  if (y - top < edge) return -depth(y - top)
  if (bottom - y < edge) return depth(bottom - y)
  return 0
}

/** The ids in `opened` after the entry at `from` became `to`. */
export function movedIds(
  opened: OpenedRows,
  from: string,
  to: string,
): OpenedRows {
  return new Map(
    [...opened].map(([id, open]) => [
      id === from || id.startsWith(`${from}/`)
        ? `${to}${id.slice(from.length)}`
        : id,
      open,
    ]),
  )
}
