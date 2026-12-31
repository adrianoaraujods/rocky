import type { TreeNode } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSections,
} from "@rocky/ui/components/context-menu"
import { Input } from "@rocky/ui/components/input"
import { cn } from "@rocky/ui/lib/utils"
import {
  ArrowDownUpIcon,
  BanIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  BookMarkedIcon,
  FileTextIcon,
  FolderCogIcon,
  FolderIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderRootIcon,
  GlobeIcon,
  PencilIcon,
  SmilePlusIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UnlinkIcon,
} from "lucide-react"
import {
  type CSSProperties,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"

import {
  ChangeIconItem,
  CopyPathItem,
  MakeCopyItem,
  MoveToItem,
  ShowAlsoInItem,
  useOpenItems,
  useSystemItems,
} from "./file-menu.tsx"
import {
  NewFileIcon,
  NewFileItems,
  placeOf,
  TemplateItem,
} from "./new-file-menu.tsx"
import type { NewFileType } from "./new-files.ts"
import { IconOf, NoteIcon, useIconOf } from "./note-icons.tsx"
import { stemOf } from "./paths.ts"
import {
  dropFolder,
  type EntryRow,
  folderShowing,
  isAtHome,
  isSeparator,
  type LinkRow,
  linkTitle,
  rowShowing,
  rowsOf,
  type SeparatorLine,
  type TreeLine,
  treeMove,
  type TreeRow,
  typeAhead,
} from "./tree-rows.ts"
import { asksNewTab, opensOnClick } from "./new-tab-click.ts"
import { ROW_REM, useRowWindow } from "./use-row-window.ts"
import { type TreeDrop, useTreeDrag } from "./use-tree-drag.ts"
import {
  displayName,
  displayNameOf,
  type Draft,
  newDraft,
  titleOf,
} from "./use-vault-sidebar.ts"
import { pressedShortcut, sameShortcut } from "./shortcut-keys.ts"
import { useTreeKey } from "./use-shortcuts.ts"

/** Letters typed closer together than this look for one name. */
const TYPE_AHEAD_MS = 600

/** An entry the tree goes to: made, renamed or moved, or asked for. */
export type TreeTarget = {
  /** "" is the top of the tree. */
  path: string
  /** Takes the focus from wherever it is, as the user asked for the entry. */
  focus?: boolean
}

export type TreeViewProps = {
  /** The visible lines, from top to bottom (see `treeLines`). */
  lines: readonly TreeLine[]
  /** The folder the tree lists ("" is the vault root). */
  root: string
  onToggle: (id: string, open: boolean) => void
  /** Closes an open row, or opens a closed one, with everything under it. */
  onToggleAll: (row: TreeRow) => void
  /** The types of file a folder's menu can make. */
  fileTypes: readonly NewFileType[]
  /** The user went to a row in this folder, or to the space below the rows. */
  onSelectFolder: (folder: string) => void
  /** What is open in the focused tab, marked in the tree. */
  activePath?: string
  /** The entry to go to. */
  target?: TreeTarget
  draft: Draft | undefined
  /** Applies the name typed for a draft; a rejection is shown at the field. */
  onSubmit: (draft: Draft, name: string) => Promise<void>
  onDraft: (draft: Draft | undefined) => void
  /** Roots this file-tree instance at a folder. */
  onRootChange?: (root: string) => void
  /** Opens a note, or a folder's folder note; `newTab` in a tab that stays. */
  onOpenNote: (node: TreeNode, newTab: boolean) => void
  /** Opens a non-note file in its plugin view or system application. */
  onOpenFile: (node: TreeNode, newTab: boolean) => void
  onTrash: (node: TreeNode) => void
  /** Copies the note or file at `path`, next to it. */
  onCopy: (path: string) => void
  /** Moves the entry at `path` into the folder `folder`. */
  onMove: (path: string, folder: string) => void
  /** Asks for the folder to move `node` to; the focus then goes to `opener`. */
  onMoveTo: (node: TreeNode, opener?: HTMLElement) => void
  /** The same for a folder or note to show it in too. */
  onShowAlsoIn: (node: TreeNode, opener?: HTMLElement) => void
  /** Asks for a template to make a file from in `folder`; the focus then goes to
   * `opener`. Without it none are offered. */
  onTemplate?: (folder: string, opener?: HTMLElement) => void
  /** Asks for the settings of `folder`; the focus then goes to `opener`. */
  onFolderSettings: (folder: string, opener?: HTMLElement) => void
  /** The same for the order of what is in `folder`. */
  onReorder: (folder: string, opener?: HTMLElement) => void
  /** Opens a web page; `system` asks for the system's browser. */
  onOpenLink: (url: string, system: boolean) => void
  /** The same as `onFolderSettings` for the icon of `folder`. */
  onFolderIcon: (folder: string, opener?: HTMLElement) => void
  /** Has the note at `path` be the folder note of its folder. */
  onFolderNote: (path: string) => void
  /** Shown instead of the rows when there are none. */
  empty: ReactNode
}

const rowOf = (rows: readonly TreeRow[], { path }: TreeTarget) =>
  path ? rowShowing(rows, path) : rows[0]

/** The vault's files and folders as a WAI-ARIA tree. */
export function TreeView(props: TreeViewProps) {
  const { lines, root, draft, activePath, target } = props
  const rows = useMemo(() => rowsOf(lines), [lines])
  const byId = useMemo(() => new Map<string, HTMLElement>(), [])
  // The row the arrow keys are on: the tree's one tab stop.
  const [currentAt, setCurrentAt] = useState<{ id: string; index: number }>()
  // The tree was not there yet when it was asked to take the focus.
  const [before] = useState(target?.focus ? undefined : target)
  const [reached, setReached] = useState(before)
  // The row it took the focus to: marked, as after a click the browser does
  // not show where the focus is.
  const [soughtId, setSoughtId] = useState<string>()
  if (target && target !== reached && !draft) {
    setReached(target)
    const row = rowOf(rows, target)
    if (row) setCurrentAt({ id: row.id, index: rows.indexOf(row) })
    setSoughtId(target.focus ? row?.id : undefined)
  }
  const active = activePath ? rowShowing(rows, activePath) : undefined
  const isActive = (row: TreeRow) =>
    activePath !== undefined &&
    (row.node?.path === activePath || row.node?.folderNote === activePath)
  // When its row is gone, the one that took its place.
  const current =
    rows.find((row) => row.id === currentAt?.id) ??
    (currentAt && rows[Math.min(currentAt.index, rows.length - 1)]) ??
    (active && isActive(active) ? active : undefined) ??
    rows[0]

  const rowAt = (from: EventTarget) => {
    const id =
      from instanceof Element
        ? from.closest<HTMLElement>("[data-row]")?.dataset.row
        : undefined
    return rows.find((row) => row.id === id)
  }
  /** The folder of what is at `from`: a row's, a separator's or the tree's. */
  const folderAt = (from: EventTarget) => {
    const row = rowAt(from)
    if (row) return dropFolder(row)
    const line = from instanceof Element && from.closest("[data-separator]")
    return line instanceof HTMLElement ? (line.dataset.folder ?? root) : root
  }
  const { dragging, drop, handlers } = useTreeDrag({
    folderAt,
    rowAt,
    onOpen: (id) => props.onToggle(id, true),
    onMove: props.onMove,
  })

  // A removed element drops the focus on the page's body. When the tree had
  // it, the tree keeps it: after a name field closes, or the focused row is
  // deleted or gets a new name. Focus elsewhere is never taken.
  const held = useRef(false)
  const followed = useRef(before)
  useLayoutEffect(() => {
    if (target?.focus && target !== followed.current && !draft) {
      followed.current = target
      const row = rowOf(rows, target)
      if (row) byId.get(row.id)?.focus()
      return
    }
    // Elsewhere already: a new note's editor, say. The tree stays out of it.
    if (document.activeElement !== document.body) {
      followed.current = target
      return
    }
    if (target !== followed.current) held.current = true
    followed.current = target
    if (held.current && !draft && current) byId.get(current.id)?.focus()
  })

  const typed = useRef({ text: "", at: 0 })
  /** Goes to a row for the user: new files go in its folder from now on. */
  function focusRow(id: string) {
    const to = rows.find((candidate) => candidate.id === id)
    if (to) props.onSelectFolder(dropFolder(to))
    if (!byId.has(id)) {
      // Scrolled away, so it is not drawn: the current row always is.
      const index = rows.findIndex((row) => row.id === id)
      if (index === -1) return
      flushSync(() => setCurrentAt({ id, index }))
    }
    byId.get(id)?.focus()
  }

  /** What Enter does on a row, and a click on one that is not a folder. */
  function activate(row: TreeRow, newTab: boolean) {
    if (row.link) return props.onOpenLink(row.link.link, newTab)
    if (row.node.kind === "file") return props.onOpenFile(row.node, newTab)
    if (row.node.kind === "folder" && !row.node.folderNote)
      return props.onToggle(row.id, !row.expanded)
    if (row.node.kind === "folder" && !row.expanded)
      props.onToggle(row.id, true)
    props.onOpenNote(row.node, newTab)
  }

  // Whether the pointer went down on a folder note's name. The row's buttons
  // can take that place before it goes up, and the click is then the row's.
  const [pressedName, setPressedName] = useState(false)

  // The menu of a row, or of the space below the rows.
  const [menu, setMenu] = useState<{
    rowId?: string
    /** The folder whose menu it is, without a row. */
    folder: string
    anchor: { x: number; y: number } | Element
  }>()
  const menuRow = rows.find((row) => row.id === menu?.rowId)
  // Its row is gone, and must not bring it back.
  if (menu?.rowId !== undefined && !menuRow) setMenu(undefined)
  // Where the focus goes as the menu closes: the row it was opened for, or
  // nowhere when a name field takes it.
  const menuReturn = useRef<string>(undefined)

  function openMenu(
    row: TreeRow | undefined,
    anchor: { x: number; y: number } | Element,
    folder = root,
  ) {
    menuReturn.current = row?.id
    setMenu({ rowId: row?.id, folder, anchor })
  }

  function onContextMenu(event: MouseEvent) {
    // From the menu itself, or the page behind it, which React bubbles here.
    if (!event.currentTarget.contains(event.target as Node)) {
      event.preventDefault()
      return
    }
    // A name field keeps the browser's own menu.
    if ((event.target as Element).closest("form")) return
    event.preventDefault()
    const row = rowAt(event.target)
    openMenu(
      row,
      // The keyboard's menu key has no pointer.
      row && event.clientX === 0 && event.clientY === 0
        ? (byId.get(row.id) ?? event.currentTarget)
        : { x: event.clientX, y: event.clientY },
      folderAt(event.target),
    )
  }

  const space = {
    onContextMenu,
    // A click below the rows goes to the folder they are listed in.
    onClick(event: MouseEvent) {
      if (event.target === event.currentTarget) props.onSelectFolder(root)
    },
  }

  function draftFromMenu(next: Draft) {
    menuReturn.current = undefined
    props.onDraft({
      ...next,
      at: menuRow?.id,
      opener: menuRow ? byId.get(menuRow.id) : undefined,
    })
  }

  /** Runs `ask`, whose dialog has the focus from here on, with what has it
   * after that. */
  function askFromMenu(ask: (opener?: HTMLElement) => void) {
    const opener = menuReturn.current && byId.get(menuReturn.current)
    menuReturn.current = undefined
    ask(opener || undefined)
  }

  const { key: renameKey } = useTreeKey("rename-file")
  const { key: deleteKey } = useTreeKey("delete-file")

  function onKeyDown(event: KeyboardEvent) {
    const element = event.target as HTMLElement
    const row = rowAt(element)
    if (!row || element.closest("form")) return
    const onRow = element === byId.get(row.id)
    const pressed = pressedShortcut(event.nativeEvent)
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey
    const move = plain ? treeMove(rows, row.id, event.key) : undefined
    const letter = plain && onRow && event.key.length === 1
    const continued =
      performance.now() - typed.current.at < TYPE_AHEAD_MS
        ? typed.current.text
        : ""
    // A link is no file: it is changed among the items of its folder.
    if (pressed && renameKey && sameShortcut(pressed, renameKey)) {
      if (row.node)
        props.onDraft({ action: "rename", node: row.node, row: row.id })
    } else if (pressed && deleteKey && sameShortcut(pressed, deleteKey)) {
      if (!event.repeat && row.node) props.onTrash(row.node)
    } else if (event.key === "F10" && event.shiftKey && plain)
      openMenu(row, byId.get(row.id) ?? element)
    else if (move?.type === "focus") focusRow(move.id)
    else if (move) props.onToggle(move.id, move.type === "open")
    // The folder around a top-level row is the tree itself.
    else if (event.key === "ArrowLeft" && plain) props.onSelectFolder(root)
    else if (event.key === "Escape" && !onRow) focusRow(row.id)
    else if (
      onRow &&
      (event.key === "Enter" || (event.key === " " && !continued))
    )
      activate(row, asksNewTab(event))
    else if (letter) {
      typed.current = { text: continued + event.key, at: performance.now() }
      const found = typeAhead(rows, row.id, typed.current.text)
      if (found) focusRow(found.id)
    } else if (
      !(plain && /^(Arrow(Up|Down|Left|Right)|Home|End)$/.test(event.key))
    )
      return
    // An arrow at an end of the tree must not scroll it either.
    event.preventDefault()
    event.stopPropagation()
  }

  // Rows take one unchanging object, so moving around the tree re-renders
  // only the rows that change.
  const latest = { ...props, focusRow, openMenu }
  const actions = useRef(latest)
  useLayoutEffect(() => {
    actions.current = latest
  })

  const field = (made: Draft, level: number) => (
    <NameField
      key={`${made.opening}:${made.action}:${"type" in made ? (made.type?.key ?? "") : ""}`}
      label={fieldLabel(made)}
      initial={
        made.action === "rename"
          ? made.node.kind === "file"
            ? stemOf(made.node.name)
            : displayName(made.node)
          : ""
      }
      level={level}
      icon={
        made.action === "rename" ? (
          <NodeIcon node={made.node} />
        ) : made.action === "folder" ? (
          <FolderIcon className="size-4 shrink-0" aria-hidden />
        ) : (
          <NewFileIcon
            type={"type" in made ? made.type : undefined}
            className="size-4 shrink-0"
          />
        )
      }
      suggested={made.suggested}
      opener={made.opener}
      onSubmit={(name) => props.onSubmit(made, name)}
      onCancel={() => props.onDraft(undefined)}
    />
  )

  const draftFolder =
    draft && "folder" in draft
      ? folderShowing(rows, draft.folder, root)
      : undefined
  // The row that was asked for the new file, when it is a clone of the folder or
  // in one, or else the folder's own.
  const draftRow =
    draft?.action === "child"
      ? draft.row
      : draft && "folder" in draft
        ? (rows.find(
            ({ id, node }) => id === draft.at && node?.path === draft.folder,
          )?.id ?? draftFolder)
        : undefined
  const createsIn = (row: TreeRow) => draftRow === row.id
  const list = useRef<HTMLUListElement>(null)
  const drawn = useRowWindow(list, lines.length)
  // Rows that stay while they are scrolled away: the tab stop, a row with a
  // name field, and the one being dragged, whose drag would end with it.
  const isKept = (row: TreeRow) =>
    row === current ||
    (dragging !== undefined && row.node?.path === dragging) ||
    (draft !== undefined &&
      (draft.action === "rename" ? draft.row === row.id : createsIn(row)))
  const shown: (TreeLine | { gap: number; before: string })[] = []
  let gap = 0
  lines.forEach((line, index) => {
    const isDrawn = index >= drawn.from && index < drawn.to
    if (!isDrawn && (isSeparator(line) || !isKept(line))) {
      gap++
      return
    }
    if (gap > 0) shown.push({ gap, before: line.id })
    gap = 0
    shown.push(line)
  })
  if (gap > 0) shown.push({ gap, before: "" })
  const createsAtRoot = draftRow === root

  return (
    // The rows carry the roles and the keyboard; this only gathers drags, so
    // that the space below them is the root folder.
    <div
      {...handlers}
      {...space}
      data-drop={
        drop?.folder === root && drop.verdict === "move" ? "" : undefined
      }
      data-dragging={dragging !== undefined || undefined}
      data-takes-moves=""
      className="group/tree data-drop:bg-primary/5 data-drop:ring-primary/60 relative flex grow flex-col rounded-md pb-10 data-drop:ring-2 data-drop:ring-inset"
    >
      <ul
        ref={list}
        role="tree"
        aria-label="Files"
        className="flex flex-col"
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          const from = event.target as Element
          setPressedName(from.closest("[data-folder-note]") !== null)
        }}
        onPointerCancel={() => setPressedName(false)}
        {...opensOnClick((newTab, event) => {
          const from = event.target as Element
          const onName =
            pressedName || from.closest("[data-folder-note]") !== null
          setPressedName(false)
          const row = rowAt(from)
          if (!row || from.closest("[data-row-control]")) return
          focusRow(row.id)
          const { node } = row
          if (row.link) activate(row, newTab || event.shiftKey)
          else if (node?.kind !== "folder") activate(row, newTab)
          else if (onName) props.onOpenNote(node, newTab)
          else props.onToggle(row.id, !row.expanded)
        })}
        onFocus={(event) => {
          held.current = true
          const row = rowAt(event.target)
          if (row) setCurrentAt({ id: row.id, index: rows.indexOf(row) })
          if (row?.id !== soughtId) setSoughtId(undefined)
        }}
        onBlur={() => {
          held.current = false
        }}
      >
        {createsAtRoot && draft && <li role="none">{field(draft, 1)}</li>}
        {shown.map((row) =>
          "gap" in row ? (
            <li
              key={`gap before ${row.before}`}
              role="none"
              style={{ "--gap": `${row.gap * ROW_REM}rem` } as CSSProperties}
              className="h-(--gap) shrink-0"
            />
          ) : "separator" in row ? (
            <SeparatorRow key={row.id} line={row} />
          ) : row.link ? (
            <LinkItem
              key={row.id}
              row={row}
              current={row === current}
              sought={row.id === soughtId}
              elements={byId}
              onMenu={(anchor) => openMenu(row, anchor)}
            />
          ) : (
            <Fragment key={row.id}>
              {draft?.action === "rename" && draft.row === row.id ? (
                <li
                  role="treeitem"
                  aria-label={titleOf(row.node)}
                  aria-level={row.level}
                  aria-selected={false}
                >
                  {field(draft, row.level)}
                </li>
              ) : (
                <Row
                  row={row}
                  name={titleOf(row.node)}
                  current={row === current}
                  sought={row.id === soughtId}
                  active={isActive(row)}
                  dragged={dragging !== undefined && dragging === row.node.path}
                  drop={dropStateOf(row, drop, root)}
                  canRoot={props.onRootChange !== undefined}
                  elements={byId}
                  actions={actions}
                />
              )}
              {draft && createsIn(row) && (
                <li role="none">{field(draft, row.level + 1)}</li>
              )}
            </Fragment>
          ),
        )}
      </ul>
      {rows.length === 0 && !draft && props.empty}
      {drop && <DropHint drop={drop} />}
      <ContextMenu
        open={menu !== undefined}
        onOpenChange={(open) => !open && setMenu(undefined)}
        label={menuRow ? nameOf(menuRow) : "Files"}
        anchor={menu?.anchor}
        finalFocus={() =>
          // The name field of a copy is there already, and keeps it.
          (!draft &&
            menuReturn.current &&
            // The row is gone when the tree was rooted at it.
            (byId.get(menuReturn.current) ??
              (current && byId.get(current.id)))) ||
          false
        }
      >
        <RowMenu
          row={menuRow}
          root={menu?.folder ?? root}
          fileTypes={props.fileTypes}
          onToggleAll={props.onToggleAll}
          onRootChange={props.onRootChange}
          onDraft={draftFromMenu}
          onCopy={props.onCopy}
          onMoveTo={(node) =>
            askFromMenu((opener) => props.onMoveTo(node, opener))
          }
          onShowAlsoIn={(node) =>
            askFromMenu((opener) => props.onShowAlsoIn(node, opener))
          }
          onTemplate={
            props.onTemplate &&
            ((folder) =>
              askFromMenu((opener) => props.onTemplate?.(folder, opener)))
          }
          onFolderSettings={(folder) =>
            askFromMenu((opener) => props.onFolderSettings(folder, opener))
          }
          onReorder={(folder) =>
            askFromMenu((opener) => props.onReorder(folder, opener))
          }
          onOpenLink={props.onOpenLink}
          onFolderIcon={(folder) =>
            askFromMenu((opener) => props.onFolderIcon(folder, opener))
          }
          onFolderNote={props.onFolderNote}
          ask={askFromMenu}
          onTrash={props.onTrash}
        />
      </ContextMenu>
    </div>
  )
}

