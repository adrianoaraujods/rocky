import { cn } from "@rocky/ui/lib/utils"
import { type CSSProperties, Fragment, type ReactNode, useRef } from "react"

import { Divider } from "./divider.tsx"
import type { Panel } from "./layout.ts"
import {
  type Axis,
  minimumCss,
  panelMinimum,
  panelSpan,
  panelWeights,
  toWeights,
  withPairSize,
} from "./layout-size.ts"

export type PanelTilesProps = {
  /** The zone's name in its dividers' labels, such as "main zone". */
  zone: string
  /** The zone's panels, in order. */
  panels: readonly Panel[]
  /** The way they are tiled: `x` side by side. */
  axis?: Axis
  /** Keeps new weights, by panel id. */
  onResize: (sizes: Record<string, number | undefined>) => void
  children: (panel: Panel, index: number) => ReactNode
}

/** A zone's panels, tiled by weight with a divider between each two. */
export function PanelTiles({
  zone,
  panels,
  axis = "x",
  onResize,
  children,
}: PanelTilesProps) {
  const container = useRef<HTMLDivElement>(null)
  const weights = panelWeights(panels)

  const tiles = () =>
    Array.from(
      container.current?.querySelectorAll<HTMLElement>(
        ":scope > [data-panel-tile]",
      ) ?? [],
    )
  const sizes = () =>
    tiles().map((tile) => {
      const box = tile.getBoundingClientRect()
      return axis === "x" ? box.width : box.height
    })
  const draw = (values: readonly number[]) =>
    tiles().forEach((tile, index) => {
      tile.style.setProperty("--panel-weight", String(values[index]))
    })
  const keep = (values: readonly (number | undefined)[]) =>
    onResize(
      Object.fromEntries(
        panels.map((panel, index) => [panel.id, values[index]]),
      ),
    )

  return (
    <div
      ref={container}
      className={cn(
        "flex min-h-0 min-w-0 flex-1",
        axis === "x" ? "flex-row" : "flex-col",
      )}
    >
      {panels.map((panel, index) => (
        <Fragment key={panel.id}>
          {index > 0 && (
            <Divider
              label={
                panels.length === 2
                  ? `Resize ${zone} panels`
                  : `Resize ${zone} panels ${index} and ${index + 1}`
              }
              axis={axis}
              direction={1}
              measure={() => {
                const measured = sizes()
                return measured.length === panels.length
                  ? panelSpan(axis, measured, index - 1)
                  : undefined
              }}
              preview={(size) =>
                draw(
                  size === undefined
                    ? weights
                    : toWeights(withPairSize(sizes(), index - 1, size)),
                )
              }
              onResize={(size) =>
                keep(toWeights(withPairSize(sizes(), index - 1, size)))
              }
              // The two panels share evenly again; the others stay.
              onReset={() => {
                const even = (weights[index - 1] + weights[index]) / 2
                keep(
                  panels.length === 2
                    ? [undefined, undefined]
                    : weights.with(index - 1, even).with(index, even),
                )
              }}
            />
          )}
          <div
            data-panel-tile
            className={cn(
              "flex min-h-0 min-w-0 shrink grow-(--panel-weight) basis-0 overflow-hidden",
              axis === "x" ? "min-w-(--panel-min)" : "min-h-(--panel-min)",
            )}
            style={
              {
                "--panel-weight": weights[index],
                "--panel-min": minimumCss(panelMinimum(axis, panels.length)),
              } as CSSProperties
            }
          >
            {children(panel, index)}
          </div>
        </Fragment>
      ))}
    </div>
  )
}
