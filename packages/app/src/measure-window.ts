import type { SidebarEdge } from "./layout.ts"
import type { DropGeometry } from "./tab-drop.ts"
import type { Rect } from "./tiling.ts"

function rectOf(element: Element): Rect {
  const box = element.getBoundingClientRect()
  return { x: box.left, y: box.top, width: box.width, height: box.height }
}

/**
 * Measures what a tab drag needs of the window as it is on screen: the area
 * `body` the zones fill, what the main zone keeps for itself, and the tab
 * strips. `phone` is given on a narrow screen, with the open drawer if any and
 * the main panel shown.
 */
export function measureWindow(
  body: HTMLElement,
  phone?: { drawer?: SidebarEdge; shown?: string },
  /** The window gets no sidebars. */
  mainOnly = false,
): DropGeometry {
  const zone = body.querySelector('[data-tiles="main"]')
  const main = zone?.closest("main")
  const mainInsets = { top: 0, bottom: 0 }
  if (zone && main) {
    const inner = rectOf(zone)
    const outer = rectOf(main)
    mainInsets.top = inner.y - outer.y
    mainInsets.bottom = outer.y + outer.height - inner.y - inner.height
  }
  // The left sidebar's strips are in the ribbon, beside the body.
  const shell = body.closest("[data-shell]") ?? body
  const strips = [
    ...shell.querySelectorAll<HTMLElement>("[data-strip]"),
  ].flatMap((strip) => {
    const rect = rectOf(strip)
    const list = strip.querySelector('[role="tablist"]')
    // A collapsed sidebar's panels are mounted but have no size.
    if (!list || rect.width === 0) return []
    return [
      {
        panelId: strip.dataset.strip ?? "",
        rect,
        view: rectOf(list),
        vertical: list.getAttribute("aria-orientation") === "vertical",
        tabs: [...list.querySelectorAll<HTMLElement>("[data-tab-id]")].map(
          (tab) => ({ id: tab.dataset.tabId ?? "", rect: rectOf(tab) }),
        ),
      },
    ]
  })
  return {
    window: {
      x: 0,
      y: 0,
      width: window.innerWidth,
      height: window.innerHeight,
    },
    body: rectOf(body),
    mainInsets,
    narrow: phone !== undefined,
    drawer: phone?.drawer,
    shown: phone?.shown,
    strips,
    mainOnly,
  }
}
