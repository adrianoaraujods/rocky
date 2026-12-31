import type { SelectedFilesHost } from "@rocky/client"
import type { PdfError, PdfExporter } from "@rocky/engine"
import { type RefObject, useRef } from "react"

import type { copyPath } from "./copy-path.ts"
import { download } from "./download.ts"
import { noteNameOf, SAMPLE_TAB_ID, type Tab } from "./layout.ts"
import type { PluginPlatform } from "./plugins.ts"
import { messageOf } from "./tab-state.tsx"

/** The errors told of at once; one mistake often gives many. */
const SHOWN_ERRORS = 3

/** The Typst note in a tab, its raw text included; undefined for any other. */
export function typstNoteOf(
  tab: Tab | undefined,
): { path: string; name: string } | undefined {
  if (!tab || tab.id === SAMPLE_TAB_ID) return undefined
  const { content } = tab
  if (content.type !== "note" && content.type !== "plugin-file")
    return undefined
  // A file from outside the vault has a handle for a path.
  const [path, file] =
    content.type === "note"
      ? [content.note.path, content.note.path]
      : [content.file.path, content.file.name]
  return /.\.typ$/i.test(file) ? { path, name: noteNameOf(file) } : undefined
}

function told(errors: readonly PdfError[]): string {
  const shown = errors.slice(0, SHOWN_ERRORS).map(({ message, file, line }) => {
    const place = [
      line !== undefined && `line ${line}`,
      file !== undefined && `of ${file.replace(/^\//, "")}`,
    ].filter(Boolean)
    return place.length > 0 ? `${message} (${place.join(" ")})` : message
  })
  const more = errors.length - shown.length
  return shown.join("; ") + (more > 0 ? `; and ${more} more` : "")
}

/**
 * Gives what saves the Typst note in a tab as a PDF: undefined where the app
 * cannot. The rest of the app can be used meanwhile.
 */
export function useExportPdf({
  makePdf,
  selectedFiles,
  platform,
  textOf,
  visit,
  setNotice,
}: {
  makePdf: PdfExporter | undefined
  selectedFiles: SelectedFilesHost | undefined
  platform: PluginPlatform
  /** The text in the tab now, with the edits that are not saved. */
  textOf: (tab: Tab) => Promise<string>
  /** Which opening of a vault this is: another one once the vault was left. */
  visit: RefObject<number>
  setNotice: Parameters<typeof copyPath>[2]
}): ((tab: Tab) => void) | undefined {
  // By tab: asking again while one is made would only make it twice.
  const making = useRef(new Set<string>())
  const saveAs =
    selectedFiles?.saveAs ??
    (platform === "web"
      ? (name: string, bytes: Uint8Array) =>
          download(name, bytes, "application/pdf")
      : undefined)
  if (!makePdf || !saveAs) return undefined

  const run = async (tab: Tab) => {
    const note = typstNoteOf(tab)
    if (!note || making.current.has(tab.id)) return
    making.current.add(tab.id)
    const underWay = `Exporting ${note.name} to PDF…`
    const failed = `${note.name} could not be exported to PDF: `
    setNotice(underWay)
    try {
      const asked = visit.current
      const text = await textOf(tab)
      const result = await makePdf({ path: note.path, text })
      // What it imports may have been read from the next vault.
      if (visit.current !== asked) throw new Error("the vault was closed")
      if ("errors" in result) throw new Error(told(result.errors))
      await saveAs(`${note.name}.pdf`, result.pdf)
      setNotice((shown) =>
        shown === underWay || shown?.startsWith(failed) ? undefined : shown,
      )
    } catch (cause) {
      setNotice(failed + messageOf(cause))
    } finally {
      making.current.delete(tab.id)
    }
  }
  return (tab) => void run(tab)
}
