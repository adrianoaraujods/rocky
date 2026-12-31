import { dropLinks, TAKES_LINKS } from "@rocky/editor"
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { imageMimeType } from "./image-tab.tsx"
import type {
  LayoutAction,
  LayoutState,
  SidebarEdge,
  TabPlace,
  ToolDefault,
} from "./layout.ts"
import type { NewTab } from "./new-tab-click.ts"
import {
  type DropGeometry,
  type DropRegion,
  type DropResult,
  type DropTarget,
  placeOf,
  type Point,
  resolveDrop,
  sameDrop,
} from "./tab-drop.ts"
import { messageOf } from "./tab-state.tsx"
import type { Turn } from "./use-opening.ts"
import { placeCard, scrollStrip } from "./use-tab-drag.ts"
import {
  type DraggedItem,
  draggedNow,
  endTreeDrag,
  watchTreeDrag,
} from "./use-tree-drag.ts"

// Files and folders dragged from the file tree onto the rest of the window: a
// tab opens where they are dropped, or the content there takes them. The drag
// is the browser's own, so its events go to what is under the pointer; frames
// get none of them while it lasts (`data-tree-drag` in globals.css). A file
// tree under the pointer keeps the drag, which moves files there.

/** How far below the pointer what a drop does is said, under what is dragged. */
const NOTE_GAP = 44

/** The action that opens `item` at `at`, to measure where it lands. */
function openingOf(item: DraggedItem, at: TabPlace): LayoutAction {
  const { path } = item
  if (item.folder)
    return { type: "openExtraTool", toolId: "files", root: path, at }
  return {
    type: "openPluginFile",
    pluginId: "",
    documentType: "",
    file: { path, name: path },
    keep: true,
    at,
  }
}

/** The editor in a panel that takes links now, if it shows. */
function linkEditor(panelId: string): Element | undefined {
  return [
    ...document.querySelectorAll(
      `[data-panel-tile="${CSS.escape(panelId)}"] ${TAKES_LINKS}`,
    ),
  ].find((editor) => !editor.closest("[hidden], .hidden"))
}

/** What the content of a panel does with what is dragged, in a few words. */
function takenBy(
  panelId: string,
  { items, files }: NonNullable<ReturnType<typeof draggedNow>>,
): string | undefined {
  const tile = `[data-panel-tile="${CSS.escape(panelId)}"]`
  if (document.querySelector(`${tile} [data-file-drop-zone]`)) {
    if (files.length > 1) return `Insert ${files.length} files`
    return imageMimeType(files[0] ?? "") ? "Insert picture" : "Insert link"
  }
  if (!linkEditor(panelId)) return undefined
  return items.length > 1 ? `Insert ${items.length} links` : "Insert link"
}

export interface TreeDropOptions {
  state: LayoutState
  tools: readonly ToolDefault[]
  /** Measures the window as it is now; undefined when there is none. */
  measure: () => DropGeometry | undefined
  /** Whether a tab can show the file at `path`. */
  opensInTab: (path: string) => boolean
  /** What is dragged was let go where it opens. */
  onDrop: (items: readonly DraggedItem[], target: DropTarget) => void
}

export interface TreeDropHandle {
  /** Where the drag in progress would land; undefined without one. */
  result: DropResult | undefined
  /** The element that says at the pointer what a drop does. */
  ghost: RefObject<HTMLDivElement | null>
  placeGhost: () => void
}

