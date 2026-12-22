import { cn } from "@rocky/ui/lib/utils"
import { type CSSProperties, type ReactNode } from "react"

import type { Panel, Zone } from "./layout.ts"
import { tileRects, type ZoneKey, zoneTiling } from "./tiling.ts"

/** The whole zone, for panel places given as percentages of it. */
const WHOLE = { x: 0, y: 0, width: 100, height: 100 }

/**
 * A zone's panels, each at its place in the zone's tiling. The panels are
 * siblings placed over the zone rather than nested rows and columns, so a
 * split or a removal beside a panel never remounts it.
 */
export function ZoneView({
  zone,
  zoneKey,
  only,
  children,
}: {
  zone: Zone
  zoneKey: ZoneKey
  /** Phones: the one panel to show, over the whole zone. */
  only?: string
  children: (panel: Panel, index: number) => ReactNode
}) {
  const rects = tileRects(
    only === undefined ? zoneTiling(zone, zoneKey) : { panelId: only },
    WHOLE,
  )
  return (
    <div data-zone={zoneKey} className="relative min-h-0 min-w-0 flex-1">
      {zone.panels.map((panel, index) => {
        const rect = rects.get(panel.id)
        if (!rect) return null
        return (
          <div
            key={panel.id}
            className={cn(
              "absolute top-(--y) left-(--x) flex h-(--h) w-(--w)",
              // The line between a panel and the one before it.
              rect.x > 0 && "border-l",
              rect.y > 0 && "border-t",
            )}
            style={
              {
                "--x": `${rect.x}%`,
                "--y": `${rect.y}%`,
                "--w": `${rect.width}%`,
                "--h": `${rect.height}%`,
              } as CSSProperties
            }
          >
            {children(panel, index)}
          </div>
        )
      })}
    </div>
  )
}
