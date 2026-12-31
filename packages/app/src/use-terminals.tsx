import type { TerminalHost } from "@rocky/client"
import { type ReactNode, useEffect, useRef, useState } from "react"

import { layoutPanels, type LayoutState, type Tab } from "./layout.ts"
import type {
  MovedTerminal,
  TerminalController,
} from "./terminal-controller.ts"
import type { Theme } from "./theme.ts"

type Kit = typeof import("./terminal-kit.ts")

export type Terminals = {
  /** The content of a terminal tab. */
  render: (tab: Tab, active: boolean) => ReactNode
  /** Lets go of the terminal in the tab `tabId`: see `TerminalController`. */
  handOver: (tabId: string) => Promise<MovedTerminal | undefined>
  takeBack: (tabId: string) => Promise<void>
  /** Has the tab `tabId`, which is about to open, go on with `moved`. */
  expect: (tabId: string, moved: MovedTerminal) => void
  /** Resolves once the tab `tabId` has what `expect` told of. */
  arrived: (tabId: string) => Promise<void>
}

/**
 * Terminal tabs (issue #99). The shells and their xterm views belong to the
 * app, not to the tab components: a tab dragged to another panel remounts its
 * component and must keep its shell. A controller is made when its tab first
 * renders and disposed when the tab leaves the layout. xterm loads on the first
 * terminal, so the web build never carries it.
 */
export function useTerminals({
  host,
  layout,
  theme,
}: {
  host: TerminalHost | undefined
  layout: LayoutState
  theme: Theme
}): Terminals {
  const controllers = useRef(new Map<string, TerminalController>())
  /** Those that were in the layout: one that arrives is not there yet. */
  const placed = useRef(new Set<string>())
  const expected = useRef(new Map<string, MovedTerminal>())
  const [kit, setKit] = useState<Kit>()
  const hasTabs = layoutPanels(layout).some((panel) =>
    panel.tabs.some((tab) => tab.content.type === "terminal"),
  )
  useEffect(() => {
    if (!hasTabs || kit) return
    let cancelled = false
    void import("./terminal-kit.ts").then((loaded) => {
      if (!cancelled) setKit(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [hasTabs, kit])
  useEffect(() => {
    const live = new Set(
      layoutPanels(layout).flatMap((panel) =>
        panel.tabs
          .filter((tab) => tab.content.type === "terminal")
          .map((tab) => tab.id),
      ),
    )
    for (const id of live) placed.current.add(id)
    for (const id of placed.current) {
      if (live.has(id)) continue
      controllers.current.get(id)?.dispose()
      controllers.current.delete(id)
      placed.current.delete(id)
      expected.current.delete(id)
    }
  }, [layout])
  useEffect(() => {
    for (const controller of controllers.current.values())
      controller.setTheme(theme)
  }, [theme])
  useEffect(() => {
    const { current: all } = controllers
    return () => {
      for (const controller of all.values()) controller.dispose()
      all.clear()
    }
  }, [])

  function controllerOf(
    { createTerminalController }: Kit,
    terminals: TerminalHost,
    tabId: string,
    cwd: string,
  ): TerminalController {
    let controller = controllers.current.get(tabId)
    if (!controller) {
      controller = createTerminalController({
        host: terminals,
        cwd,
        theme,
        moved: expected.current.get(tabId),
      })
      controllers.current.set(tabId, controller)
    }
    return controller
  }

  return {
    render(tab, active) {
      if (!host || !kit || tab.content.type !== "terminal") return null
      const controller = controllerOf(kit, host, tab.id, tab.content.cwd)
      return <kit.TerminalTab controller={controller} active={active} />
    },
    handOver: async (tabId) => controllers.current.get(tabId)?.handOver(),
    takeBack: async (tabId) => controllers.current.get(tabId)?.takeBack(),
    expect: (tabId, moved) => void expected.current.set(tabId, moved),
    async arrived(tabId) {
      if (!host) throw new Error("this window has no terminals")
      const loaded = await import("./terminal-kit.ts")
      await controllerOf(loaded, host, tabId, "").arrived
    },
  }
}
