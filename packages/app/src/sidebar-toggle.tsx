import { Button } from "@rocky/ui/components/button"
import { cn } from "@rocky/ui/lib/utils"
import type { CSSProperties } from "react"
import {
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PanelTopIcon,
} from "lucide-react"

import type { SidebarEdge } from "./layout.ts"

export const EDGE_ICONS = {
  left: PanelLeftIcon,
  right: PanelRightIcon,
  top: PanelTopIcon,
  bottom: PanelBottomIcon,
}

/** The room `SidebarToggles` takes at the end of the window's top row. */
export function togglesWidth(count: number): number {
  return count === 0 ? 0 : count * 28 + 8
}

/**
 * The button that collapses and expands one sidebar. It stays where it is and
 * stays the same button, so a second click (or key press) undoes the first.
 */
export function SidebarToggle({
  edge,
  collapsed,
  shortcut,
  onToggle,
}: {
  edge: SidebarEdge
  collapsed: boolean
  /** The keybind that does the same, as shown: `Ctrl+B`. */
  shortcut?: string
  onToggle: () => void
}) {
  const Icon = EDGE_ICONS[edge]
  // The left sidebar was the only one once, and its controls keep their names.
  const name = edge === "left" ? "sidebar" : `${edge} sidebar`
  const label = `${collapsed ? "Expand" : "Collapse"} ${name}`
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-expanded={!collapsed}
      aria-keyshortcuts={shortcut?.replace("Ctrl", "Control")}
      title={shortcut ? `${label} (${shortcut})` : label}
      onClick={onToggle}
      className={cn(
        // Open is the usual state, so it is not drawn as pressed.
        "aria-expanded:not-hover:bg-transparent",
        collapsed && "text-muted-foreground",
      )}
    >
      <Icon aria-hidden />
    </Button>
  )
}

/** The toggles of every sidebar but the left one, whose is in the ribbon. */
export function SidebarToggles({
  sidebars,
  endInset = 0,
  shortcutOf,
  onToggle,
}: {
  sidebars: readonly { edge: SidebarEdge; collapsed: boolean }[]
  /** Room kept free after them, for the window's own controls. */
  endInset?: number
  shortcutOf: (edge: SidebarEdge) => string | undefined
  onToggle: (edge: SidebarEdge) => void
}) {
  if (sidebars.length === 0) return null
  return (
    <div
      className="absolute top-0 right-(--end-inset) z-10 flex h-10 items-center pr-2"
      style={{ "--end-inset": `${endInset}px` } as CSSProperties}
    >
      {sidebars.map(({ edge, collapsed }) => (
        <SidebarToggle
          key={edge}
          edge={edge}
          collapsed={collapsed}
          shortcut={shortcutOf(edge)}
          onToggle={() => onToggle(edge)}
        />
      ))}
    </div>
  )
}
