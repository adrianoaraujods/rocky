import type { FolderLink, TreeNode } from "@rocky/client"

/** Where a line of the file tree is. */
type Place = {
  /** Unique in the tree: a home row's path, or its place for a clone or link. */
  id: string
  /** Depth, from 1. */
  level: number
  /** The folder this row is listed in ("" is the vault root). */
  folder: string
}

/** What the arrow keys go to, and screen readers count. */
type Item = Place & {
  parentId?: string
  /** Its place among its siblings, from 1, and how many there are. */
  position: number
  siblings: number
}

/** The line of a file or folder. */
export type EntryRow = Item & {
  node: TreeNode
  link?: undefined
  /** Whether something is listed under it; an empty folder has nothing. */
  hasChildren: boolean
  /** Whether it can be opened and closed. */
  expandable: boolean
  expanded: boolean
}

/** The line of a link to a web page. */
export type LinkRow = Item & {
  link: FolderLink
  node?: undefined
  hasChildren: false
  expandable: false
  expanded: false
}

/** One visible item of the file tree. */
export type TreeRow = EntryRow | LinkRow

/** A separator, which is no item: only the eye sees it. */
export type SeparatorLine = Place & { separator: string }

/** One visible line of the file tree. */
export type TreeLine = TreeRow | SeparatorLine

export const isSeparator = (line: TreeLine): line is SeparatorLine =>
  "separator" in line

/** What a link is shown as without a title: its address, but for the scheme. */
export const linkTitle = ({ link, title }: FolderLink): string =>
  title ?? link.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")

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

/** What lists files: a folder, or the top of the tree. */
type Lister = Pick<TreeNode, "children" | "extras">

type Visible = (node: TreeNode) => boolean

type Listed = { folder: string } & (
  | { node: TreeNode }
  | { link: FolderLink; id: string }
  | { separator: string; id: string }
)

/** What `lister`, the folder at `folder`, lists that is visible, with what is in
 * a folder in the place of one that shows its contents there. */
function listedIn(lister: Lister, folder: string, visible: Visible): Listed[] {
  const listed: Listed[] = []
  const extras = lister.extras ?? []
  let next = 0
  function addExtras(at: number) {
    for (; next < extras.length; next++) {
      const extra = extras[next]
      if (!extra || extra.at > at) return
      const id = `${folder}>extra ${next}`
      if ("link" in extra) listed.push({ folder, link: extra, id })
      else listed.push({ folder, separator: extra.separator, id })
    }
  }
  lister.children.forEach((node, at) => {
    addExtras(at)
    if (!visible(node)) return
    if (!node.inline) {
      listed.push({ folder, node })
      return
    }
    // Without a row of the folder to open its note, that has one itself.
    const note = noteOf(node)
    if (note && visible(note)) listed.push({ folder: node.path, node: note })
    for (const inside of listedIn(node, node.path, visible)) listed.push(inside)
  })
  addExtras(lister.children.length)
  return listed
}

/** The folder note of `folder`, as a note like any other in it. */
function noteOf(folder: TreeNode): TreeNode | undefined {
  const path = folder.folderNote
  return path === undefined
    ? undefined
    : {
        name: path.slice(path.lastIndexOf("/") + 1),
        path,
        kind: "note",
        icon: folder.folderNoteIcon,
        children: [],
      }
}

/** Whether `lister` lists any item, without making the list. */
const listsAny = (lister: Lister, visible: Visible): boolean =>
  lister.extras?.some((extra) => "link" in extra) ||
  lister.children.some(
    (node) =>
      visible(node) &&
      (!node.inline ||
        node.folderNote !== undefined ||
        listsAny(node, visible)),
  )

/**
 * The tree's visible lines from top to bottom: what `top`, the folder `root`,
 * lists, without what `visible` leaves out or what sits in a closed row.
 */
export function treeLines(
  top: Lister,
  options: {
    root: string
    opened: OpenedRows | "all"
    visible: Visible
  },
): TreeLine[] {
  const { opened, visible } = options
  const lines: TreeLine[] = []
  function add(
    lister: Lister,
    level: number,
    folder: string,
    parentId?: string,
  ) {
    const listed = listedIn(lister, folder, visible)
    const siblings = listed.filter((one) => !("separator" in one)).length
    let position = 0
    for (const one of listed) {
      if ("separator" in one) {
        lines.push({ ...one, level })
        continue
      }
      position++
      const place = { level, parentId, folder: one.folder, position, siblings }
      if ("link" in one) {
        lines.push({
          ...place,
          id: one.id,
          link: one.link,
          hasChildren: false,
          expandable: false,
          expanded: false,
        })
        continue
      }
      const { node } = one
      // A clone shares its path with its home, so its place names it.
      const id = node.clone ? `${parentId ?? ""}>${node.path}` : node.path
      const isFolder = node.kind === "folder"
      const hasChildren = listsAny(node, visible)
      const expandable = isFolder || hasChildren
      const expanded =
        expandable &&
        (opened === "all" || (opened.get(id) ?? node.open ?? false))
      lines.push({ ...place, id, node, hasChildren, expandable, expanded })
      if (expanded) add(node, level + 1, isFolder ? node.path : one.folder, id)
    }
  }
  add(top, 1, options.root)
  return lines
}

/** The items among `lines`. */
export const rowsOf = (lines: readonly TreeLine[]): TreeRow[] =>
  lines.filter((line): line is TreeRow => !isSeparator(line))

/** The folder with a row, or else `root`, that shows what is in `folder`: one
 * whose contents are in the place of its row is in another. */
export function folderShowing(
  rows: readonly TreeRow[],
  folder: string,
  root: string,
): string {
  let at = folder
  while (at && at !== root && !rows.some((row) => row.id === at))
    at = parentFolder(at)
  return at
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
        (candidate.node?.folderNote === at && !candidate.node.clone),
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
 * The next row whose name, or the one it is shown with, starts with the letters typed, wrapping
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
    (row.node
      ? [row.node.name, row.node.title, row.node.showAs]
      : [linkTitle(row.link)]
    ).some((name) => name?.toLowerCase().startsWith(wanted)),
  )
}

/** Whether dropping an entry in a folder moves it, or why it cannot. */
export type DropVerdict = "move" | "itself" | "current"

export function dropVerdict(path: string, folder: string): DropVerdict {
  if (folder === path || folder.startsWith(`${path}/`)) return "itself"
  return parentFolder(path) === folder ? "current" : "move"
}

/** The folder a drop on `row` goes to: itself, or the one it is listed in. */
export function dropFolder(row: TreeRow | SeparatorLine): string {
  if ("node" in row && row.node?.kind === "folder") return row.node.path
  return row.folder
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
