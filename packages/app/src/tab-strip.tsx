import { Button } from "@rocky/ui/components/button"
import { ContextMenu, ContextMenuItem } from "@rocky/ui/components/context-menu"
import { Tooltip, TooltipProvider } from "@rocky/ui/components/tooltip"
import { cn } from "@rocky/ui/lib/utils"
import { Columns2Icon, XIcon } from "lucide-react"
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import {
  type LayoutAction,
  type Panel,
  type SidebarEdge,
  type Tab,
  tabTitle,
  type ToolDefault,
} from "./layout.ts"
import { TabIcon } from "./tab-icon.tsx"
import { tabHint } from "./tab-label.ts"

export type TabStripProps = {
  panel: Panel
  /** The sidebar edge the panel is on; omitted for the main zone. */
  edge?: SidebarEdge
  /** The tab list's accessible name. */
  label: string
  tools?: readonly ToolDefault[]
  /** Tells apart the tabs of files with one name, by tab id (`tabDetails`). */
  details?: ReadonlyMap<string, string>
  /** Whether the strip's panel is the focused one. */
  focused: boolean
  /** The element id of the active tab, which names the panel's content. */
  activeTabElementId: string
  /** The element id of the content the active tab shows. */
  contentId: string
  /** The tab being dragged, wherever it is; its tab here is dimmed. */
  draggedTabId?: string
  dispatch: (action: LayoutAction) => void
  /** A press on a tab, which becomes a drag once the pointer moves. */
  onPressTab: (event: PointerEvent<HTMLElement>, tabId: string) => void
  onActivate: (panelId: string, tabId: string) => void
}

/** The menu open on a tab, and where. */
type TabMenu = {
  tabId: string
  anchor: { x: number; y: number } | Element
}

function isClosable(tab: Tab): boolean {
  return !(tab.content.type === "tool" && tab.content.permanent)
}

/** Gives the keyboard to the panel that has the app's focus. */
function focusCurrentPanel() {
  const panel = document.querySelector<HTMLElement>('[data-focused="true"]')
  const tab = panel?.querySelector<HTMLElement>(
    '[role="tab"][aria-selected="true"]',
  )
  ;(tab ?? panel)?.focus()
}

/**
 * A panel's tabs. In the left and right sidebars they are a narrow rail of
 * icons, where only what the user opened also has its name, running down;
 * everywhere else they are a row along the top (ADR-0028).
 *
 * One tab is in the tab order. The arrow keys move among the rest without
 * showing them, Enter shows one, Delete closes it and Ctrl+Shift with an
 * arrow moves it. Right-clicking a tab, or Shift+F10, lists those actions.
 */