/** Follows a drag from the file tree over the window. */
export function useTreeDrop(options: TreeDropOptions): TreeDropHandle {
  const latest = useRef(options)
  useLayoutEffect(() => {
    latest.current = options
  })
  const [result, setResult] = useState<DropResult>()
  const ghost = useRef<HTMLDivElement>(null)
  const pointer = useRef<Point>({ x: 0, y: 0 })
  const placeGhost = useCallback(
    () => placeCard(ghost.current, pointer.current, NOTE_GAP),
    [],
  )

  useEffect(() => {
    let shown: DropResult | undefined
    let previous: DropRegion | undefined
    let frame = 0

    const show = (next: DropResult | undefined) => {
      previous = next?.region
      if (shown && next ? !sameDrop(shown, next) : shown !== next)
        setResult(next)
      shown = next
      placeGhost()
    }

    const resolve = (): DropResult => {
      const dragged = draggedNow()
      const { state, tools, measure, opensInTab } = latest.current
      const geometry = measure()
      const [first] = dragged?.items ?? []
      if (!dragged || !first || !geometry) return {}
      const next = resolveDrop({
        point: pointer.current,
        geometry,
        state,
        tools,
        previous,
        opens: {
          action: (at) => openingOf(first, at),
          taken: (panelId) => takenBy(panelId, dragged),
        },
      })
      const stuck = dragged.items.find(
        ({ path, folder }) => !folder && !opensInTab(path),
      )
      if (!next.target || !stuck) return next
      const name = stuck.path.slice(stuck.path.lastIndexOf("/") + 1)
      return { region: next.region, refused: `${name} can't open in a tab` }
    }

    // Strips scroll while the pointer rests near their ends.
    const tick = () => {
      if (previous && scrollStrip(pointer.current)) show(resolve())
      frame = requestAnimationFrame(tick)
    }

    const listeners = new AbortController()
    const listen = { signal: listeners.signal, capture: true }
    const inTree = ({ target }: Event) =>
      target instanceof Element && target.closest("[data-takes-moves]") !== null

    const follow = (event: DragEvent) => {
      if (!draggedNow()) return
      pointer.current = { x: event.clientX, y: event.clientY }
      if (!frame) frame = requestAnimationFrame(tick)
      if (inTree(event)) return show({})
      const next = resolve()
      show(next)
      event.stopPropagation()
      if (!next.target && !next.content) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = "link"
    }
    // Entering has to be answered too: when what is under the pointer changes,
    // as when a page of a PDF is drawn, a drop before the next `dragover` would
    // be refused.
    window.addEventListener("dragenter", follow, listen)
    window.addEventListener("dragover", follow, listen)
    window.addEventListener(
      "dragleave",
      (event) => {
        // Out of the window.
        if (draggedNow() && event.relatedTarget === null) show({})
      },
      listen,
    )
    window.addEventListener(
      "drop",
      (event) => {
        const dragged = draggedNow()
        if (!dragged || inTree(event)) return
        pointer.current = { x: event.clientX, y: event.clientY }
        const { target, content } = resolve()
        const editor = content && linkEditor(content.panelId)
        // A page's `FileDropZone` takes the drop itself.
        if (content && !editor) return show({})
        event.preventDefault()
        event.stopPropagation()
        endTreeDrag()
        if (editor)
          dropLinks(
            editor,
            dragged.items.map(({ link }) => link),
            pointer.current,
          )
        else if (target) latest.current.onDrop(dragged.items, target)
      },
      listen,
    )
    const stop = watchTreeDrag(() => {
      if (draggedNow()) return
      cancelAnimationFrame(frame)
      frame = 0
      show(undefined)
    })
    return () => {
      stop()
      listeners.abort()
      cancelAnimationFrame(frame)
    }
  }, [placeGhost])

  return { result, ghost, placeGhost }
}

/**
 * Opens what was dropped, each in a tab that stays: the first where it was
 * dropped, the others next to it. The last one has the focus.
 */
export async function openDropped(
  items: readonly DraggedItem[],
  { region, drawer }: DropTarget,
  app: {
    openPath: (path: string, newTab: NewTab, own: Turn) => Promise<boolean>
    turn: (newTab: NewTab) => Turn
    layoutDispatch: (
      action: LayoutAction,
      done: () => void,
    ) => true | Promise<boolean>
    focusAfter: (change: "open") => void
    /** Closes what covers a phone's screen. */
    closeCover: () => void
    /** Shows the drawer the drop's preview was in. */
    openDrawer: (edge: SidebarEdge) => void
    setNotice: (notice: string) => void
  },
): Promise<void> {
  let at = placeOf(region)
  const problems: string[] = []
  for (const { path, folder } of items) {
    let opened = false
    const shown = () => {
      opened = true
      app.focusAfter("open")
    }
    try {
      if (folder) {
        app.closeCover()
        await app.layoutDispatch(
          openingOf({ path, folder, link: path }, at),
          shown,
        )
      } else {
        const own = app.turn(at)
        await app.openPath(path, at, {
          ...own,
          shown: () => {
            own.shown()
            shown()
          },
        })
      }
    } catch (cause) {
      problems.push(`${path} could not be opened: ${messageOf(cause)}`)
    }
    if (opened) at = "next"
  }
  if (drawer) app.openDrawer(drawer)
  if (problems.length > 0) app.setNotice(problems.join("\n"))
}
