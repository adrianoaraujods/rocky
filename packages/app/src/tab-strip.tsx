import { Button } from "@rocky/ui/components/button"
import { ContextMenu, ContextMenuItem } from "@rocky/ui/components/context-menu"
import { Tooltip, TooltipProvider } from "@rocky/ui/components/tooltip"
import { cn } from "@rocky/ui/lib/utils"
import { PlusIcon, XIcon } from "lucide-react"
import {
  type CSSProperties,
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

import { ExportPdfItem } from "./file-menu.tsx"
import {
  type LayoutAction,
  type LayoutState,
  type Panel,
  type SidebarEdge,
  isClosable,
  NEW_TAB_TITLE,
  type Tab,
  tabTitle,
  type ToolDefault,
} from "./layout.ts"
import { StripArrow } from "./strip-arrow.tsx"
import { TabIcon } from "./tab-icon.tsx"
import { tabHint } from "./tab-label.ts"
import { windowDrag } from "./window-frame.tsx"
import { MoveToWindowItems } from "./windows/use-tab-moves.tsx"

export type TabStripProps = {
  panel: Panel
  /** The main zone's panels, whose last New tab cannot be closed. */
  mainPanels: readonly Panel[]
  /** The sidebar edge the panel is on; omitted for the main zone. */
  edge?: SidebarEdge
  /** The tab list's accessible name. */
  label: string
  tools?: readonly ToolDefault[]
  /** Tells apart the tabs of files with one name, by tab id (`tabDetails`). */
  details?: ReadonlyMap<string, string>
  /** Whether the strip's panel is the focused one. */
  focused: boolean
  /** Whether the panel is hidden, its sidebar being collapsed. */
  collapsed?: boolean
  /** Room kept free at the row's end, for the window's controls. */
  endInset?: number
  /** Whether dragging the row, past its tabs, moves the window. */
  movesWindow?: boolean
  /** The tab being dragged, wherever it is; its tab here is dimmed. */
  draggedTabId?: string
  dispatch: (action: LayoutAction) => void
  /** A press on a tab, which becomes a drag once the pointer moves. */
  onPressTab: (event: PointerEvent<HTMLElement>, tabId: string) => void
  onActivate: (panelId: string, tabId: string) => void
  /** Opens a New tab, from a button after the tabs; without it there is none. */
  onNewTab?: () => void
  /** The keybind that does the same, as shown: `Ctrl+T`. */
  newTabKeybind?: string
}

/** A little more than the space before the first tab and after the last. */
const STRIP_PADDING = 7

/** The least the arrows leave the tabs: a whole one that can be closed. */
const LEAST_VIEW = 140
/** What two arrows take, along the strip. */
const ARROWS_ROOM = 48

/** The menu open on a tab, and where. */
type TabMenu = {
  tabId: string
  anchor: { x: number; y: number } | Element
}

/** Gives the keyboard to the panel that has the app's focus. */
function focusCurrentPanel() {
  // A panel's strip says that it is focused too, as it may be in the ribbon.
  const tab = document.querySelector<HTMLElement>(
    '[data-strip][data-focused="true"] [role="tab"][aria-selected="true"]',
  )
  const panel = document.querySelector<HTMLElement>(
    'section[data-focused="true"]',
  )
  ;(tab ?? panel)?.focus()
}

/**
 * Gives a function to call as a tab opens or closes: once the layout shows it,
 * the panel in use has the keyboard. After a close, only if the tab had it.
 */
export function useFocusAfter(
  layout: LayoutState,
): (change: "open" | "close") => void {
  const changing = useRef<"open" | "close">(undefined)
  useEffect(() => {
    const change = changing.current
    if (!change) return
    changing.current = undefined
    if (change === "open" || document.activeElement === document.body)
      focusCurrentPanel()
    // Looked at again whenever another layout shows.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [layout])
  return useCallback((change) => {
    changing.current = change
  }, [])
}

/** The element id of the content a panel's active tab shows. */
export const panelContentId = (panelId: string) => `panel-content-${panelId}`
/** The element id of a panel's active tab, which names that content. */
export const activeTabElementId = (panelId: string) => `panel-tab-${panelId}`

/**
 * A panel's tabs. The left sidebar's are icons in the ribbon, where only what
 * the user opened also has its name, running down; everywhere else they are a
 * row along the top of the panel (ADR-0032).
 *
 * One tab is in the tab order. The arrow keys move among the rest without
 * showing them, Enter shows one, Delete closes it and Ctrl+Shift with an
 * arrow moves it. Right-clicking a tab, Shift+F10, or a finger that holds one
 * without dragging it, lists those actions. A temporary tab is in italics, and a
 * double click keeps it.
 */
export function TabStrip({
  panel,
  mainPanels,
  edge,
  label,
  tools,
  details,
  focused,
  collapsed = false,
  endInset = 0,
  movesWindow = false,
  draggedTabId,
  dispatch,
  onPressTab,
  onActivate,
  onNewTab,
  newTabKeybind,
}: TabStripProps) {
  const vertical = edge === "left"
  const { tabs, activeTabId: shownTabId } = panel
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
  const room = useRef<HTMLDivElement>(null)
  // Whether tabs are scrolled past each end; undefined while all of them fit.
  const [more, setMore] = useState<{ before: boolean; after: boolean }>()
  const tabStop =
    [reached, shownTabId].find(
      (id) => id !== undefined && tabs.some((tab) => tab.id === id),
    ) ?? tabs[0]?.id
  // A page in a native view is above the document, and would cover ours.
  const nativeTooltips =
    tabs.find((tab) => tab.id === shownTabId)?.content.type === "web-page"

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
    if (!view || !room.current) return
    const [at, length, shown] = vertical
      ? [view.scrollTop, view.scrollHeight, view.clientHeight]
      : [view.scrollLeft, view.scrollWidth, view.clientWidth]
    // Along the top, a strip is as long with its arrows as without: they go
    // once the tabs fit in their place too. The ribbon's strips share its
    // height, and arrows get theirs more of it. So there the tabs must fit
    // beside them, and they need more room to come than to stay; otherwise
    // they could come and go for ever.
    const there = room.current.clientHeight > shown
    const most = vertical ? shown : room.current.clientWidth
    const least = vertical
      ? LEAST_VIEW + (there ? 0 : 2 * ARROWS_ROOM)
      : LEAST_VIEW + ARROWS_ROOM
    // The space around the tabs is no tab. A strip too short for arrows still
    // scrolls with the wheel, a finger and the keyboard.
    if (length - most <= STRIP_PADDING || most < least) {
      setMore(undefined)
      return
    }
    const before = at > STRIP_PADDING
    const after = at < length - shown - STRIP_PADDING
    setMore((was) =>
      was?.before === before && was.after === after ? was : { before, after },
    )
  }, [vertical])

  useLayoutEffect(() => {
    reveal(shownTabId)
    lookPastEnds()
    // `tabs` is a trigger: tabs opening or moving can push it out of sight,
    // and opening the note that already shows asks for its tab again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [reveal, lookPastEnds, shownTabId, tabs])
  // A tab that starts to show its folder is wider.
  // oxlint-disable-next-line react/exhaustive-effect-dependencies
  useLayoutEffect(lookPastEnds, [lookPastEnds, details])
  useEffect(() => {
    if (!list.current || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      reveal(shownTabId)
      lookPastEnds()
    })
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [reveal, lookPastEnds, shownTabId])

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
  // So does a temporary tab that gave its place to another file.
  const focusedTab = useRef<string>(undefined)
  useEffect(() => {
    const id = focusedTab.current
    if (id === undefined || tabs.some((tab) => tab.id === id)) return
    focusedTab.current = undefined
    if (document.activeElement === document.body) focusCurrentPanel()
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
    if (!isClosable(tab, mainPanels)) return
    if (
      menu?.tabId === tab.id ||
      itemOf(tab.id)?.contains(document.activeElement)
    ) {
      closing.current = tab.id
    }
    dispatch({ type: "closeTab", tabId: tab.id })
  }

  function keep(tab: Tab) {
    if (tab.temporary) dispatch({ type: "keepTab", tabId: tab.id })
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
      {...windowDrag(movesWindow)}
      data-edge={edge}
      data-focused={focused || undefined}
      style={{ "--end-inset": `${endInset}px` } as CSSProperties}
      className={cn(
        "bg-chrome relative flex",
        vertical
          ? "min-h-9 w-full flex-col"
          : "h-10 shrink-0 items-stretch pr-(--end-inset)",
      )}
    >
      {/* The line to the content; the active tab lies over it. */}
      {!vertical && (
        <span
          aria-hidden
          className="bg-border absolute inset-x-0 bottom-0 h-px"
        />
      )}
      <TooltipProvider>
        <div
          ref={room}
          className={cn(
            "relative flex min-h-0 min-w-0",
            // What follows the tabs stays next to the last one.
            onNewTab ? "flex-initial" : "flex-1",
            vertical && "flex-col",
          )}
        >
          {more && (
            <StripArrow
              list={list}
              end="before"
              vertical={vertical}
              disabled={!more.before}
            />
          )}
          <div
            ref={list}
            role="tablist"
            aria-label={label}
            aria-orientation={vertical ? "vertical" : "horizontal"}
            className={cn(
              "flex min-h-0 min-w-0 flex-1",
              vertical
                ? "flex-col overflow-x-hidden overflow-y-auto"
                : "gap-0.5 overflow-x-auto overflow-y-hidden px-1.5",
            )}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setReached(undefined)
                focusedTab.current = undefined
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
              const selected = tab.id === shownTabId
              // A collapsed sidebar shows none of its tabs.
              const lit = selected && !collapsed
              const closable = isClosable(tab, mainPanels)
              // A tool's icon is enough in the ribbon, and in the narrow right
              // sidebar until it shows; what the user opened needs its name,
              // as every note has the same icon.
              const iconOnly =
                !closable && (vertical || (edge === "right" && !selected))
              const extraDetail = tab.content.type === "tool" ? hint : undefined
              const secondary = detail ?? extraDetail
              const described = tab.temporary || extraDetail !== undefined
              return (
                <div
                  key={tab.id}
                  data-tab-id={tab.id}
                  role="presentation"
                  className={cn(
                    "group/tab relative flex",
                    !vertical && "max-w-60",
                    iconOnly && "h-9 shrink-0",
                    iconOnly && !vertical && "h-full w-9",
                    // What tells two tabs apart keeps room beside the title.
                    vertical &&
                      !iconOnly &&
                      (secondary ? "max-h-64 min-h-44" : "max-h-52 min-h-36"),
                    !vertical &&
                      !iconOnly &&
                      (secondary ? "min-w-44" : closable && "min-w-32"),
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
                    side={vertical ? "right" : "bottom"}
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
                      id={selected ? activeTabElementId(panel.id) : undefined}
                      aria-selected={selected}
                      aria-controls={
                        selected ? panelContentId(panel.id) : undefined
                      }
                      aria-haspopup="menu"
                      aria-describedby={
                        described ? `${stripId}-detail-${index}` : undefined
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
                      onFocus={() => {
                        setReached(tab.id)
                        focusedTab.current = tab.id
                      }}
                      onKeyDown={(event) => onKeyDown(event, tab)}
                      onPointerDown={(event) => onPressTab(event, tab.id)}
                      onClick={() => onActivate(panel.id, tab.id)}
                      onDoubleClick={() => keep(tab)}
                      className={cn(
                        // The button reaches the window's edge, where a pointer
                        // stops by itself; what it draws is `before`, inset.
                        "relative isolate flex min-h-0 min-w-0 flex-1 items-center gap-1.5 text-sm outline-none select-none before:absolute before:-z-10",
                        "focus-visible:before:ring-ring focus-visible:before:ring-2 focus-visible:before:ring-inset",
                        vertical
                          ? "flex-col before:inset-x-1.5 before:inset-y-0.5 before:rounded-md"
                          : "px-2.5 pt-1.5 before:inset-x-0 before:top-1.5 before:bottom-0 before:rounded-t-lg",
                        iconOnly && "justify-center px-0",
                        vertical && !iconOnly && "pt-3 pb-8",
                        !vertical && closable && "pr-8",
                        lit
                          ? cn(
                              "text-foreground",
                              vertical
                                ? "before:bg-foreground/8"
                                : edge
                                  ? "before:bg-sidebar"
                                  : "before:bg-background",
                            )
                          : "text-muted-foreground hover:before:bg-foreground/5 hover:text-foreground",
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
                        <span
                          className={cn(
                            "min-h-0 min-w-0 truncate",
                            tab.temporary && "italic",
                          )}
                        >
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
                  {tab.temporary && (
                    <span hidden id={`${stripId}-detail-${index}`}>
                      Temporary tab
                    </span>
                  )}
                  {lit && (
                    <span
                      aria-hidden
                      data-tab-marker={focused ? "focused" : "resting"}
                      className={cn(
                        "pointer-events-none absolute rounded-full",
                        vertical
                          ? "inset-y-2 left-0 w-0.5"
                          : "inset-x-3 top-1.5 h-0.5",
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
                          ? "inset-x-0 bottom-1.5 mx-auto"
                          : "top-1.5 right-1 bottom-0 my-auto",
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
          {more && (
            <StripArrow
              list={list}
              end="after"
              vertical={vertical}
              disabled={!more.after}
            />
          )}
        </div>
      </TooltipProvider>
      {onNewTab && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={NEW_TAB_TITLE}
          aria-keyshortcuts={newTabKeybind?.replace("Ctrl", "Control")}
          title={
            newTabKeybind
              ? `${NEW_TAB_TITLE} (${newTabKeybind})`
              : NEW_TAB_TITLE
          }
          onClick={onNewTab}
          // The tabs before it hide too while a vault opens.
          className="text-muted-foreground relative mt-1.5 mr-0.5 shrink-0 self-center in-data-vault-opening:invisible"
        >
          <PlusIcon aria-hidden />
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
            {menuTab.temporary && (
              <ContextMenuItem onClick={() => keep(menuTab)}>
                Keep open
              </ContextMenuItem>
            )}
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
            <MoveToWindowItems tab={menuTab} />
            <ExportPdfItem tab={menuTab} />
            {isClosable(menuTab, mainPanels) && (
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
