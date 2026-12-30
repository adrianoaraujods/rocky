import {
  FileIcon,
  FileTextIcon,
  FolderTreeIcon,
  GlobeIcon,
  LinkIcon,
  ListTreeIcon,
  SearchIcon,
  ShapesIcon,
  SquareDashedIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "lucide-react"
import { createElement } from "react"

import { notePathOf, type Tab } from "./layout.ts"

/** The icon of what a tab holds. */
export function TabIcon({ tab, className }: { tab: Tab; className?: string }) {
  return createElement(iconOf(tab), { "aria-hidden": true, className })
}

function iconOf(tab: Tab) {
  switch (tab.content.type) {
    case "note":
      return FileTextIcon
    case "plugin-file":
      if (tab.content.documentType === "drawing" && !tab.content.source)
        return ShapesIcon
      return notePathOf(tab) ? FileTextIcon : FileIcon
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
