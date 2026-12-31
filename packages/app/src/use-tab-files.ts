import type { RefObject } from "react"

import { layoutPanels, type LayoutState, type Tab } from "./layout.ts"
import type { PropertyAdds } from "./use-add-property.ts"
import type { SidebarActions } from "./vault-sidebar.tsx"

/**
 * What a tab's menu does with the file of a tab. `opener` has the focus after
 * a dialog.
 */
export type TabFiles = {
  rename: (path: string, opener?: HTMLElement) => void
  move: (path: string, opener?: HTMLElement) => void
  reveal: (path: string) => void
  remove: (path: string) => void
  /** Shows the tab, with the focus on the empty property of its file. */
  addProperty: (tab: Tab) => void
}

/** Called on every render of the app, whose `layout` it sees. */
export function useTabFiles({
  layout,
  sidebarActions,
  showTool,
  activateTab,
  adds,
}: {
  layout: LayoutState
  sidebarActions: RefObject<SidebarActions | undefined>
  showTool: (toolId: string, then?: () => void) => void
  activateTab: (panelId: string, tabId: string) => Promise<void>
  adds: PropertyAdds
}): TabFiles {
  return {
    rename: (path, opener) => sidebarActions.current?.renameEntry(path, opener),
    move: (path, opener) =>
      showTool("files", () => sidebarActions.current?.moveEntry(path, opener)),
    reveal: (path) =>
      showTool("files", () => sidebarActions.current?.showEntry(path)),
    remove: (path) => void sidebarActions.current?.trashEntry(path),
    addProperty(tab) {
      const panel = layoutPanels(layout).find(({ tabs }) =>
        tabs.some(({ id }) => id === tab.id),
      )
      if (panel && panel.activeTabId !== tab.id)
        void activateTab(panel.id, tab.id)
      adds.ask(tab.id)
    },
  }
}
