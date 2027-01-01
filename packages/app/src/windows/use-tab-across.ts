import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import type { LayoutAction, LayoutState, Tab, TabPlace } from "../layout.ts"
import { tabTitle, type ToolDefault } from "../layout.ts"
import {
  type DropGeometry,
  type DropRegion,
  type DropResult,
  type DropTarget,
  placeOf,
  type Point,
  resolveDrop,
  sameDrop,
} from "../tab-drop.ts"
import { messageOf } from "../tab-state.tsx"
import { placeCard, scrollStrip, type TabDragAcross } from "../use-tab-drag.ts"
import type { WindowMessage } from "./messages.ts"
import type { Peers } from "./peers.ts"
import { type useTabMoves, whyItStays, withoutText } from "./use-tab-moves.tsx"

/** The size of a window made for a tab, and where in it the pointer is. */
const NEW_WINDOW = { width: 1000, height: 760, maximized: false }
const GRIP = { x: 80, y: 20 }

/** How far below the pointer what a drop does is said, under the tab's title. */
const NOTE_GAP = 30

/**
 * How long after the end of a drag of the desktop's own its `drop` may come: the
 * shell and the page are told of it each in their own way.
 */
const LATE_DROP_MS = 1000

/** The `pointerId` that WebKit gives the mouse. */
const MOUSE = 1

/** The action that opens a tab like `tab` at `at`, to measure where it lands. */
function openingOf({ id, content }: Tab, at: TabPlace): LayoutAction {
  switch (content.type) {
    case "note":
      return { type: "openNote", note: content.note, keep: true, at }
    case "plugin-file": {
      const { pluginId, documentType, file, source } = content
      const as = { pluginId, documentType, file, source }
      return { type: "openPluginFile", ...as, keep: true, at }
    }
    default:
      return { type: "openTerminal", tabId: `moved:${id}`, at }
  }
}

/**
 * WebKitGTK does not see the button go up at the end of the desktop's drag, and
 * takes the next press for one more button: a `mousedown` without the
 * `pointerdown` that starts everything here. This gives it one.
 */
function healNextPress(signal: AbortSignal) {
  const once = new AbortController()
  const listen = {
    signal: AbortSignal.any([signal, once.signal]),
    capture: true,
  }
  window.addEventListener("pointerdown", () => once.abort(), listen)
  window.addEventListener(
    "mousedown",
    (event) => {
      const { clientX, clientY, screenX, screenY, button, buttons } = event
      const { altKey, ctrlKey, metaKey, shiftKey } = event
      event.target?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: MOUSE,
          pointerType: "mouse",
          isPrimary: true,
          clientX,
          clientY,
          screenX,
          screenY,
          button,
          buttons,
          altKey,
          ctrlKey,
          metaKey,
          shiftKey,
        }),
      )
    },
    listen,
  )
}

/** Whether `event` is in the window of `body`, or in no window's app. */
function isIn({ target }: Event, body: HTMLElement | null): boolean {
  const shell = target instanceof Element && target.closest("[data-shell]")
  return !shell || shell.contains(body)
}

export type TabAcrossMessage = WindowMessage & {
  type: "tab-over" | "tab-out" | "tab-drop" | "tab-drag"
}

export type TabAcross = {
  /** What takes a tab that is dragged out of this window. */
  across: TabDragAcross | undefined
  /** Another window tells of what is dragged there. */
  hear: (message: TabAcrossMessage, from: string) => void
  /** What to draw of a drag from elsewhere; `tab` where the page draws it. */
  drag: { tab?: Tab; result: DropResult } | undefined
  ghost: RefObject<HTMLDivElement | null>
  placeGhost: () => void
}

/**
 * Dragging tabs from window to window (ADR-0046), in one of two ways. Most
 * desktops go on telling the page of the pointer when it leaves the window, and
 * the shell which window is there: that one is told, and shows where the tab
 * lands. On Wayland the desktop has the drag from the window's edge on, and
 * whichever window is under the pointer gets its events by itself.
 */