/** What a row's menu can do, or that of the space below the rows. */
function RowMenu({
  row,
  root,
  fileTypes,
  onToggleAll,
  onRootChange,
  onDraft,
  onCopy,
  onMoveTo,
  onShowAlsoIn,
  onTemplate,
  onFolderSettings,
  onReorder,
  onOpenLink,
  onFolderIcon,
  onFolderNote,
  ask,
  onTrash,
}: {
  row?: TreeRow
  root: string
  fileTypes: readonly NewFileType[]
  onToggleAll: (row: TreeRow) => void
  onRootChange?: (root: string) => void
  onDraft: (draft: Draft) => void
  onCopy: (path: string) => void
  onMoveTo: (node: TreeNode) => void
  onShowAlsoIn: (node: TreeNode) => void
  onTemplate?: (folder: string) => void
  onFolderSettings: (folder: string) => void
  onReorder: (folder: string) => void
  onOpenLink: TreeViewProps["onOpenLink"]
  onFolderIcon: (folder: string) => void
  onFolderNote: (path: string) => void
  /** Runs what opens a dialog, with what has the focus after it. */
  ask: (open: (opener?: HTMLElement) => void) => void
  onTrash: (node: TreeNode) => void
}) {
  const { label: renameLabel } = useTreeKey("rename-file")
  const { label: deleteLabel } = useTreeKey("delete-file")
  const node = row?.node
  const link = row?.link
  const folder = !node ? root : node.kind === "folder" ? node.path : undefined
  const openItems = useOpenItems(
    node?.kind === "folder" ? node.folderNote : node?.path,
  )
  const systemItems = useSystemItems(node?.path, node?.kind === "folder")
  const reorder = (of: string) => (
    <ContextMenuItem
      key="reorder"
      icon={<ArrowDownUpIcon aria-hidden />}
      onClick={() => onReorder(of)}
    >
      Reorder items…
    </ContextMenuItem>
  )
  if (link)
    return (
      <ContextMenuSections
        sections={[
          <ContextMenuItem
            key="open"
            icon={<GlobeIcon aria-hidden />}
            onClick={() => onOpenLink(link.link, false)}
          >
            Open link
          </ContextMenuItem>,
          reorder(row.folder),
        ]}
      />
    )
  return (
    <ContextMenuSections
      sections={[
        folder !== undefined && (
          <ContextMenuGroup label={`New ${placeOf(folder)}`}>
            <NewFileItems
              types={fileTypes}
              onPick={(type) => onDraft(newDraft(type, folder))}
            />
            <ContextMenuItem
              icon={<FolderIcon aria-hidden />}
              onClick={() => onDraft(newDraft("folder", folder))}
            >
              Folder
            </ContextMenuItem>
            {onTemplate && <TemplateItem onClick={() => onTemplate(folder)} />}
          </ContextMenuGroup>
        ),
        openItems,
        row && node?.kind === "note" && (
          <ContextMenuItem
            icon={<FileTextIcon aria-hidden />}
            onClick={() =>
              onDraft({ action: "child", parent: node.path, row: row.id })
            }
          >
            New note inside
          </ContextMenuItem>
        ),
        row &&
          node && [
            <ContextMenuItem
              key="rename"
              icon={<PencilIcon aria-hidden />}
              shortcut={renameLabel}
              onClick={() => onDraft({ action: "rename", node, row: row.id })}
            >
              Rename
            </ContextMenuItem>,
            node.kind !== "folder" && (
              <MakeCopyItem key="copy" onClick={() => onCopy(node.path)} />
            ),
            <MoveToItem
              key="move"
              folder={node.kind === "folder"}
              clone={node.clone}
              onClick={() => onMoveTo(node)}
            />,
            <ShowAlsoInItem key="show" onClick={() => onShowAlsoIn(node)} />,
          ],
        [
          node &&
            (node.kind === "folder" ? (
              <ContextMenuItem
                key="icon"
                icon={<SmilePlusIcon aria-hidden />}
                onClick={() => onFolderIcon(node.path)}
              >
                Change icon
              </ContextMenuItem>
            ) : (
              <ChangeIconItem key="icon" path={node.path} ask={ask} />
            )),
          node?.kind === "note" && (
            <ContextMenuItem
              key="folder-note"
              icon={<BookMarkedIcon aria-hidden />}
              unavailable={
                node.clone
                  ? "A clone is in another folder"
                  : node.path.includes("/")
                    ? undefined
                    : "The top level has no folder note"
              }
              onClick={() => onFolderNote(node.path)}
            >
              Use as folder note
            </ContextMenuItem>
          ),
          folder !== undefined && (
            <ContextMenuItem
              key="settings"
              icon={<FolderCogIcon aria-hidden />}
              onClick={() => onFolderSettings(folder)}
            >
              Folder settings…
            </ContextMenuItem>
          ),
          folder !== undefined && reorder(folder),
        ],
        node && <CopyPathItem path={node.path} />,
        systemItems,
        [
          row?.hasChildren && row.node && (
            <ContextMenuItem
              key="all"
              icon={<ToggleAllIcon open={row.expanded} />}
              onClick={() => onToggleAll(row)}
            >
              {toggleAllLabel(row)}
            </ContextMenuItem>
          ),
          node?.kind === "folder" && onRootChange && (
            <ContextMenuItem
              key="root"
              icon={<FolderRootIcon aria-hidden />}
              onClick={() => onRootChange(node.path)}
            >
              Root file tree here
            </ContextMenuItem>
          ),
        ],
        node && (
          <ContextMenuItem
            icon={
              node.clone ? (
                <UnlinkIcon aria-hidden />
              ) : (
                <Trash2Icon aria-hidden />
              )
            }
            shortcut={deleteLabel}
            onClick={() => onTrash(node)}
          >
            {node.clone ? "Remove clone" : "Delete"}
          </ContextMenuItem>
        ),
      ]}
    />
  )
}

