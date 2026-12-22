import { ROCKY_DRAG_PATH_TYPE } from "@rocky/editor"
import { type DragEvent, useEffect, useRef, useState } from "react"

import {
  dragScrollStep,
  dropFolder,
  type DropVerdict,
  dropVerdict,
  type TreeRow,
} from "./tree-rows.ts"

/** How long a drag rests on a closed folder before it opens. */
export const OPEN_AFTER_MS = 600

/**
 * The path being dragged, from whichever tree picked it up: browsers hide a
 * drag's data until the drop, and it can cross from one tree to another.
 */
let draggedPath: string | undefined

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
 * Dragging inside the file tree. The native drag also carries the path into
 * the editor, which answers it with a link (issue #64). The handlers go on
 * the element around the rows: `rowAt` finds the row an event is on, and
 * anywhere else is the tree's root folder.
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
      onDragStart(event: DragEvent) {
        const row = rowAt(event.target)
        if (!row || row.node.clone) return
        const { path } = row.node
        event.dataTransfer.setData(ROCKY_DRAG_PATH_TYPE, path)
        // The browser only honours effects the source allows: a move here, a
        // link in the editor.
        event.dataTransfer.effectAllowed = "linkMove"
        // The icon and the name follow the pointer, not the row's buttons.
        const image = (event.target as Element).querySelector(
          "[data-drag-image]",
        )
        if (image) event.dataTransfer.setDragImage?.(image, -12, 12)
        draggedPath = path
        setDragging(path)
        // On the row itself: its `dragend` no longer reaches React when the
        // row left the tree during the drag.
        event.target.addEventListener(
          "dragend",
          () => {
            draggedPath = undefined
            setDragging(undefined)
            leave()
          },
          { once: true },
        )
      },
      onDragOver(event: DragEvent) {
        const path = draggedPath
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
        draggedPath = undefined
        setDragging(undefined)
        leave()
        if (dropVerdict(path, folder) === "move") onMove(path, folder)
      },
    },
  }
}
