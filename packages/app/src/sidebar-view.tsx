import { cn } from "@rocky/ui/lib/utils"
import {
  ChevronsDownIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  ChevronsUpIcon,
} from "lucide-react"
import { type CSSProperties, type ReactNode, useRef } from "react"

import { Divider } from "./divider.tsx"
import type { Sidebar, SidebarEdge } from "./layout.ts"
import {
  type Axis,
  defaultSidebarSize,
  edgeAxis,
  minimumCss,
  sidebarMinimum,
  sidebarSpan,
} from "./layout-size.ts"
import { tilesAcross, zoneTiling } from "./tiling.ts"
import { useDrawer } from "./use-drawer.ts"

export type SidebarViewProps = {
  edge: SidebarEdge
  sidebar: Sidebar
  /** How many panels the main zone shows side by side. */
  mainColumns: number
  /** The keybind that toggles this edge, as shown: `Ctrl+B`. */
  shortcut?: string
  /** Whether the screen is too narrow for a fixed sidebar. */
  narrow: boolean
  /** Narrow screens: whether this sidebar's drawer is open. */
  drawerOpen: boolean
  /** Narrow screens: whether a swipe from the edge may open the drawer now. */
  swipeOpens?: boolean
  /** Narrow screens: the drawer opens without sliding. */
  drawerStill?: boolean
  /** Toggles between the sidebar and its edge handle (desktop). */
  onToggleCollapsed: () => void
  /** Keeps new sidebar sizes in pixels; undefined for the default size. */
  onResize: (sizes: Partial<Record<SidebarEdge, number | undefined>>) => void
  /** Opens this sidebar's drawer (narrow screens). */
  onOpenDrawer: () => void
  /** Closes this sidebar's drawer (narrow screens). */
  onCloseDrawer: () => void
  /** The sidebar's tiled panels: a `ZoneView`. */
  children: ReactNode
}

/** The chevron pointing at each edge, and away from it. */
const TOWARDS = {
  left: ChevronsLeftIcon,
  right: ChevronsRightIcon,
  top: ChevronsUpIcon,
  bottom: ChevronsDownIcon,
}
const OPPOSITE = {
  left: "right",
  right: "left",
  top: "bottom",
  bottom: "top",
} as const

/** An element's size on screen along `axis`; 0 when absent or hidden. */
function pixels(element: HTMLElement | null, axis: Axis): number {
  const box = element?.getBoundingClientRect()
  return box ? (axis === "x" ? box.width : box.height) : 0
}

/**
 * One edge sidebar: ordinary tiled panels between a handle on the window's
 * edge and a divider towards the middle, or a drawer on narrow screens, where
 * a button in the app's bar (`PhoneBar`) stands in for the handle. The
 * handle stays where it is and stays the same button when the sidebar
 * collapses, so a second click (or key press) undoes the first. Hidden
 * content stays mounted so tool state and pending note edits survive
 * collapsing or closing the drawer.
 */