function toggleAllLabel(row: TreeRow): string {
  return row.expanded ? "Collapse all" : "Expand all"
}

function ToggleAllIcon({ open }: { open: boolean }) {
  const Icon = open ? ChevronsDownUpIcon : ChevronsUpDownIcon
  return <Icon aria-hidden />
}

function fieldLabel(draft: Draft): string {
  switch (draft.action) {
    case "note":
      return draft.type ? `${draft.type.name} name` : "Note name"
    case "file":
      return `${draft.type.name} name`
    case "template":
      return `Name of the new file from ${displayNameOf(draft.template)}`
    case "child":
      return "Note name"
    case "folder":
      return "Folder name"
    case "rename":
      return `New name for ${displayName(draft.node)}`
  }
}

/** How a row shows the drag: as the destination, inside it, or refused. */
type DropState = "into" | "inside" | "refused" | undefined

function dropStateOf(
  row: EntryRow,
  drop: TreeDrop | undefined,
  root: string,
): DropState {
  if (!drop) return undefined
  const isFolder = row.node.kind === "folder" && row.node.path === drop.folder
  if (drop.verdict !== "move") return isFolder ? "refused" : undefined
  if (isFolder) return "into"
  // The root lights up as a whole.
  if (drop.folder === root) return undefined
  return `${row.folder}/`.startsWith(`${drop.folder}/`) ? "inside" : undefined
}

