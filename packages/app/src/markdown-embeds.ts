import { drawingFile } from "./drawing-note.ts"
import { picturesOf } from "./drawing-files.ts"
import { drawnText } from "./drawing-text.ts"
import type { Drawings } from "./drawing-view.tsx"
import type { Tables } from "./frame-tables.ts"
import type { MarkdownPreviewHost } from "./markdown-preview.ts"
import { isDrawingPath } from "./paths.ts"

/** What shows drawings and spreadsheets in notes, while their plugins are on. */
export type EmbedPlugins = { drawings?: Drawings; tables?: Tables }

/**
 * Draws the drawings and reads the spreadsheets that a note embeds, with the
 * plugins there are by then.
 */
export function embedReaders(
  files: MarkdownPreviewHost["client"],
  plugins: () => EmbedPlugins,
): Pick<MarkdownPreviewHost, "drawing" | "table"> {
  return {
    drawing(text, path, wanted) {
      const picture = plugins().drawings?.picture
      if (!picture) return undefined
      if (isDrawingPath(path))
        return picturesOf(text, path, files).then((pictures) =>
          picture({ text: drawnText(text), pictures }, wanted),
        )
      return drawingFile(text, path, files, document).then((drawn) =>
        picture({ text: drawn }, wanted),
      )
    },
    table:
      plugins().tables &&
      (async (path, place, wanted) => {
        const bytes = await files.readFile(path)
        if (!bytes) throw new Error("the file is missing")
        const { tables: reader } = plugins()
        if (!reader) throw new Error("the spreadsheet plugin is off")
        return reader.read({ path, bytes, place }, wanted)
      }),
  }
}
