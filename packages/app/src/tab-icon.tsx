import {
  FolderTreeIcon,
  GlobeIcon,
  LinkIcon,
  ListTreeIcon,
  SearchIcon,
  SquareDashedIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "lucide-react"
import { createElement } from "react"

import { notePathOf, type Tab } from "./layout.ts"
import { NoteIcon } from "./note-icons.tsx"

/** The icon of what a tab holds. */
export function TabIcon({ tab, className }: { tab: Tab; className?: string }) {
  const icon = iconOf(tab)
  if (icon) return createElement(icon, { "aria-hidden": true, className })
  const path = notePathOf(tab)
  return (
    <NoteIcon path={path} file={path === undefined} className={className} />
  )
}

/** None for a file, whose icon is that of the note in it, if one. */
function iconOf(tab: Tab) {
  switch (tab.content.type) {
    case "note":
    case "plugin-file":
      return undefined
    case "terminal":
      return SquareTerminalIcon
    case "web-page":
      return GlobeIcon
    case "new-tab":
      return SquareDashedIcon
    case "tool":
      switch (tab.content.toolId) {
        case "files":
          return FolderTreeIcon
        case "search":
          return SearchIcon
        case "backlinks":
          return LinkIcon
        case "toc":
          return ListTreeIcon
        default:
          return WrenchIcon
      }
  }
}
