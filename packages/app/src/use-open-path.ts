import { useState } from "react"

import { layoutPanels, type LayoutState, type Tab } from "./layout.ts"

/** The vault path of a file's tab; undefined for tools, web pages, etc. */
export function filePathOf({ content }: Tab): string | undefined {
  if (content.type === "note") return content.note.path || undefined
  if (content.type === "plugin-file" && !content.file.outside)
    return content.file.path
  return undefined
}

/**
 * The path of the file being worked on. Using a tool focuses the tool's own
 * panel, so this stays on the file last focused while it still shows.
 */
export function useOpenPath(state: LayoutState): string | undefined {
  const [last, setLast] = useState<string>()
  const showing = layoutPanels(state).flatMap((panel) => {
    const tab = panel.tabs.find((each) => each.id === panel.activeTabId)
    return tab && filePathOf(tab) ? [{ panel: panel.id, tab }] : []
  })
  const focused = showing.find(({ panel }) => panel === state.focusedPanelId)
  if (focused && focused.panel !== last) setLast(focused.panel)
  const open =
    focused ?? showing.find(({ panel }) => panel === last) ?? showing[0]
  return open && filePathOf(open.tab)
}
