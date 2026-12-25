import { useCallback, useState } from "react"

import type { LayoutState, SidebarEdge } from "./layout.ts"

/** What covers a phone's screen: one sidebar's drawer, or the tab switcher. */
type Cover = { edge: SidebarEdge; still: boolean } | "tabs" | undefined

export type PhoneLayout = {
  /** The main panel on screen: the one that last had the focus. */
  shownPanelId: string
  drawer: SidebarEdge | undefined
  /** The drawer opens in place, without sliding. */
  still: boolean
  switcherOpen: boolean
  /** Whether something is open over the app. */
  covered: boolean
  openDrawer: (edge: SidebarEdge, still?: boolean) => void
  openSwitcher: () => void
  close: () => void
}

/**
 * What a phone shows of the layout (ADR-0028). None of it is part of the
 * saved layout: widening the window shows the same zones again.
 */
export function usePhoneLayout(
  state: LayoutState,
  narrow: boolean,
): PhoneLayout {
  const [cover, setCover] = useState<Cover>()
  const [lastShown, setLastShown] = useState(state.focusedPanelId)
  const { panels } = state.main
  const find = (id: string) => panels.find((panel) => panel.id === id)?.id
  // A note in a drawer can have the focus; the main zone stays as it was.
  const shownPanelId =
    find(state.focusedPanelId) ?? find(lastShown) ?? panels[0].id
  if (shownPanelId !== lastShown) setLastShown(shownPanelId)

  const drawer =
    cover && cover !== "tabs" && state.sidebars[cover.edge]
      ? cover.edge
      : undefined
  const [lastDrawer, setLastDrawer] = useState(drawer)
  if (drawer !== lastDrawer) setLastDrawer(drawer)
  // A sidebar whose last tab left takes its drawer with it. One that is not
  // there yet is on its way: a drop can wait for a drawing to save.
  const gone =
    cover !== undefined &&
    cover !== "tabs" &&
    !drawer &&
    lastDrawer === cover.edge
  // A wide window has no covers, and coming back does not bring one up.
  if (cover && (!narrow || gone)) setCover(undefined)

  const openDrawer = useCallback(
    (edge: SidebarEdge, still = false) => setCover({ edge, still }),
    [],
  )
  const openSwitcher = useCallback(() => setCover("tabs"), [])
  const close = useCallback(() => setCover(undefined), [])
  return {
    shownPanelId,
    drawer: narrow ? drawer : undefined,
    still: cover !== undefined && cover !== "tabs" && cover.still,
    switcherOpen: narrow && cover === "tabs",
    covered: narrow && (drawer !== undefined || cover === "tabs"),
    openDrawer,
    openSwitcher,
    close,
  }
}
