import type { FramePageFiles } from "./plugin-frame.tsx"

/**
 * The pages of the built-in `sandboxed-ui` plugins (ADR-0029), by plugin id.
 * They ship inside the app rather than in a vault's `.rocky/plugins/`, and
 * are loaded when a frame is first shown, because the libraries are large.
 */
export type FramePages = Readonly<Record<string, () => Promise<FramePageFiles>>>

export const BUILT_IN_FRAME_PAGES: FramePages = {
  excalidraw: async () =>
    (await import("@rocky/excalidraw-frame")).excalidrawPageFiles(),
  spreadsheet: async () =>
    (await import("@rocky/spreadsheet-frame")).spreadsheetPageFiles(),
}
