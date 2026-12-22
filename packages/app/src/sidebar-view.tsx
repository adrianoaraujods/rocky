import { cn } from "@rocky/ui/lib/utils"
import {
  ChevronsDownIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  ChevronsUpIcon,
} from "lucide-react"
import { type CSSProperties, type ReactNode } from "react"

import type { Sidebar, SidebarEdge } from "./layout.ts"
import { SIDEBAR_HEIGHT, SIDEBAR_MAX_SHARE, SIDEBAR_WIDTH } from "./tiling.ts"

export type SidebarViewProps = {
  edge: SidebarEdge
  sidebar: Sidebar
  /** Whether the screen is too narrow for a fixed sidebar. */
  narrow: boolean
  /** Narrow screens: whether this sidebar's drawer is open. */
  drawerOpen: boolean
  /** Toggles between the sidebar and its edge handle (desktop). */
  onToggleCollapsed: () => void
  /** Opens this sidebar's drawer (narrow screens). */
  onOpenDrawer: () => void
  /** Closes this sidebar's drawer (narrow screens). */
  onCloseDrawer: () => void
  /** The sidebar's tiled panels: a `ZoneView`. */
  children: ReactNode
}

const vertical = (edge: SidebarEdge) => edge === "left" || edge === "right"

/**
 * One edge sidebar: ordinary tiled panels, with a collapse handle on desktop
 * and a drawer on narrow screens. Hidden content stays mounted so tool state
 * and pending note edits survive collapsing or closing the drawer.
 */
export function SidebarView({
  edge,
  sidebar,
  narrow,
  drawerOpen,
  onToggleCollapsed,
  onOpenDrawer,
  onCloseDrawer,
  children,
}: SidebarViewProps) {
  const isVertical = vertical(edge)
  const visible = narrow ? drawerOpen : !sidebar.collapsed
  const sizeStyle = {
    // The size `windowRects` gives it, so a drag can preview a new sidebar.
    "--sidebar-size": `min(${isVertical ? SIDEBAR_WIDTH : SIDEBAR_HEIGHT}px, ${SIDEBAR_MAX_SHARE * 100}%)`,
    "--drawer-size": isVertical ? "min(90vw, 32rem)" : "min(70svh, 32rem)",
  } as CSSProperties
  // Keep the original left-sidebar control names for its keybind and tests.
  const openLabel = edge === "left" ? "Open sidebar" : `Open ${edge} sidebar`
  const closeLabel = edge === "left" ? "Close sidebar" : `Close ${edge} sidebar`
  const collapseLabel =
    edge === "left" ? "Collapse sidebar" : `Collapse ${edge} sidebar`
  const expandLabel =
    edge === "left" ? "Expand sidebar" : `Expand ${edge} sidebar`

  const ExpandIcon =
    edge === "left"
      ? ChevronsRightIcon
      : edge === "right"
        ? ChevronsLeftIcon
        : edge === "top"
          ? ChevronsDownIcon
          : ChevronsUpIcon
  const CollapseIcon =
    edge === "left"
      ? ChevronsLeftIcon
      : edge === "right"
        ? ChevronsRightIcon
        : edge === "top"
          ? ChevronsUpIcon
          : ChevronsDownIcon

  const handle = (label: string, onClick: () => void, Icon: ExpandIconType) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "hover:bg-muted/50 flex shrink-0 items-center justify-center",
        isVertical ? "h-full w-6" : "h-6 w-full",
      )}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  )

  return (
    <>
      {((narrow && !drawerOpen) || (!narrow && sidebar.collapsed)) && (
        <div
          className={cn(
            "bg-background flex shrink-0",
            isVertical ? "flex-col" : "flex-row",
            edge === "left" && "border-r",
            edge === "right" && "border-l",
            edge === "top" && "border-b",
            edge === "bottom" && "border-t",
          )}
        >
          {handle(
            narrow ? openLabel : expandLabel,
            narrow ? onOpenDrawer : onToggleCollapsed,
            ExpandIcon,
          )}
        </div>
      )}
      <div
        hidden={!visible}
        className={cn(
          "bg-background flex min-h-0 min-w-0 shrink-0",
          isVertical ? "flex-row" : "flex-col",
          !narrow && (isVertical ? "w-(--sidebar-size)" : "h-(--sidebar-size)"),
          narrow && drawerOpen && "fixed inset-0 z-40",
          !visible && "hidden",
        )}
        style={sizeStyle}
      >
        {narrow && drawerOpen && (
          <button
            type="button"
            aria-label={closeLabel}
            title={closeLabel}
            onClick={onCloseDrawer}
            className="absolute inset-0 bg-black/30"
          />
        )}
        <div
          className={cn(
            "bg-background relative flex min-h-0 min-w-0",
            isVertical ? "flex-row" : "flex-col",
            !narrow && "size-full",
            narrow &&
              (isVertical
                ? "h-full w-(--drawer-size)"
                : "h-(--drawer-size) w-full"),
            narrow && "absolute shadow-xl",
            narrow && edge === "left" && "inset-y-0 left-0",
            narrow && edge === "right" && "inset-y-0 right-0",
            narrow && edge === "top" && "inset-x-0 top-0",
            narrow && edge === "bottom" && "inset-x-0 bottom-0",
            edge === "left" && "border-r",
            edge === "right" && "order-2 border-l",
            edge === "top" && "border-b",
            edge === "bottom" && "order-2 border-t",
          )}
          style={sizeStyle}
        >
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-1",
              isVertical ? "flex-row" : "flex-col",
            )}
          >
            {children}
          </div>
          {!narrow && handle(collapseLabel, onToggleCollapsed, CollapseIcon)}
        </div>
      </div>
    </>
  )
}

type ExpandIconType = typeof ChevronsRightIcon
