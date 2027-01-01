import type {
  FolderItem,
  FolderLink,
  FolderSeparator,
  NoteSummary,
  TreeNode,
} from "@rocky/client"
import { focusQuietly } from "@rocky/ui/components/autocomplete"
import { Button } from "@rocky/ui/components/button"
import {
  ContextMenuItem,
  ContextMenuSections,
  DropdownMenu,
} from "@rocky/ui/components/context-menu"
import { AppDialog } from "@rocky/ui/components/dialog"
import { Input } from "@rocky/ui/components/input"
import { cn } from "@rocky/ui/lib/utils"
import {
  ArrowDownAZIcon,
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  CircleQuestionMarkIcon,
  EllipsisIcon,
  FileIcon,
  FolderSymlinkIcon,
  GlobeIcon,
  GripVerticalIcon,
  LinkIcon,
  ListTreeIcon,
  PencilIcon,
  SeparatorHorizontalIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UnlinkIcon,
} from "lucide-react"
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { showing } from "./clones.ts"
import { FolderDialog } from "./folder-dialog.tsx"
import { IconDialog } from "./icon-dialog.tsx"
import { IconOf } from "./note-icons.tsx"
import { linkTitle, parentFolder } from "./tree-rows.ts"
import { NodeIcon } from "./tree-view.tsx"
import { useRowDrag } from "./use-row-drag.ts"
import { useRowWindow } from "./use-row-window.ts"
import { displayName, fileAt } from "./use-vault-sidebar.ts"
import { webAddress } from "./web-address.ts"

/** An item of the folder, with what tells it from the others while it is
 * edited. */
export type OrderedItem = { id: string; item: FolderItem }

/** What the user made of a folder's items. */
export type FolderOrder = {
  items: readonly OrderedItem[]
  /** They are sorted by name, so there is no order to keep. */
  sorted: boolean
}

/** Whether `item` lives elsewhere, and is shown in the folder too. */
export const isClone = (item: FolderItem): boolean =>
  "path" in item && item.path.startsWith("/")

let made = 0
const withId = (item: FolderItem): OrderedItem => ({
  id: "path" in item ? `/${item.path}` : `made ${++made}`,
  item,
})

export const orderOf = (items: readonly FolderItem[]): FolderOrder => ({
  items: items.map(withId),
  sorted: false,
})

/** Rows that take a finger, in rem (`h-9`). */
const ITEM_REM = 2.25

/** What an item is shown as. */
type Shown = {
  name: string
  detail?: string
  icon: ReactNode
  /** What it is a clone of is gone. */
  isMissing?: boolean
}

const ICON = "text-muted-foreground size-4 shrink-0"

function shownOf(
  item: FolderItem,
  node: TreeNode | undefined,
  names: readonly string[] | undefined,
): Shown {
  if ("separator" in item)
    return {
      name: item.separator || "Separator",
      detail: item.separator ? "Separator" : "No label",
      icon: <SeparatorHorizontalIcon className={ICON} aria-hidden />,
    }
  if ("link" in item)
    return {
      name: linkTitle(item),
      detail: item.title && item.link,
      icon: <IconOf value={item.icon} otherwise={GlobeIcon} className={ICON} />,
    }
  if ("other" in item)
    return {
      name: item.other,
      detail: "Not understood, and kept",
      icon: <CircleQuestionMarkIcon className={ICON} aria-hidden />,
    }
  const home = isClone(item) ? item.path.slice(1) : undefined
  if (home !== undefined && !node)
    return {
      name: home.slice(home.lastIndexOf("/") + 1),
      detail: `Nothing is at ${home} any more`,
      icon: (
        <TriangleAlertIcon
          className="text-destructive size-4 shrink-0"
          aria-hidden
        />
      ),
      isMissing: true,
    }
  const own = node ? displayName(node) : item.path
  // Until the notes' names are known, the one chosen is taken to be there.
  const chosen =
    item.showAs !== undefined && (names?.includes(item.showAs) ?? true)
      ? item.showAs
      : undefined
  const name = node?.title ?? chosen ?? own
  const details = [
    home !== undefined ? `Clone of ${home}` : name !== own && own,
    item.inline && node?.kind === "folder" && "Shows its contents here",
  ].filter(Boolean)
  return {
    name,
    detail: details.join(" · ") || undefined,
    icon: node ? (
      <NodeIcon node={node} />
    ) : (
      <FileIcon className={ICON} aria-hidden />
    ),
  }
}

