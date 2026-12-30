import { Button } from "@rocky/ui/components/button"
import { cn } from "@rocky/ui/lib/utils"
import { CheckIcon, ChevronDownIcon, XIcon } from "lucide-react"
import { type ReactNode, useEffect, useRef } from "react"

import {
  isClosable,
  onlyNewTab,
  type Panel,
  type SidebarEdge,
  type Tab,
  tabTitle,
} from "./layout.ts"
import { EDGE_ICONS } from "./sidebar-toggle.tsx"
import { TabIcon } from "./tab-icon.tsx"
import { useDrawer } from "./use-drawer.ts"

// What a phone has instead of sidebar toggles and panels side by side
// (ADR-0028): a button for each sidebar's drawer, and the tab switcher.

type Tools = readonly { id: string; name?: string }[]

/** The tab the main zone shows, and how many tabs it holds in all. */
function current(panels: readonly Panel[], shownPanelId: string) {
  const shown = panels.find((panel) => panel.id === shownPanelId)
  return {
    tab: shown?.tabs.find((tab) => tab.id === shown.activeTabId),
    count: panels.reduce((sum, panel) => sum + panel.tabs.length, 0),
  }
}

export function PhoneBar({
  edges,
  drawer,
  panels,
  shownPanelId,
  tools,
  switcherOpen,
  actions,
  onOpenDrawer,
  onOpenSwitcher,
}: {
  /** The edges that have a sidebar. */
  edges: readonly SidebarEdge[]
  drawer: SidebarEdge | undefined
  /** The main zone's panels. */
  panels: readonly Panel[]
  shownPanelId: string
  tools: Tools
  switcherOpen: boolean
  /** More buttons, before the ones of the sidebars. */
  actions?: ReactNode
  onOpenDrawer: (edge: SidebarEdge) => void
  onOpenSwitcher: () => void
}) {
  const { tab, count } = current(panels, shownPanelId)
  const title = tab ? tabTitle(tab, tools) : "No note open"
  const drawerButton = (edge: SidebarEdge): ReactNode => {
    if (!edges.includes(edge)) return null
    const Icon = EDGE_ICONS[edge]
    const label = edge === "left" ? "Open sidebar" : `Open ${edge} sidebar`
    return (
      <Button
        key={edge}
        variant="ghost"
        className="size-11"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={drawer === edge}
        onClick={() => onOpenDrawer(edge)}
      >
        <Icon className="size-5" aria-hidden />
      </Button>
    )
  }
  return (
    <div
      data-phone-bar=""
      className="bg-chrome flex shrink-0 items-center gap-0.5 p-0.5"
    >
      {drawerButton("left")}
      <Button
        variant="ghost"
        className="h-11 min-w-0 flex-1 justify-start gap-2 px-3 in-data-vault-opening:invisible"
        aria-label={`Switch tab: ${title}, ${count} open`}
        aria-haspopup="dialog"
        aria-expanded={switcherOpen}
        onClick={onOpenSwitcher}
      >
        <span className={cn("truncate", tab?.temporary && "italic")}>
          {title}
        </span>
        <ChevronDownIcon
          className="text-muted-foreground size-4 shrink-0"
          aria-hidden
        />
        <span
          aria-hidden
          className="text-muted-foreground ml-auto flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md border px-1 text-xs tabular-nums"
        >
          {count}
        </span>
      </Button>
      {actions}
      {(["top", "bottom", "right"] as const).map(drawerButton)}
    </div>
  )
}

/** Every tab of the main zone, in a sheet from the bottom of the screen. */
export function TabSheet({
  open,
  panels,
  shownPanelId,
  tools,
  onPick,
  onCloseTab,
  onClose,
}: {
  open: boolean
  panels: readonly Panel[]
  shownPanelId: string
  tools: Tools
  onPick: (panelId: string, tabId: string) => void
  onCloseTab: (tabId: string) => void
  onClose: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const scrim = useRef<HTMLButtonElement>(null)
  const shows = useDrawer({
    edge: "bottom",
    active: true,
    open,
    swipeOpens: false,
    onOpen: () => {},
    onClose,
    root,
    panel: sheet,
    scrim,
  })
  // Nothing is left to switch to once the last tab is closed.
  const nothing = onlyNewTab(panels)
  const hadTabs = useRef(!nothing)
  useEffect(() => {
    if (open && nothing && hadTabs.current) onClose()
    hadTabs.current = !nothing
  }, [open, nothing, onClose])
  useEffect(() => {
    if (!open) return
    sheet.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView?.({ block: "nearest" })
  }, [open])

  const row = (panel: Panel, tab: Tab) => {
    const title = tabTitle(tab, tools)
    const isCurrent = panel.id === shownPanelId && tab.id === panel.activeTabId
    return (
      <li key={tab.id} className="flex items-center gap-1">
        <Button
          variant="ghost"
          className={cn(
            "h-11 min-w-0 flex-1 justify-start gap-2 px-3 font-normal",
            isCurrent && "bg-muted font-medium",
          )}
          aria-current={isCurrent}
          aria-description={tab.temporary && "Temporary tab"}
          onClick={() => onPick(panel.id, tab.id)}
        >
          <TabIcon tab={tab} className="text-muted-foreground size-4" />
          <span className={cn("truncate", tab.temporary && "italic")}>
            {title}
          </span>
          {isCurrent && (
            <CheckIcon className="ml-auto size-4 shrink-0" aria-hidden />
          )}
        </Button>
        {isClosable(tab, panels) && (
          <Button
            variant="ghost"
            className="text-muted-foreground size-11"
            aria-label={`Close ${title}`}
            title={`Close ${title}`}
            onClick={() => {
              // This button goes with its tab; the focus stays in the sheet.
              sheet.current?.focus({ preventScroll: true })
              onCloseTab(tab.id)
            }}
          >
            <XIcon aria-hidden />
          </Button>
        )}
      </li>
    )
  }

  return (
    <div
      ref={root}
      hidden={!shows}
      inert={!open}
      {...(open && {
        role: "dialog",
        "aria-modal": true,
        "aria-label": "Open tabs",
      })}
      className={cn(
        "fixed inset-x-0 top-0 z-40 h-(--app-height)",
        !shows && "hidden",
      )}
    >
      <button
        ref={scrim}
        type="button"
        aria-label="Close tab switcher"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-black/30 outline-none"
      />
      <div
        ref={sheet}
        data-drawer="tabs"
        tabIndex={-1}
        className="bg-popover text-popover-foreground absolute inset-x-0 bottom-0 flex max-h-4/5 flex-col rounded-t-xl border-t pb-(--safe-bottom) shadow-xl outline-none"
      >
        <div
          aria-hidden
          className="bg-border mx-auto my-2 h-1 w-9 shrink-0 rounded-full"
        />
        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain px-2 pb-2">
          {panels
            .filter((panel) => panel.tabs.length > 0)
            .map((panel) => {
              const name = `Panel ${panels.indexOf(panel) + 1}`
              return (
                <section key={panel.id} aria-label={`Tabs in ${name}`}>
                  {panels.length > 1 && (
                    <h2 className="text-muted-foreground px-3 py-1 text-xs font-medium">
                      {name}
                    </h2>
                  )}
                  <ul>{panel.tabs.map((tab) => row(panel, tab))}</ul>
                </section>
              )
            })}
        </div>
      </div>
    </div>
  )
}
