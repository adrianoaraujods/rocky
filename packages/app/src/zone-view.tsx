import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react"

import { Divider } from "./divider.tsx"
import type { Panel, Zone } from "./layout.ts"
import { panelSpan, toWeights, withPairSize } from "./layout-size.ts"
import {
  type Rect,
  resizeZone,
  type Tile,
  tileRects,
  type TileSizes,
  type ZoneKey,
  zoneTiling,
} from "./tiling.ts"

const NOWHERE = {
  "--x": "0px",
  "--y": "0px",
  "--w": "0px",
  "--h": "0px",
} as CSSProperties

function put(element: HTMLElement, { x, y, width, height }: Rect) {
  element.style.setProperty("--x", `${x}px`)
  element.style.setProperty("--y", `${y}px`)
  element.style.setProperty("--w", `${width}px`)
  element.style.setProperty("--h", `${height}px`)
}

const PLACED = "absolute top-(--y) left-(--x) flex h-(--h) w-(--w)"

/**
 * A zone's panels, each at its place in the zone's tiling, with a divider
 * between each two. The panels are siblings placed over the zone rather than
 * nested rows and columns, so a split or a removal beside a panel never
 * remounts it. Their places come from `tileRects`, as a tab drag's preview
 * does, and are written without React: a resize costs one browser layout.
 */
export function ZoneView({
  zone,
  zoneKey,
  name,
  only,
  onResize,
  children,
}: {
  zone: Zone
  zoneKey: ZoneKey
  /** The zone's name in its dividers' labels, such as "main zone". */
  name: string
  /**
   * Phones: the one panel to show, over the whole zone. The others stay
   * mounted, so switching panels, or widening the window, loses nothing.
   */
  only?: string
  /** Keeps new weights for the tiles beside a divider. */
  onResize: (sizes: TileSizes) => void
  children: (panel: Panel, index: number) => ReactNode
}) {
  const container = useRef<HTMLDivElement>(null)
  const tiling: Tile =
    only === undefined ? zoneTiling(zone, zoneKey) : { panelId: only }

  const measured = (tile: Tile) => {
    const box = container.current?.getBoundingClientRect()
    return tileRects(tile, {
      x: 0,
      y: 0,
      width: box?.width ?? 0,
      height: box?.height ?? 0,
    })
  }
  const draw = (tile: Tile) => {
    const root = container.current
    if (!root) return
    const { panels, dividers } = measured(tile)
    for (const element of root.children) {
      if (!(element instanceof HTMLElement)) continue
      const { panelTile, dividerBefore } = element.dataset
      const rect =
        panelTile === undefined
          ? dividers.find((line) => line.between[1] === dividerBefore)?.rect
          : panels.get(panelTile)
      if (rect) put(element, rect)
    }
  }

  // What is drawn: the zone's tiling, or the one a divider's drag tries out.
  const drawn = useRef(tiling)
  const redraw = useRef(draw)
  useLayoutEffect(() => {
    drawn.current = tiling
    redraw.current = draw
    draw(tiling)
  })
  // Before anything else hears of the window's new size: the editor scrolls
  // its caret above a phone's keyboard then, and an observer runs too late.
  useEffect(() => {
    const onWindow = () => redraw.current(drawn.current)
    window.addEventListener("resize", onWindow, true)
    return () => window.removeEventListener("resize", onWindow, true)
  }, [])
  useEffect(() => {
    if (!container.current || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => redraw.current(drawn.current))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  const watch = useCallback(
    (panelId: string) =>
      container.current?.querySelector(
        `:scope > [data-panel-tile="${CSS.escape(panelId)}"]`,
      ) ?? null,
    [],
  )

  // Only the lines' order and labels: the places are measured when drawn.
  const { panels, dividers } = tileRects(tiling, {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  })
  const numberOf = (id: string) =>
    zone.panels.findIndex((panel) => panel.id === id) + 1

  return (
    <div
      ref={container}
      data-tiles={zoneKey}
      className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      {zone.panels.map((panel, index) => {
        const line = dividers.find(({ between }) => between[1] === panel.id)
        const resized = (tile: Tile, size: number): TileSizes | undefined => {
          const now = measured(tile).dividers.find(
            ({ between }) => between[1] === panel.id,
          )
          return (
            now && {
              zone: zoneKey,
              path: now.path,
              sizes: toWeights(withPairSize(now.sizes, now.before, size)),
            }
          )
        }
        const tryOut = (size: number | undefined) => {
          const change = size === undefined ? undefined : resized(tiling, size)
          drawn.current = change
            ? zoneTiling(resizeZone({ ...zone, tiling }, change), zoneKey)
            : tiling
          draw(drawn.current)
        }
        return (
          <Fragment key={panel.id}>
            {line && (
              <div
                data-divider-before={panel.id}
                className={`${PLACED} ${line.axis === "y" ? "flex-col" : ""}`}
                style={NOWHERE}
              >
                <Divider
                  key={line.between[0]}
                  label={
                    zone.panels.length === 2
                      ? `Resize ${name} panels`
                      : `Resize ${name} panels ${numberOf(line.between[0])} and ${numberOf(panel.id)}`
                  }
                  axis={line.axis}
                  direction={1}
                  watch={() => watch(line.between[0])}
                  measure={() => {
                    const now = measured(drawn.current).dividers.find(
                      ({ between }) => between[1] === panel.id,
                    )
                    return now && panelSpan(now.axis, now.sizes, now.before)
                  }}
                  preview={tryOut}
                  onResize={(size) => {
                    const change = resized(tiling, size)
                    if (change) onResize(change)
                  }}
                  // The two tiles share evenly again; the others stay.
                  onReset={() => {
                    const { path, before, weights } = line
                    const even = (weights[before] + weights[before + 1]) / 2
                    onResize({
                      zone: zoneKey,
                      path,
                      sizes:
                        weights.length === 2
                          ? [undefined, undefined]
                          : weights.with(before, even).with(before + 1, even),
                    })
                  }}
                />
              </div>
            )}
            <div
              data-panel-tile={panel.id}
              hidden={!panels.has(panel.id)}
              className={
                panels.has(panel.id) ? `${PLACED} overflow-hidden` : "hidden"
              }
              style={NOWHERE}
            >
              {children(panel, index)}
            </div>
          </Fragment>
        )
      })}
    </div>
  )
}
