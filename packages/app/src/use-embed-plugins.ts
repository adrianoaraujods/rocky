import type { WorkspaceSettings } from "@rocky/client"
import { useMemo } from "react"

import type { FramePages } from "./built-in-frames.ts"
import type { Drawings } from "./drawing-view.tsx"
import { framePictures } from "./frame-pictures.ts"
import { frameTables, type ReadTable } from "./frame-tables.ts"
import { type PluginManifest, pluginEnabled } from "./plugins.ts"
import type { Theme } from "./theme.ts"

/**
 * What the drawing and spreadsheet plugins, while they are on, show inside
 * Markdown notes: drawings, which Obsidian also keeps in notes of their own, and
 * the cells of spreadsheets.
 */
export function useEmbedPlugins(
  framePages: Partial<FramePages>,
  plugins: readonly PluginManifest[],
  settings: Pick<WorkspaceSettings, "enabledPlugins"> | undefined,
  theme: Theme,
): { drawings?: Drawings; tables?: ReadTable } {
  const { excalidraw: drawingPages, spreadsheet: spreadsheetPages } = framePages
  const picture = useMemo(
    () => drawingPages && framePictures(drawingPages),
    [drawingPages],
  )
  const readTable = useMemo(
    () => spreadsheetPages && frameTables(spreadsheetPages),
    [spreadsheetPages],
  )
  const enabled = (id: string) =>
    pluginEnabled(settings?.enabledPlugins, id)
      ? plugins.find((plugin) => plugin.id === id)
      : undefined
  const drawingPlugin = enabled("excalidraw")
  const drawings = useMemo(
    () =>
      drawingPlugin && picture
        ? { plugin: drawingPlugin, pageFiles: drawingPages, picture, theme }
        : undefined,
    [drawingPlugin, picture, drawingPages, theme],
  )
  return { drawings, tables: enabled("spreadsheet") ? readTable : undefined }
}
