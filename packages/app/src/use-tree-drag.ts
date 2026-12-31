import { ROCKY_DRAG_PATH_TYPE } from "@rocky/editor"
import {
  type DragEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import {
  carriedFiles,
  dragScrollStep,
  dropFolder,
  type DropVerdict,
  dropVerdict,
  type TreeRow,
} from "./tree-rows.ts"

/** How long a drag rests on a closed folder before it opens. */
export const OPEN_AFTER_MS = 600

/** A file or folder being dragged. */
export type DraggedItem = {
  path: string
  folder: boolean
  /** What a link to it leads to: a folder's note, when it has one. */
  link: string
}

/** What a drag from a tree carries. */
type Dragged = {
  /** The path picked up, which a drop in a tree moves. */
  path: string
  items: readonly DraggedItem[]
  /** The files a drawing takes of it. */
  files: readonly string[]
}

/**
 * What is being dragged, from whichever tree picked it up: browsers hide a
 * drag's data until the drop, and it can cross from one tree to another.
 */
let dragged: Dragged | undefined
const NONE: readonly string[] = []

const listeners = new Set<() => void>()
function setDragged(next: typeof dragged) {
  dragged = next
  // The pages of plugins get no events of the drag, which the app needs.
  document.documentElement.toggleAttribute("data-tree-drag", !!next)
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** What is dragged from a tree now, if anything. */
export const draggedNow = () => dragged
/** Calls `listener` as a drag from a tree starts and ends. */
export const watchTreeDrag = subscribe
/** Starts a drag that carries `next`, or takes the one there is for done. */
export const startTreeDrag = (next: Dragged) => setDragged(next)
export const endTreeDrag = () => setDragged(undefined)

/** The files that the drag from a tree carries, while there is one. */
export const useDraggedFiles = () =>
  useSyncExternalStore(subscribe, () => dragged?.files ?? NONE)

/**
 * Keeps the moves of a press on a row from the pages of plugins until it is a
 * drag or over: in Firefox, one whose first move is over a frame never starts.
 */
function letMovesThrough() {
  const { dataset } = document.documentElement
  dataset.treePress = ""
  const over = new AbortController()
  const end = ({ type, target }: Event) => {
    // The row loses the focus to the press itself; only the window's counts.
    if (type === "blur" && target !== window) return
    delete dataset.treePress
    over.abort()
  }
  const { signal } = over
  // A drag that starts cancels the pointer.
  for (const name of ["pointerup", "pointercancel", "dragend", "blur"])
    window.addEventListener(name, end, { signal, capture: true })
}

/** Where a drag would drop, and whether that would move anything. */
export type TreeDrop = {
  path: string
  /** The folder it goes to ("" is the vault root). */
  folder: string
  verdict: DropVerdict
}

/** The closest ancestor of `element` that scrolls, or the page. */
function scrollerOf(element: Element): Element {
  for (let at = element; at.parentElement; at = at.parentElement) {
    if (
      at.scrollHeight > at.clientHeight &&
      /auto|scroll/.test(getComputedStyle(at).overflowY)
    )
      return at
  }
  return document.scrollingElement ?? document.documentElement
}

function scrollBy(tree: Element, y: number) {
  const scroller = scrollerOf(tree)
  const page = scroller === document.scrollingElement
  const box = scroller.getBoundingClientRect()
  const top = page ? 0 : Math.max(0, box.top)
  const bottom = page
    ? window.innerHeight
    : Math.min(window.innerHeight, box.bottom)
  scroller.scrollTop += dragScrollStep(y, top, bottom)
}

/**
 * Dragging inside the file tree. Outside it, `useTreeDrop` follows the drag.
 * The
 * handlers go on the element around the rows: `rowAt` finds the row an event is
 * on, and anywhere else is the tree's root folder.
 */
export function useTreeDrag({
  root,
  rowAt,
  onOpen,
  onMove,
}: {
  root: string
  rowAt: (target: EventTarget) => TreeRow | undefined
  /** Opens the closed row a drag rests on. */
  onOpen: (id: string) => void
  onMove: (path: string, folder: string) => void
}) {
  const [dragging, setDragging] = useState<string>()
  const [drop, setDrop] = useState<TreeDrop>()
  // The closed row under the pointer, which opens when the drag rests there.
  const [resting, setResting] = useState<string>()
  const scroll = useRef<{ tree: Element; y: number }>(undefined)
  const over = drop !== undefined

  const open = useRef(onOpen)
  useEffect(() => {
    open.current = onOpen
  })
  useEffect(() => {
    if (resting === undefined) return
    const timer = setTimeout(() => open.current(resting), OPEN_AFTER_MS)
    return () => clearTimeout(timer)
  }, [resting])

  useEffect(() => {
    if (!over) return
    let frame = requestAnimationFrame(function step() {
      if (scroll.current) scrollBy(scroll.current.tree, scroll.current.y)
      frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [over])

  function leave() {
    scroll.current = undefined
    setDrop(undefined)
    setResting(undefined)
  }

  return {
    /** The path picked up in this tree. */
    dragging,
    drop,
    handlers: {
      onPointerDown: letMovesThrough,
      onDragStart(event: DragEvent) {
        const row = rowAt(event.target)
        if (!row || row.node.clone) return
        const { path } = row.node
        event.dataTransfer.setData(ROCKY_DRAG_PATH_TYPE, path)
        // The browser only honours effects the source allows: a move here, a
        // link in the rest of the window.
        event.dataTransfer.effectAllowed = "linkMove"
        // The icon and the name follow the pointer, not the row's buttons.
        const image = (event.target as Element).querySelector(
          "[data-drag-image]",
        )
        if (image) event.dataTransfer.setDragImage?.(image, -12, 12)
        const folder = row.node.kind === "folder"
        const link = (folder && row.node.folderNote) || path
        startTreeDrag({
          path,
          items: [{ path, folder, link }],
          files: carriedFiles(row.node),
        })
        setDragging(path)
        // On the row itself: its `dragend` no longer reaches React when the
        // row left the tree during the drag.
        event.target.addEventListener(
          "dragend",
          () => {
            setDragged(undefined)
            setDragging(undefined)
            leave()
          },
          { once: true },
        )
      },
      onDragOver(event: DragEvent) {
        const path = dragged?.path
        if (path === undefined) return
        if (!event.dataTransfer.types.includes(ROCKY_DRAG_PATH_TYPE)) return
        event.preventDefault()
        const row = rowAt(event.target)
        const folder = row ? dropFolder(row) : root
        const verdict = dropVerdict(path, folder)
        event.dataTransfer.dropEffect = verdict === "move" ? "move" : "none"
        scroll.current = { tree: event.currentTarget, y: event.clientY }
        if (
          drop?.path !== path ||
          drop.folder !== folder ||
          drop.verdict !== verdict
        )
          setDrop({ path, folder, verdict })
        setResting(
          row?.expandable && !row.expanded && row.node.path !== path
            ? row.id
            : undefined,
        )
      },
      onDragLeave(event: DragEvent) {
        const to = event.relatedTarget
        if (!(to instanceof Node) || !event.currentTarget.contains(to)) leave()
      },
      onDrop(event: DragEvent) {
        const path = event.dataTransfer.getData(ROCKY_DRAG_PATH_TYPE)
        if (!path) return
        event.preventDefault()
        const row = rowAt(event.target)
        const folder = row ? dropFolder(row) : root
        setDragged(undefined)
        setDragging(undefined)
        leave()
        if (dropVerdict(path, folder) === "move") onMove(path, folder)
      },
    },
  }
}
