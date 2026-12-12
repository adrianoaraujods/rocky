import { cn } from "@rocky/ui/lib/utils"
import { ChevronsLeftIcon, ChevronsRightIcon } from "lucide-react"
import { type ReactNode } from "react"

import { SIDEBAR_TOOLS, type Panel, type ToolId } from "./layout.ts"

export type ToolSidebarProps = {
  /** Desktop: whether the sidebar is collapsed to its edge handle. */
  collapsed: boolean
  /** The sidebar's ordinary panel, holding the permanent tool tabs. */
  panel: Panel
  /** Shows the tool `toolId` in the sidebar. */
  onActivateTool: (toolId: ToolId) => void
  /** Toggles between the sidebar and its edge handle (desktop). */
  onToggleCollapsed: () => void
  /** Whether the screen is too narrow for a fixed sidebar. */
  narrow: boolean
  /** Narrow screens: whether the sidebar's drawer is open. */
  drawerOpen: boolean
  /** Opens the sidebar's drawer (narrow screens). */
  onOpenDrawer: () => void
  /** Closes the sidebar's drawer (narrow screens). */
  onCloseDrawer: () => void
  /** The active tool's content. */
  children: ReactNode
}

/** The panel's permanent tool tabs as a vertical tablist. The fixed tool
 * instances have no close or move controls. */
function ToolRail({
  panel,
  onActivateTool,
}: {
  panel: Panel
  onActivateTool: (toolId: ToolId) => void
}) {
  return (
    <div
      role="tablist"
      aria-label="Tools"
      aria-orientation="vertical"
      className="flex shrink-0 flex-col gap-1 border-r p-1"
    >
      {panel.tabs.map((tab) => {
        const { content } = tab
        if (content.type !== "tool") return null
        const tool = SIDEBAR_TOOLS.find(
          (candidate) => candidate.id === content.toolId,
        )
        if (!tool) return null
        const selected = tab.id === panel.activeTabId
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={tool.label}
            title={tool.label}
            onClick={() => onActivateTool(content.toolId)}
            className={cn(
              "flex size-8 items-center justify-center rounded-md",
              selected
                ? "bg-muted font-medium"
                : "text-muted-foreground hover:bg-muted/50",
            )}
          >
            <tool.icon className="size-4" aria-hidden />
          </button>
        )
      })}
    </div>
  )
}

/**
 * The left sidebar: its fixed tools as vertical tabs over the active
 * tool's content, with an edge handle that collapses and expands it. On
 * narrow screens it is instead a drawer, opened by a button at the edge
 * and closed after picking a note. The content stays mounted while
 * hidden, so the tool's state (the open vault, drafts) survives.
 */
export function ToolSidebar({
  collapsed,
  panel,
  onActivateTool,
  onToggleCollapsed,
  narrow,
  drawerOpen,
  onOpenDrawer,
  onCloseDrawer,
  children,
}: ToolSidebarProps) {
  const visible = narrow ? drawerOpen : !collapsed
  return (
    <>
      {narrow && !drawerOpen && (
        <div className="flex shrink-0 flex-col border-r">
          <button
            type="button"
            aria-label="Open sidebar"
            title="Open sidebar"
            onClick={onOpenDrawer}
            className="hover:bg-muted/50 flex w-6 items-start justify-center pt-2"
          >
            <ChevronsRightIcon className="size-4" aria-hidden />
          </button>
        </div>
      )}
      <div
        hidden={!visible}
        className={cn(
          "flex shrink-0",
          narrow && drawerOpen && "fixed inset-0 z-40",
          !visible && "hidden",
        )}
      >
        {narrow && drawerOpen && (
          <button
            type="button"
            aria-label="Close sidebar"
            title="Close sidebar"
            onClick={onCloseDrawer}
            className="absolute inset-0 bg-black/30"
          />
        )}
        <div
          role="region"
          aria-label="Left sidebar panel"
          className={cn(
            "flex",
            narrow && "bg-background absolute inset-y-0 left-0 shadow-xl",
          )}
        >
          <ToolRail panel={panel} onActivateTool={onActivateTool} />
          {children}
        </div>
        {!narrow && !collapsed && (
          <button
            type="button"
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            onClick={onToggleCollapsed}
            className="hover:bg-muted/50 flex w-6 items-start justify-center pt-2"
          >
            <ChevronsLeftIcon className="size-4" aria-hidden />
          </button>
        )}
      </div>
      {!narrow && collapsed && (
        <div className="flex shrink-0 flex-col border-r">
          <button
            type="button"
            aria-label="Expand sidebar"
            title="Expand sidebar"
            onClick={onToggleCollapsed}
            className="hover:bg-muted/50 flex w-6 items-center justify-center py-2"
          >
            <ChevronsRightIcon className="size-4" aria-hidden />
          </button>
        </div>
      )}
    </>
  )
}