const some = (number: number, one: string, more: string) =>
  number === 0 ? [] : [number === 1 ? `1 ${one}` : `${number} ${more}`]

/** What sorting by name would take besides the order, in words. */
function lostBySorting(items: readonly OrderedItem[]): string[] {
  const count = (has: (item: FolderItem) => boolean) =>
    items.filter(({ item }) => has(item)).length
  return [
    ...some(
      count((item) => "separator" in item),
      "separator",
      "separators",
    ),
    ...some(
      count((item) => "link" in item),
      "link",
      "links",
    ),
    ...some(
      count(
        (item) => "path" in item && !isClone(item) && item.showAs !== undefined,
      ),
      "name chosen for a note",
      "names chosen for notes",
    ),
    ...some(
      count((item) => "path" in item && !isClone(item) && item.inline === true),
      "folder that shows its contents here",
      "folders that show their contents here",
    ),
    ...some(
      count((item) => "other" in item),
      "item that Rocky does not understand",
      "items that Rocky does not understand",
    ),
  ]
}

function inAnyCase(a: string, b: string): number {
  const [one, other] = [a.toLowerCase(), b.toLowerCase()]
  return one < other ? -1 : one > other ? 1 : a < b ? -1 : 1
}

const lastOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

const byName = (a: { path: string }, b: { path: string }) =>
  inAnyCase(lastOf(a.path), lastOf(b.path))

/** The separator or link that a dialog asks about. */
type Editing = {
  /** The one there is; a new one goes after the current row. */
  id?: string
  item: FolderSeparator | FolderLink
}