/** Says in words what letting go would do, over the bottom of the tree. */
function DropHint({ drop }: { drop: TreeDrop }) {
  const name = displayNameOf(drop.path)
  const folder = drop.folder.slice(drop.folder.lastIndexOf("/") + 1)
  const text = {
    itself: `${name} can't go inside itself`,
    current: folder
      ? `${name} is already in ${folder}`
      : `${name} is already at the top level`,
    move: `Move ${name} to ${folder || "the top level"}`,
  }[drop.verdict]
  return (
    <div className="pointer-events-none sticky bottom-9 mt-auto h-0">
      <output className="bg-popover text-popover-foreground absolute inset-x-1 -bottom-8 flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-xs shadow-md">
        {drop.verdict === "move" ? (
          <FolderInputIcon className="size-4 shrink-0" aria-hidden />
        ) : (
          <BanIcon className="text-destructive size-4 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 wrap-anywhere">{text}</span>
      </output>
    </div>
  )
}

/** What the tree shows for `row`. */
const nameOf = (row: TreeRow) =>
  row.link ? linkTitle(row.link) : titleOf(row.node)

/** A line between the items of a folder. The keys and screen readers skip it. */
function SeparatorRow({ line }: { line: SeparatorLine }) {
  return (
    <li
      aria-hidden
      data-separator=""
      data-folder={line.folder}
      className="text-muted-foreground flex h-7 shrink-0 cursor-default items-center pr-2 text-xs select-none"
    >
      <Indent level={line.level} />
      {line.separator && (
        <span title={line.separator} className="truncate pl-2 font-medium">
          {line.separator}
        </span>
      )}
      <span className="bg-border ml-2 h-px min-w-3 flex-1" />
    </li>
  )
}

/** A link to a web page among the items of a folder. */
function LinkItem({
  row,
  current,
  sought,
  elements,
  onMenu,
}: {
  row: LinkRow
  current: boolean
  sought: boolean
  elements: Map<string, HTMLElement>
  onMenu: (anchor: Element) => void
}) {
  const { id, link } = row
  const name = linkTitle(link)
  return (
    <li
      ref={(element) => {
        if (element) elements.set(id, element)
        return () => {
          if (elements.get(id) === element) elements.delete(id)
        }
      }}
      role="treeitem"
      aria-label={`${name}, web link`}
      aria-level={row.level}
      aria-posinset={row.position}
      aria-setsize={row.siblings}
      aria-selected={false}
      tabIndex={current ? 0 : -1}
      data-row={id}
      data-current={current || undefined}
      data-sought={sought || undefined}
      className="group/row focus-visible:ring-ring hover:bg-foreground/5 data-sought:focus:ring-ring relative flex h-7 cursor-default items-center rounded-md pr-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-inset data-sought:focus:ring-2 data-sought:focus:ring-inset"
    >
      <Indent level={row.level} />
      <span className="w-6 shrink-0" />
      <span
        title={link.link}
        className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5"
      >
        <IconOf
          value={link.icon}
          otherwise={GlobeIcon}
          className="text-muted-foreground size-4 shrink-0"
        />
        <span className="hover:text-primary truncate">{name}</span>
        <ExternalLinkIcon
          className="text-muted-foreground size-3 shrink-0"
          aria-hidden
        />
      </span>
      {/* As on the other rows: a mouse and a keyboard have other ways. */}
      <Button
        variant="ghost"
        size="icon-xs"
        data-row-control
        tabIndex={current ? 0 : -1}
        aria-label={`More actions for ${name}`}
        title={`More actions for ${name}`}
        aria-haspopup="menu"
        className="hidden pointer-coarse:group-data-current/row:inline-flex"
        onClick={(event) => onMenu(event.currentTarget)}
      >
        <EllipsisIcon />
      </Button>
    </li>
  )
}

/** One line per level above, joining a folder to what it holds. */
function Indent({ level }: { level: number }) {
  return Array.from({ length: level - 1 }, (_, index) => (
    <span
      key={index}
      aria-hidden
      className="border-border w-3 shrink-0 self-stretch border-r"
    />
  ))
}

/** The icon of a file or folder, as the tree has it. */
export function NodeIcon({ node, open }: { node: TreeNode; open?: boolean }) {
  const className = "text-muted-foreground size-4 shrink-0"
  if (node.kind !== "folder")
    return (
      <NoteIcon
        path={node.path}
        file={node.kind === "file"}
        className={className}
      />
    )
  return <FolderNodeIcon node={node} open={open} className={className} />
}

/** A folder's own icon, or else that of its folder note. */
function FolderNodeIcon({
  node,
  open,
  className,
}: {
  node: TreeNode
  open?: boolean
  className: string
}) {
  const own = useIconOf(node.path)
  const ofNote = useIconOf(node.folderNote ?? "")
  return (
    <IconOf
      value={own ?? ofNote}
      otherwise={open ? FolderOpenIcon : FolderIcon}
      className={className}
    />
  )
}

type RowActions = TreeViewProps & {
  focusRow: (id: string) => void
  openMenu: (row: TreeRow, anchor: Element) => void
}

/**
 * The width of `count` row buttons, with 0.25rem around them. Where the name is a link, only as many
 * show as leave 3rem of it to click; the rest wrap out of sight, where Tab
 * still reaches them, and the row's menu does what they do.
 */
function buttonsWidth(count: number, { node, level }: EntryRow): string {
  const all = `${count * 1.5}rem`
  if (!node.folderNote) return `calc(${all} + 0.25rem)`
  // The lines of the levels above, the chevron, the icon, a warning and 3rem.
  const warning = node.nameProblem ? 1.375 : 0
  const taken = `${(level - 1) * 0.75 + 1.5 + 1.375 + warning + 3 + 0.25}rem`
  return `calc(min(${all}, max(1.5rem, round(down, 100% - ${taken}, 1.5rem))) + 0.25rem)`
}

type RowProps = {
  row: EntryRow
  name: string
  /** The tree's tab stop. */
  current: boolean
  /** The tree was asked to go here: its focus always shows. */
  sought: boolean
  /** Open in the focused tab. */
  active: boolean
  dragged: boolean
  drop: DropState
  canRoot: boolean
  elements: Map<string, HTMLElement>
  actions: { current: RowActions }
}

/** Whether two rows show the same thing: `treeRows` makes new ones each time. */
function sameRow(a: EntryRow, b: EntryRow): boolean {
  return (Object.keys(a) as (keyof EntryRow)[]).every(
    (key) => a[key] === b[key],
  )
}

const Row = memo(
  function Row({
    row,
    name,
    current,
    sought,
    active,
    dragged,
    drop,
    canRoot,
    elements,
    actions,
  }: RowProps) {
    const { id, node } = row
    const tabIndex = current ? 0 : -1
    const does = () => actions.current
    const buttons: {
      /** Unlike the label, the same for as long as the button is there. */
      key: string
      label: string
      icon: ReactNode
      run: (button: HTMLElement) => void
    }[] = []
    if (row.hasChildren)
      buttons.push({
        key: "all",
        label: `${toggleAllLabel(row)} in ${name}`,
        icon: <ToggleAllIcon open={row.expanded} />,
        run: (button) => {
          // The row the keyboard was on may close, and a click does not focus
          // a button in every browser.
          button.focus()
          does().onToggleAll(row)
        },
      })
    if (node.kind === "folder") {
      if (canRoot)
        buttons.push({
          key: "root",
          label: `Root file tree at ${name}`,
          icon: <FolderRootIcon />,
          run: () => does().onRootChange?.(node.path),
        })
    }
    buttons.push(
      {
        key: "rename",
        label: `Rename ${name}`,
        icon: <PencilIcon />,
        run: () => does().onDraft({ action: "rename", node, row: id }),
      },
      {
        key: "delete",
        label: node.clone ? `Remove clone ${name}` : `Delete ${name}`,
        icon: node.clone ? <UnlinkIcon /> : <Trash2Icon />,
        run: () => does().onTrash(node),
      },
    )

    return (
      <li
        ref={(element) => {
          if (element) elements.set(id, element)
          return () => {
            if (elements.get(id) === element) elements.delete(id)
          }
        }}
        role="treeitem"
        aria-label={node.clone ? `${name}, clone` : name}
        aria-level={row.level}
        aria-posinset={row.position}
        aria-setsize={row.siblings}
        aria-expanded={row.expandable ? row.expanded : undefined}
        // A clone shows the same file: only its home is the selected item.
        aria-selected={active && isAtHome(row)}
        tabIndex={tabIndex}
        data-row={id}
        data-path={node.path}
        data-clone-parent={node.cloneParent}
        data-current={current || undefined}
        data-sought={sought || undefined}
        data-drop={drop}
        draggable={!node.clone}
        style={
          {
            "--actions": buttonsWidth(buttons.length, row),
            "--touch-actions": buttonsWidth(buttons.length + 1, row),
          } as CSSProperties
        }
        className={cn(
          "group/row focus-visible:ring-ring relative flex h-7 cursor-default items-center rounded-md pr-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-inset",
          "data-sought:focus:ring-ring data-sought:focus:ring-2 data-sought:focus:ring-inset",
          "hover:pr-(--actions) focus-visible:pr-(--actions) has-focus-visible:pr-(--actions)",
          // A finger's rows have one button more, for the menu.
          "pointer-coarse:data-current:pr-(--touch-actions) pointer-coarse:focus-visible:pr-(--touch-actions) pointer-coarse:has-focus-visible:pr-(--touch-actions)",
          active
            ? "bg-foreground/8 before:bg-primary font-medium before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:rounded-full"
            : "hover:bg-foreground/5",
          dragged && "opacity-50",
          drop === "into" &&
            "bg-primary/15 outline-primary hover:bg-primary/15 font-medium outline-2 -outline-offset-2 outline-solid",
          drop === "inside" && "bg-primary/5 hover:bg-primary/5 rounded-none",
          drop === "refused" &&
            "bg-destructive/10 outline-destructive/60 hover:bg-destructive/10 outline-1 -outline-offset-1 outline-solid",
        )}
      >
        <Indent level={row.level} />
        {row.expandable ? (
          <button
            type="button"
            data-row-control
            tabIndex={-1}
            aria-label={`${row.expanded ? "Close" : "Open"} folder ${name}`}
            onClick={() => {
              does().focusRow(id)
              does().onToggle(id, !row.expanded)
            }}
            className="text-muted-foreground hover:text-foreground flex h-7 w-6 shrink-0 items-center justify-center"
          >
            <ChevronRightIcon
              className={cn("size-3.5", row.expanded && "rotate-90")}
              aria-hidden
            />
          </button>
        ) : (
          <span className="w-6 shrink-0" />
        )}
        <span
          data-drag-image
          title={node.path}
          className="flex h-7 min-w-0 items-center gap-1.5"
        >
          <NodeIcon node={node} open={row.expanded} />
          {/* The row takes its clicks, and tells a folder note's name apart. */}
          <button
            type="button"
            tabIndex={-1}
            data-folder-note={node.folderNote}
            className={cn(
              "flex h-7 min-w-0 items-center text-left",
              node.folderNote
                ? "hover:text-primary cursor-pointer underline underline-offset-3"
                : "cursor-default",
            )}
          >
            <span className="truncate">{name}</span>
          </button>
        </span>
        {node.clone && (
          <span
            className="border-border text-muted-foreground ml-1.5 shrink-0 rounded border px-1 text-xs font-normal"
            title={`Also shown here. Its home is ${node.path}`}
          >
            Clone
          </span>
        )}
        {node.nameProblem && (
          <RowWarning
            className="text-destructive"
            label={`This name breaks the note-name rules: ${node.nameProblem}`}
            title={`This name breaks the note-name rules: ${node.nameProblem}. Rename it.`}
          />
        )}
        {/* Links to a note whose name others share are ambiguous. */}
        {node.sameName && node.sameName.length > 0 && (
          <RowWarning
            className="text-muted-foreground"
            label={`Other notes are also named "${name}" (${node.sameName.join(", ")}), so links to "${name}" are ambiguous`}
          />
        )}
        {row.cutShort && (
          <RowWarning
            className="text-muted-foreground"
            label={`What is in "${name}" is not shown here, as there is too much in clones; it is shown at its home`}
          />
        )}
        {node.cutShort && (
          <RowWarning
            className="text-muted-foreground"
            label={`The clones under "${name}" are not shown here, as there are too many clones under other clones`}
          />
        )}
        {/* Out of the flow, so the row keeps its shape when they show. With
            a finger they show on the current row only, and take no taps while
            they are invisible. */}
        <div
          data-row-control
          // Tab scrolled to a button that had no room.
          onBlur={(event) => {
            // Another window took the focus, which comes back to the button.
            if (document.activeElement === event.target) return
            event.currentTarget.scrollTop = 0
          }}
          className="group-hover/row:opacity-100 group-focus-visible/row:opacity-100 group-has-focus-visible/row:opacity-100 pointer-coarse:pointer-events-none pointer-coarse:group-data-current/row:pointer-events-auto pointer-coarse:group-data-current/row:opacity-100 absolute inset-y-0 right-0 flex w-(--actions) px-0.5 flex-wrap content-start overflow-hidden opacity-0 *:my-0.5 *:focus-visible:ring-inset group-data-dragging/tree:invisible pointer-coarse:w-(--touch-actions)"
        >
          {/* A mouse has the right click and a keyboard Shift+F10. */}
          <Button
            variant="ghost"
            size="icon-xs"
            tabIndex={tabIndex}
            aria-label={`More actions for ${name}`}
            title={`More actions for ${name}`}
            aria-haspopup="menu"
            className="hidden pointer-coarse:inline-flex"
            onClick={(event) => does().openMenu(row, event.currentTarget)}
          >
            <EllipsisIcon />
          </Button>
          {buttons.map((button) => (
            <Button
              key={button.key}
              variant="ghost"
              size="icon-xs"
              tabIndex={tabIndex}
              aria-label={button.label}
              title={button.label}
              onClick={(event) => button.run(event.currentTarget)}
            >
              {button.icon}
            </Button>
          ))}
        </div>
      </li>
    )
  },
  (before, after) =>
    sameRow(before.row, after.row) &&
    before.name === after.name &&
    before.current === after.current &&
    before.sought === after.sought &&
    before.active === after.active &&
    before.dragged === after.dragged &&
    before.drop === after.drop &&
    before.canRoot === after.canRoot,
)

function RowWarning({
  label,
  title = label,
  className,
}: {
  label: string
  title?: string
  className: string
}) {
  return (
    <span title={title} className={cn("ml-1.5 shrink-0", className)}>
      <TriangleAlertIcon
        className="size-4"
        aria-hidden={false}
        aria-label={label}
      />
    </span>
  )
}

type NameFieldProps = {
  label: string
  initial: string
  level: number
  icon: ReactNode
  /** The name an empty field stands for. */
  suggested?: string
  /** Focused again on Escape; by default, what had the focus before. */
  opener?: HTMLElement | null
  /** Applies the name; a rejection is shown and the field stays open. */
  onSubmit: (name: string) => Promise<void>
  onCancel: () => void
}

/**
 * A name typed in place in the tree. Enter applies it; an empty field shows
 * `suggested`, which it stands for. Escape (or leaving the field) cancels, keeping the old
 * name.
 */
function NameField({
  label,
  initial,
  level,
  icon,
  suggested,
  opener: asker,
  onSubmit,
  onCancel,
}: NameFieldProps) {
  const [name, setName] = useState(initial)
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const problemId = useId()
  // What opened the field, focused again on Escape.
  const [opener] = useState(() => asker ?? document.activeElement)

  function cancel() {
    onCancel()
    if (opener instanceof HTMLElement && opener !== document.body)
      opener.focus()
  }

  async function apply() {
    if (busy) return
    if (initial && name === initial) {
      cancel()
      return
    }
    setBusy(true)
    try {
      await onSubmit(name)
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void apply()
      }}
    >
      <div className="flex min-h-7 items-center pr-1">
        <Indent level={level} />
        <span className="w-6 shrink-0" />
        {icon}
        <Input
          aria-label={label}
          aria-invalid={problem !== undefined}
          aria-describedby={problem ? problemId : undefined}
          aria-busy={busy}
          // Opened on purpose, so the name can be typed right away.
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder={suggested}
          value={name}
          readOnly={busy}
          onChange={(event) => {
            setName(event.target.value)
            setProblem(undefined)
          }}
          onFocus={(event) => event.target.select()}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return
            event.preventDefault()
            event.stopPropagation()
            cancel()
          }}
          onBlur={(event) => {
            // Another window took the focus: the field keeps what was typed.
            if (document.activeElement === event.target) return
            if (!busy) onCancel()
          }}
          className="ml-0.5 h-6 flex-1 rounded-sm px-1 focus-visible:ring-2"
        />
      </div>
      {problem && (
        <div className="flex pr-1">
          <Indent level={level} />
          <p
            id={problemId}
            role="alert"
            className="text-destructive min-w-0 flex-1 py-1 pl-11 text-xs"
          >
            {problem}
          </p>
        </div>
      )}
    </form>
  )
}