export function SidebarView({
  edge,
  sidebar,
  mainColumns,
  shortcut,
  narrow,
  drawerOpen,
  swipeOpens = false,
  drawerStill = false,
  onToggleCollapsed,
  onResize,
  onOpenDrawer,
  onCloseDrawer,
  children,
}: SidebarViewProps) {
  const zone = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const scrim = useRef<HTMLButtonElement>(null)
  const drawerShows = useDrawer({
    edge,
    active: narrow,
    open: drawerOpen,
    swipeOpens,
    still: drawerStill,
    onOpen: onOpenDrawer,
    onClose: onCloseDrawer,
    root: zone,
    panel,
    scrim,
  })
  const axis = edgeAxis(edge)
  const isVertical = axis === "x"
  const before = edge === "left" || edge === "top"
  const visible = narrow ? drawerShows : !sidebar.collapsed
  const collapsed = sidebar.collapsed
  // The left sidebar was the only one once, and its controls keep their names.
  const name = edge === "left" ? "sidebar" : `${edge} sidebar`
  const handleLabel = `${collapsed ? "Expand" : "Collapse"} ${name}`
  const closeLabel = `Close ${name}`
  const HandleIcon = TOWARDS[collapsed ? OPPOSITE[edge] : edge]
  const size = sidebar.size ?? defaultSidebarSize(edge)
  const columns = tilesAcross(zoneTiling(sidebar, edge), "row")

  /** The zones this one shares its axis with, as they are on screen. */
  function neighbours() {
    const element = zone.current
    const parent = element?.parentElement
    if (!element || !parent) return undefined
    const find = (key: string) =>
      parent.querySelector<HTMLElement>(`:scope > [data-zone="${key}"]`)
    const middle = find("middle")
    const opposite = find(OPPOSITE[edge])
    return {
      element,
      opposite,
      size: pixels(element, axis),
      middle: pixels(middle, axis),
      oppositeSize: pixels(opposite, axis),
      total: pixels(parent, axis),
    }
  }

  /**
   * The opposite sidebar's size, when a tight window shows it smaller than it
   * was set: it is held there, or it would grow into the room this one gives
   * and the divider would drift from the pointer.
   */
  function heldOpposite() {
    const zones = neighbours()
    if (!zones?.opposite || zones.oppositeSize === 0) return undefined
    const set = Number.parseFloat(
      zones.opposite.style.getPropertyValue("--zone-size"),
    )
    return zones.oppositeSize < set - 1
      ? Math.round(zones.oppositeSize)
      : undefined
  }

  /** The opposite size a drag has drawn, to put back when it ends. */
  const held = useRef<{ element: HTMLElement; size: string } | undefined>(
    undefined,
  )
  function preview(next: number | undefined) {
    if (next !== undefined && !held.current) {
      const opposite = neighbours()?.opposite
      const holdAt = heldOpposite()
      if (opposite && holdAt !== undefined) {
        held.current = {
          element: opposite,
          size: opposite.style.getPropertyValue("--zone-size"),
        }
        opposite.style.setProperty("--zone-size", `${holdAt}px`)
      }
    }
    if (next === undefined && held.current) {
      const { element, size: set } = held.current
      element.style.setProperty("--zone-size", set)
      held.current = undefined
    }
    zone.current?.style.setProperty("--zone-size", `${next ?? size}px`)
  }

  const handle = !narrow && (
    <button
      key="handle"
      type="button"
      aria-label={handleLabel}
      aria-expanded={visible}
      aria-keyshortcuts={shortcut?.replace("Ctrl", "Control")}
      title={shortcut ? `${handleLabel} (${shortcut})` : handleLabel}
      onClick={onToggleCollapsed}
      className={cn(
        "text-muted-foreground bg-background hover:bg-muted hover:text-foreground focus-visible:ring-ring flex shrink-0 cursor-pointer items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset",
        isVertical ? "w-6" : "h-6 w-full",
        edge === "left" && "border-r",
        edge === "right" && "border-l",
        edge === "top" && "border-b",
        edge === "bottom" && "border-t",
      )}
    >
      <HandleIcon className="size-4" aria-hidden />
    </button>
  )

  const divider = !narrow && visible && (
    <Divider
      key="divider"
      label={`Resize ${edge} sidebar`}
      axis={axis}
      direction={before ? 1 : -1}
      watch={() => zone.current}
      measure={() => {
        const zones = neighbours()
        return (
          zones &&
          sidebarSpan(edge, columns, {
            size: zones.size,
            middle: zones.middle,
            total: zones.total,
            middleColumns: mainColumns,
          })
        )
      }}
      preview={preview}
      onResize={(next) => {
        const holdAt = heldOpposite()
        onResize({
          [edge]: Math.round(next),
          ...(holdAt === undefined ? {} : { [OPPOSITE[edge]]: holdAt }),
        })
      }}
      onReset={() => onResize({ [edge]: undefined })}
    />
  )

  const content = (
    <div
      key="content"
      ref={zone}
      data-zone={edge}
      hidden={!visible}
      // Sliding out, it is already closed to everything but a finger.
      inert={narrow && !drawerOpen}
      {...(narrow &&
        drawerOpen && {
          role: "dialog",
          "aria-modal": true,
          "aria-label": `${edge[0].toUpperCase()}${edge.slice(1)} sidebar`,
        })}
      className={cn(
        "bg-background flex min-h-0 min-w-0",
        !visible && "hidden",
        narrow
          ? "fixed inset-x-0 top-0 z-40 h-(--app-height)"
          : // What does not fit is taken from the sidebars before the middle.
            cn(
              "shrink-1000 basis-(--zone-size) overflow-hidden",
              isVertical ? "min-w-(--zone-min)" : "min-h-(--zone-min)",
            ),
      )}
      style={
        {
          "--zone-size": `${size}px`,
          "--zone-min": minimumCss(sidebarMinimum(edge, columns)),
          "--drawer-size": isVertical
            ? "min(90vw, 32rem)"
            : "min(70dvh, 32rem)",
        } as CSSProperties
      }
    >
      {narrow && (
        <button
          ref={scrim}
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onCloseDrawer}
          className="absolute inset-0 cursor-default bg-black/30 outline-none"
        />
      )}
      <div
        ref={panel}
        data-drawer={narrow ? edge : undefined}
        tabIndex={narrow ? -1 : undefined}
        className={cn(
          "bg-background flex min-h-0 min-w-0",
          narrow ? "absolute shadow-xl outline-none" : "flex-1",
          narrow &&
            (isVertical
              ? "h-full w-(--drawer-size)"
              : "h-(--drawer-size) w-full"),
          narrow &&
            edge === "left" &&
            "inset-y-0 left-0 border-r pt-(--safe-top) pb-(--safe-bottom) pl-(--safe-left)",
          narrow &&
            edge === "right" &&
            "inset-y-0 right-0 border-l pt-(--safe-top) pr-(--safe-right) pb-(--safe-bottom)",
          narrow &&
            edge === "top" &&
            "inset-x-0 top-0 border-b pt-(--safe-top) pr-(--safe-right) pl-(--safe-left)",
          narrow &&
            edge === "bottom" &&
            "inset-x-0 bottom-0 border-t pr-(--safe-right) pb-(--safe-bottom) pl-(--safe-left)",
        )}
      >
        {children}
      </div>
    </div>
  )

  return <>{before ? [handle, content, divider] : [divider, content, handle]}</>
}