export function useTabAcross(options: {
  peers: Peers | undefined
  state: LayoutState
  tools: readonly ToolDefault[]
  zoom: number
  measure: () => DropGeometry | undefined
  windowBody: RefObject<HTMLElement | null>
  tabMoves: Pick<ReturnType<typeof useTabMoves>, "moves" | "sendToNew" | "take">
  /** A tab of this window came back to it, and is dropped. */
  onOwnDrop: (target: DropTarget, tab: Tab) => void
  /** A tab from another window is dropped, or then is here. */
  onArrive: (target: DropTarget, arrived: boolean) => void
  setNotice: (notice: string) => void
}): TabAcross {
  const { peers } = options
  const latest = useRef(options)
  useLayoutEffect(() => {
    latest.current = options
  })
  const [drag, setDrag] = useState<TabAcross["drag"]>()
  const ghost = useRef<HTMLDivElement>(null)
  /** The tab over this window, or that the desktop drags over any. */
  const over = useRef<{
    tab: Tab
    from: string
    point: Point
    byDesktop: boolean
    result: DropResult
    frame?: number
  }>(undefined)
  const placeGhost = useCallback(() => {
    const { current } = over
    if (current)
      placeCard(
        ghost.current,
        current.point,
        current.byDesktop ? NOTE_GAP : undefined,
      )
  }, [])

  const parts = useRef<{
    across: Omit<TabDragAcross, "takes">
    hear: TabAcross["hear"]
  }>(undefined)
  useEffect(() => {
    if (!peers) return
    const { host } = peers
    const listeners = new AbortController()

    /** Where `tab` of the window `from` lands at `point`. */
    function resolve(
      tab: Tab,
      from: string,
      point: Point,
      previous?: DropRegion,
    ): DropResult {
      const { state, tools, measure } = latest.current
      const geometry = measure()
      if (!geometry) return {}
      const common = { point, geometry, state, tools, previous }
      if (from === host.name) return resolveDrop({ ...common, tabId: tab.id })
      return resolveDrop({
        ...common,
        opens: {
          action: (at) => openingOf(tab, at),
          taken: () => undefined,
          moves: true,
        },
      })
    }

    function show(result: DropResult) {
      const { current } = over
      if (!current) return
      const { byDesktop, tab } = current
      const next = { tab: byDesktop ? undefined : tab, result }
      current.result = result
      setDrag((was) =>
        was && was.tab?.id === next.tab?.id && sameDrop(was.result, result)
          ? was
          : next,
      )
      placeGhost()
    }
    function follow() {
      const { current } = over
      if (current)
        show(
          resolve(
            current.tab,
            current.from,
            current.point,
            current.result.region,
          ),
        )
    }
    function begin(tab: Tab, from: string, byDesktop: boolean) {
      end()
      const point = { x: -1, y: -1 }
      const own = { tab, from, byDesktop, point, result: {} }
      over.current = own
      // Strips scroll while the pointer rests near their ends.
      const tick = () => {
        if (over.current !== own) return
        if (scrollStrip(own.point)) follow()
        over.current.frame = requestAnimationFrame(tick)
      }
      tick()
      show({})
    }
    function end() {
      const { current } = over
      if (current?.frame !== undefined) cancelAnimationFrame(current.frame)
      over.current = undefined
      setDrag(undefined)
    }

    function drop(tab: Tab, from: string, target: DropTarget | undefined) {
      if (!target) return
      const { tabMoves, onOwnDrop, onArrive } = latest.current
      if (from === host.name) {
        onOwnDrop(target, tab)
        return
      }
      onArrive(target, false)
      tabMoves.take(from, tab.id, placeOf(target.region)).then(
        (arrived) => {
          if (arrived) onArrive(target, true)
        },
        (cause: unknown) => fail(tab, cause),
      )
    }
    function fail(tab: Tab, cause: unknown) {
      const { setNotice, tools } = latest.current
      setNotice(
        `${tabTitle(tab, tools)} could not be moved: ${messageOf(cause)}`,
      )
    }

    // What is dragged out of this window, while the page has the pointer.
    let going: { tab: Tab; window?: string; next?: Point } | undefined
    const pointedAt = ({ x, y }: Point) => {
      const { zoom } = latest.current
      return host.pointedAt(x * zoom, y * zoom)
    }
    async function trace(own: NonNullable<typeof going>) {
      while (own.next) {
        const { next } = own
        const at = await pointedAt(next)
        if (going !== own) return
        // Only the newest place counts; the ones passed meanwhile do not.
        if (own.next === next) own.next = undefined
        if (own.window !== undefined && own.window !== at.window)
          peers?.tell({ type: "tab-out" }, own.window)
        own.window = at.window
        if (at.window !== undefined)
          peers?.tell(
            { type: "tab-over", tab: withoutText(own.tab), x: at.x, y: at.y },
            at.window,
          )
      }
    }
    async function letGo(tab: Tab, point: Point) {
      const { x, y, window } = await pointedAt(point)
      if (window !== undefined) {
        peers?.tell({ type: "tab-drop", tab: withoutText(tab), x, y }, window)
        return
      }
      await release(tab, { ...NEW_WINDOW, x: x - GRIP.x, y: y - GRIP.y })
    }
    /** `tab` was let go outside every window. */
    async function release(tab: Tab, place?: typeof NEW_WINDOW & Point) {
      const { moves, sendToNew } = latest.current.tabMoves
      // One alone in its window has one of its own already.
      if (moves?.notToNew(tab) === undefined) await sendToNew(tab.id, place)
    }

    // The tab that the desktop drags, which each window has to know.
    let late: ReturnType<typeof setTimeout> | undefined
    let dropped: { tab: Tab; from: string } | undefined
    function desktopDrag(tab: Tab | undefined, from: string) {
      clearTimeout(late)
      document.documentElement.toggleAttribute("data-tab-across", !!tab)
      if (tab) {
        dropped = { tab, from }
        begin(tab, from, true)
        return
      }
      if (over.current?.byDesktop) end()
      late = setTimeout(() => (dropped = undefined), LATE_DROP_MS)
    }
    async function dragByDesktop(tab: Tab) {
      const plain = withoutText(tab)
      desktopDrag(plain, host.name)
      peers?.tell({ type: "tab-drag", tab: plain })
      let outcome: Awaited<ReturnType<typeof host.dragTab>>
      try {
        outcome = await host.dragTab(tabTitle(tab, latest.current.tools))
      } finally {
        desktopDrag(undefined, host.name)
        peers?.tell({ type: "tab-drag" })
        healNextPress(listeners.signal)
      }
      if (outcome === "outside") await release(tab)
    }

    const across: Omit<TabDragAcross, "takes"> = {
      over(tab, point) {
        if (host.dragsByDesktop) {
          dragByDesktop(tab).catch((cause: unknown) => fail(tab, cause))
          return false
        }
        if (!going) going = { tab }
        const own = going
        const idle = own.next === undefined
        own.next = point
        if (idle)
          trace(own).catch((cause: unknown) => {
            own.next = undefined
            console.warn(`Nothing tells what is there: ${String(cause)}`)
          })
        return true
      },
      out() {
        const window = going?.window
        going = undefined
        if (window !== undefined) peers.tell({ type: "tab-out" }, window)
      },
      drop: (tab, point) =>
        void letGo(tab, point).catch((cause: unknown) => fail(tab, cause)),
    }

    function hear(message: TabAcrossMessage, from: string) {
      switch (message.type) {
        case "tab-over": {
          const { tab } = message
          const { zoom } = latest.current
          if (over.current?.tab.id !== tab.id || over.current.from !== from)
            begin(tab, from, false)
          if (over.current)
            over.current.point = { x: message.x / zoom, y: message.y / zoom }
          return follow()
        }
        case "tab-out":
          return end()
        case "tab-drop": {
          const { zoom } = latest.current
          const point = { x: message.x / zoom, y: message.y / zoom }
          end()
          return drop(
            message.tab,
            from,
            resolve(message.tab, from, point).target,
          )
        }
        case "tab-drag":
          return desktopDrag(message.tab, from)
      }
    }

    parts.current = { across, hear }

    // The desktop's drag has the events of the DOM.
    const listen = { signal: listeners.signal, capture: true }
    const isHere = (event: Event) =>
      isIn(event, latest.current.windowBody.current)
    const move = (event: DragEvent) => {
      if (!dropped || !isHere(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
      if (!over.current?.byDesktop) return
      over.current.point = { x: event.clientX, y: event.clientY }
      follow()
    }
    window.addEventListener("dragenter", move, listen)
    window.addEventListener("dragover", move, listen)
    window.addEventListener(
      "dragleave",
      (event) => {
        if (over.current?.byDesktop && event.relatedTarget === null) show({})
      },
      listen,
    )
    window.addEventListener(
      "drop",
      (event) => {
        if (!dropped || !isHere(event)) return
        event.preventDefault()
        event.stopPropagation()
        const { tab, from } = dropped
        const point = { x: event.clientX, y: event.clientY }
        const { target } = resolve(tab, from, point)
        dropped = undefined
        end()
        drop(tab, from, target)
      },
      listen,
    )
    const stop = host.watchClosed((name) => {
      if (over.current?.from === name) end()
      if (dropped?.from === name) desktopDrag(undefined, name)
    })
    return () => {
      parts.current = undefined
      stop()
      listeners.abort()
      clearTimeout(late)
      end()
    }
  }, [peers, placeGhost])

  const across = useMemo(
    (): TabDragAcross | undefined =>
      peers && {
        takes: (tab) => whyItStays(tab) === undefined,
        over: (tab, point) => parts.current?.across.over(tab, point) ?? true,
        out: () => parts.current?.across.out(),
        drop: (tab, point) => parts.current?.across.drop(tab, point),
      },
    [peers],
  )
  return {
    across,
    hear: (message, from) => parts.current?.hear(message, from),
    drag,
    ghost,
    placeGhost,
  }
}
