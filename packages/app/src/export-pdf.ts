import type { Client, PagePrinter, SelectedFilesHost } from "@rocky/client"
import type { PdfError, PdfExporter } from "@rocky/engine"
import { type RefObject, useRef } from "react"

import type { copyPath } from "./copy-path.ts"
import { download } from "./download.ts"
import { noteNameOf, SAMPLE_TAB_ID, type Tab } from "./layout.ts"
import type { PluginPlatform } from "./plugins.ts"
import { printInFrame } from "./print-frame.ts"
import type { EmbedPlugins } from "./markdown-embeds.ts"
import { messageOf } from "./tab-state.tsx"

/** The errors told of at once; one mistake often gives many. */
const SHOWN_ERRORS = 3

type ExportedNote = {
  path: string
  name: string
  type: "typst" | "markdown"
  /** Not in the vault: its links lead nowhere. */
  outside: boolean
}

/** The note in a tab, a Typst note's raw text included; undefined for others. */
function noteOf(tab: Tab | undefined): ExportedNote | undefined {
  if (!tab || tab.id === SAMPLE_TAB_ID) return undefined
  const { content } = tab
  if (content.type !== "note" && content.type !== "plugin-file")
    return undefined
  // A file from outside the vault has a handle for a path.
  const [path, file, outside] =
    content.type === "note"
      ? [content.note.path, content.note.path, false]
      : [content.file.path, content.file.name, content.file.outside ?? false]
  const note = { path, name: noteNameOf(file), outside }
  if (/.\.typ$/i.test(file)) return { ...note, type: "typst" }
  return content.type === "plugin-file" && content.documentType === "markdown"
    ? { ...note, type: "markdown" }
    : undefined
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

/** What saves the note in a tab as a PDF. */
export type PdfExports = {
  /** The path of the note in a tab, when it can be exported here. */
  noteIn(tab: Tab | undefined): string | undefined
  run(tab: Tab): void
}

const NO_VAULT: Pick<Client, "readFile" | "resolveLink"> = {
  readFile: async () => null,
  resolveLink: async () => ({ status: "missing", heading: null }),
}

/**
 * Gives what saves the note in a tab as a PDF: undefined where the app cannot.
 * The engine makes that of a Typst note, and a Markdown note is a page that is
 * printed (ADR-0045). The rest of the app can be used meanwhile.
 */
export function useExportPdf({
  makePdf,
  pagePrinter,
  client,
  embeds,
  selectedFiles,
  platform,
  textOf,
  visit,
  setNotice,
}: {
  makePdf: PdfExporter | undefined
  pagePrinter: PagePrinter | undefined
  client: Client | undefined
  /** What shows the drawings and spreadsheets in a Markdown note. */
  embeds: EmbedPlugins
  selectedFiles: SelectedFilesHost | undefined
  platform: PluginPlatform
  /** The text in the tab now, with the edits that are not saved. */
  textOf: (tab: Tab) => Promise<string>
  /** Which opening of a vault this is: another one once the vault was left. */
  visit: RefObject<number>
  setNotice: Parameters<typeof copyPath>[2]
}): PdfExports | undefined {
  // By tab: asking again while one is made would only make it twice.
  const making = useRef(new Set<string>())
  const saveAs =
    selectedFiles?.saveAs ??
    (platform === "web"
      ? (name: string, bytes: Uint8Array) =>
          download(name, bytes, "application/pdf")
      : undefined)
  const printer = pagePrinter ?? (platform === "web" ? "dialog" : undefined)
  const can = {
    typst: makePdf !== undefined && saveAs !== undefined,
    markdown: printer === "dialog" || (printer && saveAs) !== undefined,
  }
  if (!can.typst && !can.markdown) return undefined

  /** Makes the PDF, or the page for a dialog that does. */
  const make = async (note: ExportedNote, text: string) => {
    const { path, name, type, outside } = note
    if (type === "markdown") {
      const { markdownPage } = await import("./markdown-page.ts")
      const files = outside ? NO_VAULT : (client ?? NO_VAULT)
      const page = await markdownPage(
        { path, title: name, text },
        files,
        () => embeds,
      )
      return printer === "dialog" || !printer ? page : printer(page)
    }
    const result = await makePdf?.({ path, text })
    if (!result) throw new Error("there is no engine")
    if ("errors" in result) throw new Error(told(result.errors))
    return result.pdf
  }

  const run = async (tab: Tab) => {
    const note = noteOf(tab)
    if (!note || !can[note.type] || making.current.has(tab.id)) return
    making.current.add(tab.id)
    const underWay = `Exporting ${note.name} to PDF…`
    const failed = `${note.name} could not be exported to PDF: `
    setNotice(underWay)
    try {
      const asked = visit.current
      const made = await make(note, await textOf(tab))
      // What it imports may have been read from the next vault.
      if (visit.current !== asked) throw new Error("the vault was closed")
      if (made instanceof Uint8Array) await saveAs?.(`${note.name}.pdf`, made)
      else await printInFrame(made)
      setNotice((shown) =>
        shown === underWay || shown?.startsWith(failed) ? undefined : shown,
      )
    } catch (cause) {
      setNotice(failed + messageOf(cause))
    } finally {
      making.current.delete(tab.id)
    }
  }
  return {
    noteIn(tab) {
      const note = noteOf(tab)
      return note && can[note.type] ? note.path : undefined
    },
    run: (tab) => void run(tab),
  }
}
