import type { FolderLink, TreeNode } from "@rocky/client"

/** Where a line of the file tree is. */
type Place = {
  /** Unique in the tree: a home row's path, or its place for a link and for a
   * clone and what is in one. */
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
  /** It is open, and there is too much in clones to show what it lists. */
  cutShort?: boolean
}

/** Whether `row` is the one where its file or folder lives, and not a clone or
 * in one. */
export const isAtHome = ({ id, node }: TreeRow): boolean => id === node?.path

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

/** How deep folders are shown inside each other as clones, and how much of what
 * is in clones is shown in all: a few that show each other would be millions of
 * rows. The core has the same for the clones under notes (`tree.rs`). */
const CLONES_DEEP = 32
const CLONES_SHOWN = 20_000

/** What is the same for a whole list of lines. */
type Listing = {
  visible: Visible
  /** The folder at a path, with what is in it. */
  home: (path: string) => TreeNode | undefined
  /** How much of what is in clones can still be shown. */
  room: number
}

/** Where something is listed. */
type Within = {
  /** The folders it is in, there. One of these is not shown again. */
  folders: ReadonlySet<string>
  /** How many of them are clones. */
  clones: number
}

type Listed = {
  folder: string
  /** Its path, or for what has none its place in the folder. */
  key: string
  within: Within
  /** The clone it is in, whose contents are in the place of its row. */
  via?: string
} & ({ node: TreeNode } | { link: FolderLink } | { separator: string })

const inside = (within: Within, folder: TreeNode): Within => ({
  folders: new Set(within.folders).add(folder.path),
  clones: within.clones + (folder.clone ? 1 : 0),
})

const isFolderClone = (node: TreeNode) =>
  node.clone === true && node.kind === "folder"

/** What `node` lists: a folder's clone what is in the folder. */
const contentsOf = (node: TreeNode, { home }: Listing): Lister =>
  (isFolderClone(node) ? home(node.path) : undefined) ?? node

const isShown = (node: TreeNode, within: Within, { visible }: Listing) =>
  visible(node) &&
  !(node.kind === "folder" && within.folders.has(node.path)) &&
  !(isFolderClone(node) && within.clones >= CLONES_DEEP)

/** What `lister`, the folder at `folder`, lists that is visible, with what is in
 * a folder in the place of one that shows its contents there. */
function listedIn(
  lister: Lister,
  folder: string,
  within: Within,
  listing: Listing,
): Listed[] {
  const listed: Listed[] = []
  const extras = lister.extras ?? []
  let next = 0
  function addExtras(at: number) {
    for (; next < extras.length; next++) {
      const extra = extras[next]
      if (!extra || extra.at > at) return
      const key = `${folder}>extra ${next}`
      if ("link" in extra) listed.push({ folder, link: extra, key, within })
      else listed.push({ folder, separator: extra.separator, key, within })
    }
  }
  lister.children.forEach((node, at) => {
    addExtras(at)
    if (!isShown(node, within, listing)) return
    const own = { folder, node, key: node.path, within }
    if (!node.inline || (node.clone && listing.room <= 0)) {
      listed.push(own)
      return
    }
    // Before what is in it, which can be as many again.
    if (node.clone) listing.room--
    const there = inside(within, node)
    const contents = listedIn(
      contentsOf(node, listing),
      node.path,
      there,
      listing,
    )
    // Without a row of the folder to open its note, that has one itself.
    const note = noteOf(node)
    if (note && listing.visible(note))
      contents.unshift({
        folder: node.path,
        node: note,
        key: note.path,
        within: there,
      })
    if (!node.clone) {
      for (const one of contents) listed.push(one)
      return
    }
    listing.room -= contents.length
    if (listing.room < 0) {
      listed.push(own)
      return
    }
    for (const one of contents)
      listed.push({
        ...one,
        via: one.via === undefined ? node.path : `${node.path}>${one.via}`,
      })
  })
  addExtras(lister.children.length)
  return listed
}