/** The items of a folder, to order and to add separators, links and clones to. */
export function FolderItems({
  tree,
  folder,
  visible,
  showHidden,
  order,
  disabled,
  notes,
  onChange,
}: {
  /** The whole vault's tree. */
  tree: TreeNode
  /** Whether the file tree shows a node. */
  visible: (node: TreeNode) => boolean
  showHidden: boolean
  /** Undefined while the tree does not have it. */
  folder: TreeNode | undefined
  order: FolderOrder
  disabled: boolean
  /** The names that the vault's notes have, once they are known. */
  notes: readonly NoteSummary[] | undefined
  onChange: (order: FolderOrder) => void
}) {
  const { items } = order
  const helpId = useId()
  const nodes = useMemo(
    () =>
      new Map(
        folder?.children.flatMap((node) =>
          node.clone ? [] : [[node.name, node]],
        ),
      ),
    [folder],
  )
  const nodeOf = (item: FolderItem) =>
    "path" in item
      ? isClone(item)
        ? fileAt(tree, item.path.slice(1))
        : nodes.get(item.path)
      : undefined
  const namesOf = useMemo(() => {
    const names = new Map(
      notes?.map(({ path, title, aliases }) => [
        path,
        [
          ...new Set([title ?? "", ...aliases].map((name) => name.trim())),
        ].filter(Boolean),
      ]),
    )
    return (node: TreeNode | undefined) =>
      notes && node
        ? (names.get(node.folderNote ?? node.path) ?? [])
        : undefined
  }, [notes])

  // The row that the keys are on: the list's one tab stop.
  const [currentId, setCurrentId] = useState<string>()
  const [menuId, setMenuId] = useState<string>()
  const [told, setTold] = useState("")
  const [editing, setEditing] = useState<Editing>()
  const [sorting, setSorting] = useState<string[]>()
  const list = useRef<HTMLUListElement>(null)
  const handles = useMemo(() => new Map<string, HTMLElement>(), [])
  // The row whose handle takes the focus once it is drawn in its place.
  const refocus = useRef<string>(undefined)
  useLayoutEffect(() => {
    const id = refocus.current
    refocus.current = undefined
    if (id !== undefined) handles.get(id)?.focus()
  })

  const set = (next: readonly OrderedItem[]) =>
    onChange({ items: next, sorted: false })
  const nameOf = ({ item }: OrderedItem) => {
    const node = nodeOf(item)
    return shownOf(item, node, namesOf(node)).name
  }

  /** Puts the row `id` before `before`, or last. */
  function move(id: string, before: string | undefined) {
    const moved = items.find((one) => one.id === id)
    if (!moved || before === id) return
    const rest = items.filter((one) => one !== moved)
    const at = before ? rest.findIndex((one) => one.id === before) : -1
    const to = at < 0 ? rest.length : at
    setCurrentId(id)
    setTold(`${nameOf(moved)}: ${to + 1} of ${items.length}`)
    set(rest.toSpliced(to, 0, moved))
  }
  const { drag, press } = useRowDrag(list, !disabled, move, "item")

  /** Moves the row `id` to the place `to`, and the focus with it. */
  function moveTo(id: string, to: number) {
    const from = items.findIndex((one) => one.id === id)
    if (to < 0 || to >= items.length || to === from) return
    refocus.current = id
    move(id, items[to < from ? to : to + 1]?.id)
  }

  function goTo(row: OrderedItem | undefined) {
    if (!row) return
    refocus.current = row.id
    setCurrentId(row.id)
  }

  function onKeyDown(event: KeyboardEvent, at: number) {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    const to = {
      ArrowUp: at - 1,
      ArrowDown: at + 1,
      Home: 0,
      End: items.length - 1,
    }[event.key]
    const row = items[at]
    if (to === undefined || !row) return
    event.preventDefault()
    if (event.altKey) moveTo(row.id, to)
    else if (to !== at) goTo(items[to])
  }

  function change(id: string, item: FolderItem) {
    set(items.map((one) => (one.id === id ? { id, item } : one)))
  }

  function remove(id: string) {
    const at = items.findIndex((one) => one.id === id)
    goTo(items[at + 1] ?? items[at - 1])
    set(items.toSpliced(at, 1))
  }

  // The row that the dialog of a separator or link leaves the focus on, or else
  // it goes back to what opened that.
  const afterDialog = useRef<string>(undefined)
  function edit(what: Editing) {
    afterDialog.current = what.id
    setEditing(what)
  }

  /** Keeps what the dialog of a separator or link says. */
  function edited(item: FolderSeparator | FolderLink) {
    if (editing?.id !== undefined) change(editing.id, item)
    else insert(item)
  }

  /** Puts a new item after the current row, which it then is. */
  function insert(item: FolderItem) {
    const added = withId(item)
    const at = items.findIndex((one) => one.id === currentId)
    set(items.toSpliced(at < 0 ? items.length : at + 1, 0, added))
    setCurrentId(added.id)
    afterDialog.current = added.id
    setTold(`${nameOf(added)} added`)
  }

  const isFolder = (item: FolderItem) => nodeOf(item)?.kind === "folder"

  const [adding, setAdding] = useState(false)
  const isOffered = useMemo(() => {
    if (!adding || !folder) return () => false
    const around = showing(tree, folder.path)
    const there = new Set(
      items.flatMap(({ item }) => ("path" in item ? [item.path] : [])),
    )
    return (path: string, node: TreeNode) =>
      path !== "" &&
      visible(node) &&
      parentFolder(path) !== folder.path &&
      !around.has(path) &&
      !there.has(`/${path}`)
  }, [adding, tree, folder, items, visible])

  function sort() {
    // As the core does: folders first, then by name in any case.
    const entries = items.flatMap(({ item }) =>
      "path" in item ? [isClone(item) ? item : { path: item.path }] : [],
    )
    const sorted = [
      ...entries.filter(isFolder).toSorted(byName),
      ...entries.filter((item) => !isFolder(item)).toSorted(byName),
    ]
    onChange({
      items: sorted.map(withId),
      // Without an order there would be no clones.
      sorted: !entries.some(isClone),
    })
    setTold("Sorted by name")
  }

  const current = items.some((one) => one.id === currentId)
    ? currentId
    : items[0]?.id
  const drawn = useRowWindow(list, items.length, ITEM_REM)
  const shown: (number | { gap: number; before: string })[] = []
  let gap = 0
  items.forEach(({ id }, index) => {
    const isDrawn = index >= drawn.from && index < drawn.to
    // The tab stop stays, and so does the row being dragged.
    if (!isDrawn && id !== current && id !== drag?.key) {
      gap++
      return
    }
    if (gap > 0) shown.push({ gap, before: id })
    gap = 0
    shown.push(index)
  })
  if (gap > 0) shown.push({ gap, before: "" })

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p id={helpId} className="text-muted-foreground text-xs">
        Drag a handle to change the order in the file tree, or press Alt+Up and
        Alt+Down on it. New files come after these.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => edit({ item: { separator: "" } })}
        >
          <SeparatorHorizontalIcon aria-hidden />
          Add separator
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => edit({ item: { link: "" } })}
        >
          <LinkIcon aria-hidden />
          Add link
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!folder}
          onClick={() => {
            afterDialog.current = undefined
            setAdding(true)
          }}
        >
          <FolderSymlinkIcon aria-hidden />
          Add existing file or folder…
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={items.length === 0}
          onClick={() => {
            const lost = lostBySorting(items)
            if (lost.length > 0) setSorting(lost)
            else sort()
          }}
        >
          <ArrowDownAZIcon aria-hidden />
          Sort by name
        </Button>
      </div>
      {items.length === 0 ? (
        <p className="text-muted-foreground">This folder is empty.</p>
      ) : (
        <div className="max-h-96 overflow-y-auto rounded-md border p-1">
          <ul
            ref={list}
            aria-label="Items"
            aria-describedby={helpId}
            className="flex flex-col"
          >
            {shown.map((at) => {
              if (typeof at !== "number")
                return (
                  <li
                    key={`gap before ${at.before}`}
                    aria-hidden
                    style={
                      { "--gap": `${at.gap * ITEM_REM}rem` } as CSSProperties
                    }
                    className="h-(--gap) shrink-0"
                  />
                )
              const row = items[at]
              if (!row) return null
              const { id, item } = row
              const node = nodeOf(item)
              const names = namesOf(node)
              return (
                <ItemRow
                  key={id}
                  id={id}
                  shown={shownOf(item, node, names)}
                  at={at}
                  count={items.length}
                  current={id === current}
                  dragged={drag?.key === id}
                  landing={
                    drag?.before === id
                      ? "before"
                      : drag?.before === null && at === items.length - 1
                        ? "after"
                        : undefined
                  }
                  handles={handles}
                  menuOpen={menuId === id}
                  onMenu={(open) => {
                    setCurrentId(id)
                    setMenuId(open ? id : undefined)
                  }}
                  onRemove={() => remove(id)}
                  onPress={(event) => press(event, id)}
                  onKeyDown={(event) => onKeyDown(event, at)}
                  onFocus={() => setCurrentId(id)}
                >
                  <ItemMenu
                    item={item}
                    node={node}
                    names={names}
                    at={at}
                    count={items.length}
                    onMove={(to) => moveTo(id, to)}
                    onChange={(next) => change(id, next)}
                    onEdit={(now) => edit({ id, item: now })}
                    onRemove={() => remove(id)}
                  />
                </ItemRow>
              )
            })}
          </ul>
        </div>
      )}
      <output className="sr-only">{told}</output>
      {editing && (
        <ItemDialog
          item={editing.item}
          isNew={editing.id === undefined}
          // A new row is drawn too late to be given it here: `refocus` does.
          finalFocus={() => afterDialog.current === undefined}
          onClose={() => {
            refocus.current = afterDialog.current
            setEditing(undefined)
          }}
          onDone={edited}
        />
      )}
      {adding && (
        <FolderDialog
          asks="entry"
          title="Add existing file or folder"
          inputLabel="File or folder to show here too"
          tree={tree}
          vaultName=""
          showHidden={showHidden}
          offers={isOffered}
          noneMessage="There is nothing else to show here"
          finalFocus={() => afterDialog.current === undefined}
          onClose={() => {
            refocus.current = afterDialog.current
            setAdding(false)
          }}
          onPick={(path) => {
            insert({ path: `/${path}` })
            refocus.current = afterDialog.current
            setAdding(false)
          }}
        />
      )}
      {sorting && (
        <AppDialog
          open
          title="Sort by name?"
          onOpenChange={(open) => !open && setSorting(undefined)}
        >
          <p>This also removes from the folder:</p>
          <ul className="list-disc pl-5">
            {sorting.map((lost) => (
              <li key={lost}>{lost}</li>
            ))}
          </ul>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setSorting(undefined)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setSorting(undefined)
                sort()
              }}
            >
              Sort by name
            </Button>
          </div>
        </AppDialog>
      )}
    </div>
  )
}

