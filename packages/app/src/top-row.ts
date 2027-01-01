import type { LayoutState } from "./layout.ts"
import { cornerPanel, topPanels, zoneTiling } from "./tiling.ts"

/** Which panels have their tab strips in the window's top row (ADR-0032). */
export function topRow({ main, sidebars }: LayoutState): {
  /** The panel in the top right corner, where the sidebars' toggles stand. */
  cornerPanelId: string
  topPanelIds: ReadonlySet<string>
} {
  const cornerEdge = (["top", "right"] as const).find(
    (edge) => sidebars[edge]?.collapsed === false,
  )
  const cornerPanelId = cornerPanel(
    zoneTiling(
      (cornerEdge && sidebars[cornerEdge]) ?? main,
      cornerEdge ?? "main",
    ),
  )
  const topZones = (
    sidebars.top?.collapsed === false
      ? (["top"] as const)
      : (["left", "main", "right"] as const)
  ).filter((key) => key === "main" || sidebars[key]?.collapsed === false)
  const topPanelIds = new Set(
    topZones.flatMap((key) => {
      const zone = key === "main" ? main : sidebars[key]
      return zone ? topPanels(zoneTiling(zone, key)) : []
    }),
  )
  return { cornerPanelId, topPanelIds }
}