/** The folder note of `folder`, as a note like any other in it. */
export function noteOf(folder: TreeNode): TreeNode | undefined {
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

/** Whether `lister` lists any item, without making the list. `looked` are the
 * folders whose contents were looked at in the place of their row. */
const listsAny = (
  lister: Lister,
  within: Within,
  listing: Listing,
  looked = new Set<string>(),
): boolean =>
  lister.extras?.some((extra) => "link" in extra) ||
  lister.children.some((node) => {
    if (!isShown(node, within, listing)) return false
    if (!node.inline || node.folderNote !== undefined) return true
    if (looked.has(node.path)) return false
    looked.add(node.path)
    const contents = contentsOf(node, listing)
    return listsAny(contents, inside(within, node), listing, looked)
  })

/**
 * The tree's visible lines from top to bottom: what `top`, the folder `root`,
 * lists, without what `visible` leaves out or what sits in a closed row. A
 * folder's clone lists what `home` has at its path, and never a folder that it
 * is in there.
 */
export function treeLines(
  top: Lister,
  options: {
    root: string
    opened: OpenedRows | "all"
    visible: Visible
    home?: Listing["home"]
  },
): TreeLine[] {
  const { root, opened, visible, home = () => undefined } = options
  const listing: Listing = { visible, home, room: CLONES_SHOWN }
  const lines: TreeLine[] = []
  function add(
    listed: readonly Listed[],
    level: number,
    /** Whether they are not at their home. */
    away: boolean,
    parentId?: string,
  ) {
    const siblings = listed.filter((one) => !("separator" in one)).length
    let position = 0
    for (const one of listed) {
      const { folder, key, within, via } = one
      // What is shown twice has one path, so its place names it where it is not
      // at home.
      const isAway = away || via !== undefined
      const isClone = "node" in one && one.node.clone === true
      const id =
        isAway || isClone
          ? [parentId ?? "", ...(via === undefined ? [] : [via]), key].join(">")
          : key
      if ("separator" in one) {
        lines.push({ id, folder, separator: one.separator, level })
        continue
      }
      position++
      const place = { id, level, parentId, folder, position, siblings }
      if ("link" in one) {
        lines.push({
          ...place,
          link: one.link,
          hasChildren: false,
          expandable: false,
          expanded: false,
        })
        continue
      }
      const { node } = one
      const isFolder = node.kind === "folder"
      const contents = contentsOf(node, listing)
      const under = isFolder ? inside(within, node) : within
      const hasChildren = listsAny(contents, under, listing)
      const expandable = isFolder || hasChildren
      const isOpen =
        expandable &&
        (opened === "all" || (opened.get(id) ?? node.open ?? false))
      const listedThere = isOpen
        ? listedIn(contents, isFolder ? node.path : folder, under, listing)
        : undefined
      const isAwayThere = isAway || isFolderClone(node)
      const cutShort =
        isAwayThere &&
        listedThere !== undefined &&
        listedThere.length > listing.room
      if (isAwayThere && listedThere && !cutShort)
        listing.room -= listedThere.length
      const expanded = listedThere !== undefined && !cutShort
      lines.push({
        ...place,
        node,
        hasChildren,
        expandable,
        expanded,
        ...(cutShort && { cutShort }),
      })
      if (expanded) add(listedThere, level + 1, isAwayThere, id)
    }
  }
  const around = new Set<string>()
  for (let at = root; at; at = parentFolder(at)) around.add(at)
  const within = { folders: around, clones: 0 }
  add(listedIn(top, root, within, listing), 1, false)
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
        (candidate.node?.folderNote === at && isAtHome(candidate)),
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
  const moved = (id: string) =>
    id === from || id.startsWith(`${from}/`)
      ? `${to}${id.slice(from.length)}`
      : id
  return new Map(
    [...opened].map(([id, open]) => {
      const whole = moved(id)
      // What is in a clone is named by all the rows it is in.
      const now = whole === id ? id.split(">").map(moved).join(">") : whole
      return [now, open]
    }),
  )
}
