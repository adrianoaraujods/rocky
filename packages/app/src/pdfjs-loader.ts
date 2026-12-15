/**
 * pdf.js behind the `PdfDocument` seam (issue #93). Loaded on first use, so
 * the library and its worker stay out of the main bundle. Each document gets
 * its own module Web Worker: parsing, font handling and drawing the page
 * happen there, so a large PDF cannot freeze the window, and closing the tab
 * ends the worker. Vite bundles the worker file through `?worker`.
 */
import type { PdfDocument, PdfPage } from "./pdf-document.ts"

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
        render({ canvas, textLayer }, scale, pixelRatio) {
          const viewport = page.getViewport({ scale })
          canvas.width = Math.floor(viewport.width * pixelRatio)
          canvas.height = Math.floor(viewport.height * pixelRatio)
          canvas.style.width = `${Math.floor(viewport.width)}px`
          canvas.style.height = `${Math.floor(viewport.height)}px`
          textLayer.style.setProperty("--total-scale-factor", String(scale))
          textLayer.style.setProperty("--scale-round-x", "1px")
          textLayer.style.setProperty("--scale-round-y", "1px")
          const drawing = page.render({
            canvas,
            viewport,
            transform:
              pixelRatio === 1
                ? undefined
                : [pixelRatio, 0, 0, pixelRatio, 0, 0],
          })
          const text = new pdfjs.TextLayer({
            textContentSource: page.streamTextContent(),
            container: textLayer,
            viewport,
          })
          return {
            done: Promise.all([drawing.promise, text.render()]).then(
              () => undefined,
            ),
            cancel() {
              drawing.cancel()
              text.cancel()
            },
          }
        },
      }
    },
    async destroy() {
      await task.destroy().catch(() => {})
      worker.destroy()
    },
  }
}
