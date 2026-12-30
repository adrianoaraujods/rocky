/**
 * pdf.js behind the `PdfDocument` seam (issue #93). Loaded on first use, so
 * the library and its worker stay out of the main bundle. Each document gets
 * its own module Web Worker: parsing, font handling and drawing the page
 * happen there, so a large PDF cannot freeze the window, and closing the tab
 * ends the worker. Vite bundles the worker file through `?worker`.
 */
import type { PdfDocument, PdfPage } from "./pdf-document.ts"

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
