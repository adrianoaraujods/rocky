/**
 * pdf.js behind the `PdfDocument` seam (issue #93). Loaded on first use, so
 * the library and its worker stay out of the main bundle. Each document gets
 * its own module Web Worker: parsing, font handling and drawing the page
 * happen there, so a large PDF cannot freeze the window, and closing the tab
 * ends the worker. Vite bundles the worker file through `?worker`.
 */
import type { PDFDocumentProxy } from "pdfjs-dist"

import type {
  PdfDocument,
  PdfOutlineEntry,
  PdfPage,
  PdfTarget,
} from "./pdf-document.ts"

/** The most pixels a page is drawn with, as in pdf.js's own viewer. */
const MAX_CANVAS_PIXELS = 2 ** 25

function describeFailure(cause: unknown): string {
  if (cause instanceof Error) {
    if (cause.name === "PasswordException") {
      return "this PDF is password-protected, which Rocky cannot open yet."
    }
    return cause.message
  }
  return String(cause)
}

type OutlineNode = Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>[number]

const or = (value: unknown, other: number) =>
  typeof value === "number" ? value : other

/** Where a destination of the PDF is: a named one, or the place itself. */
async function placeOf(
  proxy: PDFDocumentProxy,
  dest: OutlineNode["dest"],
): Promise<PdfTarget | undefined> {
  const place =
    typeof dest === "string" ? await proxy.getDestination(dest) : dest
  if (!Array.isArray(place)) return
  // A page is named by its object, or by its number from 0.
  const [ref, kind, ...at] = place
  const number =
    typeof ref === "number" ? ref + 1 : (await proxy.getPageIndex(ref)) + 1
  const page = await proxy.getPage(number)
  const view = page.getViewport({ scale: 1 })
  // What is left out is the corner that shows at the top left.
  const [left, top] = view.convertToPdfPoint(0, 0)
  const downTo = (x: unknown, y: unknown): number =>
    view.convertToViewportPoint(or(x, left), or(y, top))[1]
  let down = 0
  switch (kind?.name) {
    case "XYZ":
      down = downTo(at[0], at[1])
      break
    case "FitH":
    case "FitBH":
      down = downTo(null, at[0])
      break
    case "FitV":
    case "FitBV":
      down = downTo(at[0], null)
      break
    case "FitR":
      down = Math.min(downTo(at[0], at[1]), downTo(at[2], at[3]))
      break
  }
  return {
    page: number,
    part: Math.min(Math.max(down / view.height, 0), 1),
  }
}

async function targetOf(
  proxy: PDFDocumentProxy,
  { url, dest }: OutlineNode,
): Promise<PdfTarget | undefined> {
  if (url) return /^https?:/i.test(url) ? { url } : undefined
  // One that names nothing in the document leads nowhere.
  return placeOf(proxy, dest).catch(() => undefined)
}

export async function loadPdfjsDocument(
  bytes: Uint8Array,
): Promise<PdfDocument> {
  const [pdfjs, { default: PdfWorker }] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?worker"),
  ])
  const worker = pdfjs.PDFWorker.create({ port: new PdfWorker() })
  // pdf.js takes the buffer into the worker; the caller keeps its bytes.
  const task = pdfjs.getDocument({ data: bytes.slice(), worker })
  let proxy: Awaited<typeof task.promise>
  try {
    proxy = await task.promise
  } catch (cause) {
    await task.destroy().catch(() => {})
    worker.destroy()
    throw new Error(describeFailure(cause), { cause })
  }

  return {
    pageCount: proxy.numPages,
    async getOutline() {
      const nodes: { node: OutlineNode; depth: number }[] = []
      const list = (level: OutlineNode[], depth: number) => {
        for (const node of level) {
          nodes.push({ node, depth })
          list(node.items, depth + 1)
        }
      }
      // It is null for a PDF without one, whatever its type says.
      list((await proxy.getOutline()) ?? [], 0)
      return Promise.all(
        nodes.map(
          async ({ node, depth }): Promise<PdfOutlineEntry> => ({
            title: node.title,
            depth,
            target: await targetOf(proxy, node),
          }),
        ),
      )
    },
    async getPage(number): Promise<PdfPage> {
      const page = await proxy.getPage(number)
      const base = page.getViewport({ scale: 1 })
      return {
        size: { width: base.width, height: base.height },
        async getText() {
          const content = await page.getTextContent()
          let text = ""
          for (const item of content.items) {
            if (!("str" in item)) continue
            text += item.str
            if (item.hasEOL) text += "\n"
          }
          return text
        },
        render(canvas, scale, pixelRatio) {
          const viewport = page.getViewport({ scale })
          const width = Math.floor(viewport.width)
          const height = Math.floor(viewport.height)
          const ratio = Math.min(
            pixelRatio,
            Math.sqrt(MAX_CANVAS_PIXELS / (width * height)),
          )
          canvas.width = Math.floor(width * ratio)
          canvas.height = Math.floor(height * ratio)
          const drawing = page.render({
            canvas,
            viewport,
            transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
          })
          return { done: drawing.promise, cancel: () => drawing.cancel() }
        },
        renderText(layer) {
          layer.style.setProperty("--user-unit", String(page.userUnit))
          const text = new pdfjs.TextLayer({
            textContentSource: page.streamTextContent(),
            container: layer,
            viewport: base,
          })
          return {
            done: text.render().then(() => undefined),
            cancel: () => text.cancel(),
          }
        },
        release: () => void page.cleanup(),
      }
    },
    async destroy() {
      await task.destroy().catch(() => {})
      worker.destroy()
    },
  }
}