export function TabStrip({
  panel,
  edge,
  label,
  tools,
  details,
  focused,
  activeTabElementId,
  contentId,
  draggedTabId,
  dispatch,
  onPressTab,
  onActivate,
}: TabStripProps) {
  const vertical = edge === "left" || edge === "right"
  const { tabs, activeTabId } = panel
  const moveKeys = vertical
    ? "Control+Shift+ArrowUp Control+Shift+ArrowDown"
    : "Control+Shift+ArrowLeft Control+Shift+ArrowRight"
  const stripId = useId()
  const list = useRef<HTMLDivElement>(null)
  // The tab the arrow keys reached; the active one when focus is elsewhere.
  const [reached, setReached] = useState<string>()
  const [menu, setMenu] = useState<TabMenu>()
  // The menu's last tab, for the focus to go back to once it has closed.
  const menuFor = useRef<string>(undefined)
  // Whether tabs are scrolled past each end; nothing else says so.
  const [more, setMore] = useState({ before: false, after: false })
  const tabStop =
    [reached, activeTabId].find(
      (id) => id !== undefined && tabs.some((tab) => tab.id === id),
    ) ?? tabs[0]?.id
  // A page in a native view is above the document, and would cover ours.
  const nativeTooltips =
    tabs.find((tab) => tab.id === activeTabId)?.content.type === "web-page"

  const itemOf = useCallback(
    (tabId: string) =>
      list.current?.querySelector<HTMLElement>(
        `[data-tab-id="${CSS.escape(tabId)}"]`,
      ),
    [],
  )
  const buttonOf = (tabId: string) =>
    itemOf(tabId)?.querySelector<HTMLElement>('[role="tab"]')

  /** Scrolls the strip, and nothing around it, until the tab is whole. */
  const reveal = useCallback(
    (tabId: string | undefined) => {
      const view = list.current
      const item = tabId === undefined ? undefined : itemOf(tabId)
      if (!view || !item) return
      const outer = view.getBoundingClientRect()
      const inner = item.getBoundingClientRect()
      const by = (start: number, end: number) =>
        start < 0 ? start : Math.max(0, Math.min(end, start))
      view.scrollLeft += by(inner.left - outer.left, inner.right - outer.right)
      view.scrollTop += by(inner.top - outer.top, inner.bottom - outer.bottom)
    },
    [itemOf],
  )

  const lookPastEnds = useCallback(() => {
    const view = list.current
    if (!view) return
    const [at, room] = vertical
      ? [view.scrollTop, view.scrollHeight - view.clientHeight]
      : [view.scrollLeft, view.scrollWidth - view.clientWidth]
    const [before, after] = [at > 1, at < room - 1]
    setMore((was) =>
      was.before === before && was.after === after ? was : { before, after },
    )
  }, [vertical])

  useLayoutEffect(() => {
    reveal(activeTabId)
    lookPastEnds()
    // `tabs` is a trigger: tabs opening or moving can push it out of sight,
    // and opening the note that already shows asks for its tab again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [reveal, lookPastEnds, activeTabId, tabs])
  useEffect(() => {
    if (!list.current || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      reveal(activeTabId)
      lookPastEnds()
    })
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [reveal, lookPastEnds, activeTabId])

  // Closing the tab that holds the keyboard focus would drop the focus on the
  // page. It goes to the tab that shows instead, here or, when the panel went
  // away with its last tab, in the panel that took over.
  const closing = useRef<string>(undefined)
  useEffect(() => {
    const gone = closing.current
    if (gone === undefined || tabs.some((tab) => tab.id === gone)) return
    closing.current = undefined
    focusCurrentPanel()
  }, [tabs])
  useEffect(
    () => () => {
      if (closing.current !== undefined) queueMicrotask(focusCurrentPanel)
    },
    [],
  )

  function openMenu(next: TabMenu) {
    menuFor.current = next.tabId
    setMenu(next)
  }

  function close(tab: Tab) {
    if (!isClosable(tab)) return
    if (
      menu?.tabId === tab.id ||
      itemOf(tab.id)?.contains(document.activeElement)
    ) {
      closing.current = tab.id
    }
    dispatch({ type: "closeTab", tabId: tab.id })
  }

  function move(tabId: string, by: -1 | 1) {
    const toIndex = tabs.findIndex((tab) => tab.id === tabId) + by
    if (toIndex < 0 || toIndex >= tabs.length) return
    dispatch({ type: "reorderTab", panelId: panel.id, tabId, toIndex })
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>, tab: Tab) {
    const at = tabs.indexOf(tab)
    const [previous, next] = vertical
      ? ["ArrowUp", "ArrowDown"]
      : ["ArrowLeft", "ArrowRight"]
    const step = event.key === next ? 1 : event.key === previous ? -1 : 0
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey
    if (step !== 0 && (event.ctrlKey || event.metaKey) && event.shiftKey) {
      move(tab.id, step)
    } else if (event.key === "F10" && event.shiftKey && plain) {
      openMenu({ tabId: tab.id, anchor: event.currentTarget })
    } else if (!plain || event.shiftKey) {
      return
    } else if (event.key === "Delete") {
      close(tab)
    } else {
      const to =
        step !== 0
          ? tabs[(at + step + tabs.length) % tabs.length]
          : event.key === "Home"
            ? tabs[0]
            : event.key === "End"
              ? tabs.at(-1)
              : undefined
      if (!to) return
      buttonOf(to.id)?.focus({ preventScroll: true })
      reveal(to.id)
    }
    event.preventDefault()
  }

  function onContextMenu(event: MouseEvent<HTMLElement>, tabId: string) {
    // A finger that holds a tab is dragging it, which prevents its menu.
    if (event.defaultPrevented) return
    event.preventDefault()
    openMenu({
      tabId,
      anchor:
        // The keyboard's menu key has no pointer.
        event.clientX === 0 && event.clientY === 0
          ? event.currentTarget
          : { x: event.clientX, y: event.clientY },
    })
  }

  const menuTab = tabs.find((tab) => tab.id === menu?.tabId)
  const menuIndex = menuTab ? tabs.indexOf(menuTab) : -1

  return (
    <header
      data-strip={panel.id}
      className={cn(
        "bg-muted/50 relative flex shrink-0",
        vertical ? "w-9 flex-col" : "h-9 items-stretch",
        edge === "right" && "order-2",
      )}
    >
      {/* The line to the content; the active tab lies over it. */}
      <span
        aria-hidden
        className={cn(
          "bg-border absolute",
          vertical ? "inset-y-0 w-px" : "inset-x-0 bottom-0 h-px",
          edge === "left" && "right-0",
          edge === "right" && "left-0",
        )}
      />
      <TooltipProvider>
        <div className="relative flex min-h-0 min-w-0 flex-1">
          <div
            ref={list}
            role="tablist"
            aria-label={label}
            aria-orientation={vertical ? "vertical" : "horizontal"}
            className={cn(
              "flex min-h-0 min-w-0 flex-1",
              vertical
                ? "flex-col overflow-x-hidden overflow-y-auto"
                : "overflow-x-auto overflow-y-hidden",
            )}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setReached(undefined)
              }
            }}
            onScroll={lookPastEnds}
            onWheel={(event) => {
              // A mouse wheel turns one way; the row scrolls the other.
              if (!vertical && event.deltaX === 0) {
                event.currentTarget.scrollLeft += event.deltaY
              }
            }}
          >
            {tabs.map((tab, index) => {
              const title = tabTitle(tab, tools)
              const detail = details?.get(tab.id)
              const hint = tabHint(tab)
              const selected = tab.id === activeTabId
              const closable = isClosable(tab)
              // In a rail, a tool's icon is enough; what the user opened needs
              // its name, as every note has the same icon.
              const iconOnly = vertical && !closable
              const extraDetail = tab.content.type === "tool" ? hint : undefined
              const secondary = detail ?? extraDetail
              return (
                <div
                  key={tab.id}
                  data-tab-id={tab.id}
                  role="presentation"
                  className={cn(
                    "group/tab relative flex",
                    vertical ? "border-b" : "max-w-60 border-r",
                    iconOnly && "h-9 shrink-0",
                    // What tells two tabs apart keeps room beside the title.
                    vertical &&
                      !iconOnly &&
                      (secondary ? "max-h-64 min-h-44" : "max-h-52 min-h-36"),
                    !vertical && (secondary ? "min-w-44" : "min-w-32"),
                    tab.id === draggedTabId && "opacity-40",
                  )}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return
                    event.preventDefault()
                    close(tab)
                  }}
                  onContextMenu={(event) => onContextMenu(event, tab.id)}
                >
                  <Tooltip
                    side={
                      edge === "left"
                        ? "right"
                        : edge === "right"
                          ? "left"
                          : "bottom"
                    }
                    disabled={
                      nativeTooltips ||
                      menu !== undefined ||
                      draggedTabId !== undefined
                    }
                    content={
                      <>
                        <span className="block font-medium">{title}</span>
                        {hint && (
                          <span className="text-muted-foreground block">
                            {hint}
                          </span>
                        )}
                      </>
                    }
                  >
                    <button
                      type="button"
                      role="tab"
                      id={selected ? activeTabElementId : undefined}
                      aria-selected={selected}
                      aria-controls={selected ? contentId : undefined}
                      aria-haspopup="menu"
                      aria-describedby={
                        extraDetail && `${stripId}-detail-${index}`
                      }
                      aria-keyshortcuts={
                        closable ? `${moveKeys} Delete` : moveKeys
                      }
                      tabIndex={tab.id === tabStop ? 0 : -1}
                      title={
                        nativeTooltips
                          ? [title, hint].filter(Boolean).join("\n")
                          : undefined
                      }
                      onFocus={() => setReached(tab.id)}
                      onKeyDown={(event) => onKeyDown(event, tab)}
                      onPointerDown={(event) => onPressTab(event, tab.id)}
                      onClick={() => onActivate(panel.id, tab.id)}
                      className={cn(
                        "focus-visible:ring-ring flex min-h-0 min-w-0 flex-1 items-center gap-1.5 text-sm outline-none select-none focus-visible:ring-2 focus-visible:ring-inset",
                        vertical ? "flex-col" : "px-2",
                        iconOnly && "justify-center",
                        vertical && !iconOnly && "pt-2.5 pb-8",
                        !vertical && closable && "pr-8",
                        selected
                          ? "bg-background text-foreground"
                          : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                      )}
                    >
                      <TabIcon tab={tab} className="size-4 shrink-0" />
                      <span
                        className={cn(
                          iconOnly
                            ? "sr-only"
                            : "flex min-h-0 min-w-0 gap-1 text-left",
                          vertical && !iconOnly && "text-downwards",
                        )}
                      >
                        <span className="min-h-0 min-w-0 truncate">
                          {title}
                        </span>
                        {secondary && (
                          <>
                            {" "}
                            <span
                              // A tool's is its description, not its name.
                              id={extraDetail && `${stripId}-detail-${index}`}
                              aria-hidden={extraDetail ? true : undefined}
                              className="text-muted-foreground min-h-0 min-w-0 truncate"
                            >
                              {secondary}
                            </span>
                          </>
                        )}
                      </span>
                    </button>
                  </Tooltip>
                  {selected && (
                    <span
                      aria-hidden
                      data-tab-marker={focused ? "focused" : "resting"}
                      className={cn(
                        "pointer-events-none absolute",
                        vertical ? "inset-y-0 w-0.5" : "inset-x-0 top-0 h-0.5",
                        edge === "right" ? "right-0" : "left-0",
                        focused ? "bg-primary" : "bg-foreground/20",
                      )}
                    />
                  )}
                  {closable && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      // Out of the tab order: Delete closes the focused tab.
                      tabIndex={-1}
                      aria-label={`Close ${title}`}
                      title={`Close ${title}`}
                      onClick={() => close(tab)}
                      className={cn(
                        "absolute",
                        vertical
                          ? "inset-x-0 bottom-1 mx-auto"
                          : "inset-y-0 right-1 my-auto",
                        // Its place is kept, so showing it moves nothing. While
                        // hidden it lets taps through to its tab.
                        !selected &&
                          "pointer-events-none opacity-0 group-focus-within/tab:pointer-events-auto group-focus-within/tab:opacity-100 group-hover/tab:pointer-events-auto group-hover/tab:opacity-100",
                      )}
                    >
                      <XIcon aria-hidden />
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
          {(["before", "after"] as const).map(
            (end) =>
              more[end] && (
                <span
                  key={end}
                  aria-hidden
                  data-more-tabs={end}
                  className={cn(
                    "to-foreground/15 pointer-events-none absolute from-transparent",
                    vertical ? "inset-x-0 h-4" : "inset-y-0 w-4",
                    end === "before"
                      ? vertical
                        ? "top-0 bg-linear-to-t"
                        : "left-0 bg-linear-to-l"
                      : vertical
                        ? "bottom-0 bg-linear-to-b"
                        : "right-0 bg-linear-to-r",
                  )}
                />
              ),
          )}
        </div>
      </TooltipProvider>
      {!edge && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Split panel"
          title="Split panel"
          className="mx-1.5 self-center"
          onClick={() => dispatch({ type: "splitPanel" })}
        >
          <Columns2Icon aria-hidden />
        </Button>
      )}
      <ContextMenu
        open={menuTab !== undefined}
        onOpenChange={(open) => !open && setMenu(undefined)}
        label={menuTab ? `${tabTitle(menuTab, tools)} tab` : ""}
        anchor={menu?.anchor}
        // A closed tab has nothing to focus; `closing` picks the next one.
        finalFocus={() =>
          (menuFor.current && buttonOf(menuFor.current)) || false
        }
      >
        {menuTab && (
          <>
            <ContextMenuItem
              disabled={menuIndex === 0}
              shortcut={vertical ? "Ctrl+Shift+↑" : "Ctrl+Shift+←"}
              onClick={() => move(menuTab.id, -1)}
            >
              {vertical ? "Move up" : "Move left"}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={menuIndex === tabs.length - 1}
              shortcut={vertical ? "Ctrl+Shift+↓" : "Ctrl+Shift+→"}
              onClick={() => move(menuTab.id, 1)}
            >
              {vertical ? "Move down" : "Move right"}
            </ContextMenuItem>
            {isClosable(menuTab) && (
              <ContextMenuItem shortcut="Delete" onClick={() => close(menuTab)}>
                Close
              </ContextMenuItem>
            )}
          </>
        )}
      </ContextMenu>
    </header>
  )
}
