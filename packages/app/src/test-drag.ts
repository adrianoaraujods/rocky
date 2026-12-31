import { act, fireEvent, within } from "@testing-library/react"

import type { SidebarEdge } from "./layout.ts"
import { DIVIDER, type Rect, RIBBON } from "./tiling.ts"

// Dragging tabs in jsdom, which has no layout: the app's zones, panels and
// tab strips get the boxes a browser gives them.

const BAR = 40
const TAB = 100
const ROW = 36

const isNarrow = () =>
  window.matchMedia?.("(max-width: 640px)").matches ?? false

function windowBody(): Rect {
  const x = isNarrow() ? 0 : RIBBON
  return {
    x,
    y: 0,
    width: window.innerWidth - x,
    height: window.innerHeight,
  }
}

/** What a sidebar takes of the window that `element` is in, and its size. */
function sidebarOf(edge: SidebarEdge, element: Element) {
  const shell = element.closest("[data-shell]") ?? document
  const zone = shell.querySelector<HTMLElement>(`[data-zone="${edge}"]`)
  if (!zone) return { chrome: 0, size: 0 }
  const showing = zone.closest("[hidden]") === null
  if (isNarrow()) return { chrome: 0, size: 0 }
  return showing
    ? {
        chrome: DIVIDER,
        size: parseFloat(zone.style.getPropertyValue("--zone-size")),
      }
    : { chrome: 0, size: 0 }
}

function zoneRect(key: string, element: Element): Rect {
  const body = windowBody()
  const [left, right, top, bottom] = (
    ["left", "right", "top", "bottom"] as const
  ).map((edge) => sidebarOf(edge, element))
  const middle = {
    y: body.y + top.chrome + top.size,
    height: body.height - top.chrome - top.size - bottom.chrome - bottom.size,
  }
  const end = body.y + body.height
  switch (key) {
    case "left":
      return { ...middle, x: body.x, width: left.size }
    case "right":
      return {
        ...middle,
        x: body.x + body.width - right.size,
        width: right.size,
      }
    case "top":
      return { ...body, height: top.size }
    case "bottom":
      return {
        ...body,
        y: end - bottom.size,
        height: bottom.size,
      }
    default:
      return {
        ...middle,
        x: body.x + left.chrome + left.size,
        width: body.width - left.chrome - left.size - right.chrome - right.size,
      }
  }
}

/** Where a panel is, by its section or anything in it. */
export function panelRect(element: Element): Rect {
  const tile = element.closest<HTMLElement>("[data-panel-tile]")!
  const area = zoneRect(
    tile.closest("[data-tiles]")!.getAttribute("data-tiles")!,
    tile,
  )
  const part = (name: string) => parseFloat(tile.style.getPropertyValue(name))
  return {
    x: area.x + part("--x"),
    y: area.y + part("--y"),
    width: part("--w"),
    height: part("--h"),
  }
}

function rectOf(element: Element): Rect | undefined {
  // A tooltip may still measure a tab that has moved elsewhere.
  if (!element.isConnected) return undefined
  if (element.matches("[data-window-body]")) return windowBody()
  if (element.matches("main")) return zoneRect("main", element)
  const zone =
    element.getAttribute("data-tiles") ?? element.getAttribute("data-zone")
  if (zone) return zoneRect(zone, element)
  const strip = element.closest("[data-strip]")
  if (!strip) return undefined
  const empty = { x: 0, y: 0, width: 0, height: 0 }
  if (strip.closest("[hidden]")) return empty
  const ribbon = strip.closest("[data-ribbon]")
  const vertical = ribbon !== null
  // The ribbon stacks its strips under the sidebar's toggle.
  const rowsAbove = [
    ...(ribbon?.querySelectorAll("[data-tab-id]") ?? []),
  ].filter(
    (one) =>
      one.closest("[data-strip]") !== strip &&
      one.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).length
  const bar = vertical
    ? {
        x: 0,
        y: BAR + rowsAbove * ROW,
        width: RIBBON,
        height: strip.querySelectorAll("[data-tab-id]").length * ROW,
      }
    : { ...panelRect(strip), height: BAR }
  const tab = element.closest("[data-tab-id]")
  if (!tab) return bar
  const index = [...strip.querySelectorAll("[data-tab-id]")].indexOf(tab)
  return vertical
    ? { ...bar, y: bar.y + index * ROW, height: ROW }
    : { ...bar, x: bar.x + index * TAB, width: TAB }
}

/** Gives the app's elements their boxes, in a 1280 by 720 window. */
export function layOutWindow(width = 1280, height = 720): void {
  Object.assign(window, { innerWidth: width, innerHeight: height })
  const original = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const rect = rectOf(this)
    return rect
      ? new DOMRect(rect.x, rect.y, rect.width, rect.height)
      : original.call(this)
  }
}

const POINTER = { pointerId: 1, isPrimary: true, pointerType: "mouse" }

export interface HeldTab {
  move: (x: number, y: number) => void
  drop: () => void
}

/** Presses a tab and drags it, without letting go. */
export function pickUp(tab: HTMLElement): HeldTab {
  const box = tab.getBoundingClientRect()
  let at = { clientX: box.x + 10, clientY: box.y + 10 }
  fireEvent.pointerDown(tab, { ...POINTER, ...at, button: 0, buttons: 1 })
  const move = (x: number, y: number) => {
    at = { clientX: x, clientY: y }
    fireEvent.pointerMove(tab, { ...POINTER, ...at, buttons: 1 })
  }
  move(at.clientX + 6, at.clientY)
  return {
    move,
    drop: () => {
      // The release lands on the shield, or on the tab that holds the pointer.
      act(() => {
        fireEvent.pointerUp(tab, { ...POINTER, ...at, button: 0, buttons: 0 })
      })
    },
  }
}

export type DropPlace =
  | { strip: HTMLElement; index: number }
  | { panel: HTMLElement; at: "left" | "right" | "top" | "bottom" | "centre" }
  | { edge: SidebarEdge }

/** The point of the window a place is dropped on. */
export function pointOf(place: DropPlace): { x: number; y: number } {
  if ("strip" in place) {
    const tablist = within(place.strip).getByRole("tablist")
    const bar = tablist.getBoundingClientRect()
    const vertical = tablist.getAttribute("aria-orientation") === "vertical"
    return vertical
      ? { x: bar.x + RIBBON / 2, y: bar.y + place.index * ROW + 2 }
      : { x: bar.x + place.index * TAB + 2, y: bar.y + 10 }
  }
  if ("panel" in place) {
    const { x, y, width, height } = panelRect(place.panel)
    const area = place.panel.closest("[data-tiles='left']")
      ? { x, y, width, height }
      : { x, y: y + BAR, width, height: height - BAR }
    const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 }
    switch (place.at) {
      case "left":
        return { ...middle, x: area.x + 24 }
      case "right":
        return { ...middle, x: area.x + area.width - 24 }
      case "top":
        return { ...middle, y: area.y + 4 }
      case "bottom":
        return { ...middle, y: area.y + area.height - 24 }
      default:
        return middle
    }
  }
  const { innerWidth: width, innerHeight: height } = window
  switch (place.edge) {
    case "left":
      return { x: 2, y: height - 60 }
    case "right":
      return { x: width - 2, y: height / 2 }
    case "top":
      return { x: width / 2, y: 2 }
    case "bottom":
      return { x: width / 2, y: height - 2 }
  }
}

/** Drags a tab to `place` and drops it there. */
export function dragTab(tab: HTMLElement, place: DropPlace): void {
  const held = pickUp(tab)
  const { x, y } = pointOf(place)
  held.move(x, y)
  held.drop()
}