function ItemRow({
  id,
  shown: { name, detail, icon, isMissing },
  at,
  count,
  current,
  dragged,
  landing,
  handles,
  menuOpen,
  onMenu,
  onRemove,
  onPress,
  onKeyDown,
  onFocus,
  children,
}: {
  id: string
  shown: Shown
  at: number
  count: number
  current: boolean
  dragged: boolean
  /** Where a dragged row would land, if beside this one. */
  landing: "before" | "after" | undefined
  handles: Map<string, HTMLElement>
  menuOpen: boolean
  onMenu: (open: boolean) => void
  onRemove: () => void
  onPress: (event: PointerEvent<HTMLElement>) => void
  onKeyDown: (event: KeyboardEvent) => void
  onFocus: () => void
  /** What its menu has. */
  children: ReactNode
}) {
  return (
    <li
      data-item={id}
      aria-posinset={at + 1}
      aria-setsize={count}
      className={cn(
        "relative flex h-9 shrink-0 items-center gap-1.5 rounded-md pr-1",
        current && "bg-foreground/5",
        dragged && "opacity-50",
      )}
    >
      {landing && (
        <div
          aria-hidden
          className={cn(
            "bg-info pointer-events-none absolute inset-x-2 z-20 h-0.5 rounded-full",
            landing === "before" ? "-top-px" : "-bottom-px",
          )}
        />
      )}
      <Button
        ref={(element) => {
          if (element) handles.set(id, element)
          return () => {
            if (handles.get(id) === element) handles.delete(id)
          }
        }}
        variant="ghost"
        size="icon-sm"
        tabIndex={current ? 0 : -1}
        aria-label={`Move ${name}`}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        className="text-muted-foreground cursor-grab"
        onPointerDown={onPress}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
      >
        <GripVerticalIcon aria-hidden />
      </Button>
      {icon}
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
      <span
        className="text-muted-foreground min-w-0 flex-1 truncate text-xs"
        title={detail}
      >
        {detail}
      </span>
      {isMissing && (
        <Button
          variant="ghost"
          size="sm"
          tabIndex={current ? 0 : -1}
          aria-label={`Remove ${name}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      )}
      <DropdownMenu
        open={menuOpen}
        onOpenChange={onMenu}
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            tabIndex={current ? 0 : -1}
            aria-label={`Options for ${name}`}
            title={`Options for ${name}`}
          >
            <EllipsisIcon aria-hidden />
          </Button>
        }
      >
        {children}
      </DropdownMenu>
    </li>
  )
}

function ItemMenu({
  item,
  node,
  names = [],
  at,
  count,
  onMove,
  onChange,
  onEdit,
  onRemove,
}: {
  item: FolderItem
  node: TreeNode | undefined
  names: readonly string[] | undefined
  at: number
  count: number
  onMove: (to: number) => void
  onChange: (item: FolderItem) => void
  onEdit: (item: FolderSeparator | FolderLink) => void
  onRemove: () => void
}) {
  const entry = "path" in item ? item : undefined
  const isFolder = node?.kind === "folder"
  const shownAs = entry?.showAs
  const isShownAs = shownAs !== undefined && names.includes(shownAs)
  /** The entry with another setting; one that is not set is not there. */
  const entryWith = (showAs: string | undefined, inline: boolean) =>
    entry && {
      path: entry.path,
      ...(showAs !== undefined && { showAs }),
      ...(inline && { inline }),
    }
  const showAs = (name: string | undefined) => {
    const next = entryWith(name, entry?.inline === true)
    if (next) onChange(next)
  }
  const last = count - 1
  return (
    <ContextMenuSections
      sections={[
        // A folder has a title of its own.
        entry &&
          node?.kind === "note" && [
            <ContextMenuItem
              key="name"
              checked={!isShownAs}
              onClick={() => showAs(undefined)}
            >
              Show as its name, {displayName(node)}
            </ContextMenuItem>,
            ...names
              .filter((name) => name !== displayName(node))
              .map((name) => (
                <ContextMenuItem
                  key={`as ${name}`}
                  checked={name === shownAs}
                  onClick={() => showAs(name)}
                >
                  Show as {name}
                </ContextMenuItem>
              )),
          ],
        entry && isFolder && (
          <ContextMenuItem
            icon={<ListTreeIcon aria-hidden />}
            role="menuitemcheckbox"
            aria-checked={entry.inline === true}
            onClick={() => {
              const next = entryWith(shownAs, !entry.inline)
              if (next) onChange(next)
            }}
          >
            {entry.inline ? "Show the folder itself" : "Show its contents here"}
          </ContextMenuItem>
        ),
        [
          at > 0 && (
            <ContextMenuItem
              key="up"
              icon={<ArrowUpIcon aria-hidden />}
              onClick={() => onMove(at - 1)}
            >
              Move up
            </ContextMenuItem>
          ),
          at < last && (
            <ContextMenuItem
              key="down"
              icon={<ArrowDownIcon aria-hidden />}
              onClick={() => onMove(at + 1)}
            >
              Move down
            </ContextMenuItem>
          ),
          at > 0 && (
            <ContextMenuItem
              key="top"
              icon={<ArrowUpToLineIcon aria-hidden />}
              onClick={() => onMove(0)}
            >
              Move to the top
            </ContextMenuItem>
          ),
          at < last && (
            <ContextMenuItem
              key="end"
              icon={<ArrowDownToLineIcon aria-hidden />}
              onClick={() => onMove(last)}
            >
              Move to the end
            </ContextMenuItem>
          ),
        ],
        entry && isClone(entry) && (
          <ContextMenuItem icon={<UnlinkIcon aria-hidden />} onClick={onRemove}>
            Remove clone
          </ContextMenuItem>
        ),
        !entry && [
          !("other" in item) && !("path" in item) && (
            <ContextMenuItem
              key="edit"
              icon={<PencilIcon aria-hidden />}
              onClick={() => onEdit(item)}
            >
              Edit…
            </ContextMenuItem>
          ),
          <ContextMenuItem
            key="remove"
            icon={<Trash2Icon aria-hidden />}
            onClick={onRemove}
          >
            Remove
          </ContextMenuItem>,
        ],
      ]}
    />
  )
}

/** Asks what a separator or a link is to be. */
function ItemDialog({
  item,
  isNew,
  finalFocus,
  onClose,
  onDone,
}: {
  item: FolderSeparator | FolderLink
  isNew: boolean
  finalFocus: () => boolean
  onClose: () => void
  onDone: (item: FolderSeparator | FolderLink) => void
}) {
  const id = useId()
  const isLink = "link" in item
  const [text, setText] = useState(isLink ? (item.title ?? "") : item.separator)
  const [address, setAddress] = useState(isLink ? item.link : "")
  const [icon, setIcon] = useState(isLink ? item.icon : undefined)
  const [problem, setProblem] = useState<string>()
  const [pickingIcon, setPickingIcon] = useState(false)
  const first = useRef<HTMLInputElement>(null)

  function confirm() {
    const said = text.trim()
    if (isLink) {
      // One that was not changed stays as it is written.
      const link =
        address === item.link && address ? address : webAddress(address)
      if (link === undefined) {
        setProblem("Type the address of a web page, as https://example.com")
        first.current?.focus()
        return
      }
      onDone({
        link,
        ...(said && { title: said }),
        ...(icon !== undefined && { icon }),
      })
    } else onDone({ separator: said })
    onClose()
  }

  const kind = isLink ? "link" : "separator"
  return (
    <AppDialog
      open
      title={isNew ? `Add ${kind}` : `Edit ${kind}`}
      onOpenChange={(open) => !open && onClose()}
      initialFocus={() => {
        focusQuietly(first.current)
        return !first.current
      }}
      finalFocus={finalFocus}
    >
      <form
        className="flex flex-col gap-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault()
          // The dialog around this one has a form too.
          event.stopPropagation()
          confirm()
        }}
      >
        {isLink && (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-address`} className="font-medium">
              Address
            </label>
            <Input
              ref={first}
              id={`${id}-address`}
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://example.com"
              aria-invalid={problem !== undefined}
              aria-describedby={problem ? `${id}-problem` : undefined}
              value={address}
              onChange={(event) => {
                setAddress(event.target.value)
                setProblem(undefined)
              }}
            />
            {problem && (
              <p
                id={`${id}-problem`}
                role="alert"
                className="text-destructive text-xs"
              >
                {problem}
              </p>
            )}
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-text`} className="font-medium">
            {isLink ? "Title (optional)" : "Label (optional)"}
          </label>
          <Input
            ref={isLink ? undefined : first}
            id={`${id}-text`}
            autoComplete="off"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        {isLink && (
          <div className="flex min-h-8 items-center gap-2">
            <IconOf value={icon} otherwise={GlobeIcon} className={ICON} />
            <span className="text-muted-foreground min-w-0 flex-1 truncate">
              {icon ?? "A web page"}
            </span>
            {icon !== undefined && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIcon(undefined)}
              >
                Remove icon
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPickingIcon(true)}
            >
              Change icon
            </Button>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">{isNew ? "Add" : "Done"}</Button>
        </div>
      </form>
      {pickingIcon && (
        <IconDialog
          title="Change the icon of the link"
          value={icon}
          onClose={() => setPickingIcon(false)}
          onPick={setIcon}
        />
      )}
    </AppDialog>
  )
}
