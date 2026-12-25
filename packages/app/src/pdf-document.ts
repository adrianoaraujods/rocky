/**
 * The seam between the PDF tab and pdf.js (issue #93, ADR-0029). The tab only
 * knows these types; `pdfjs-loader.ts` implements them with pdf.js, whose
 * parsing and rendering run in a Web Worker, and tests implement them with
 * fakes (pdf.js needs a real canvas and Worker, which jsdom does not have).
 */

/** What a page draws into; the tab owns both elements. */
export type PdfPageTarget = {
  canvas: HTMLCanvasElement
  /** An empty absolutely-positioned layer over the canvas for selectable text. */
  textLayer: HTMLElement
}

export type PdfPageRender = {
  /** Settles when the page and its text are drawn; rejects when cancelled. */
  done: Promise<void>
  cancel(): void
}

export type PdfPage = {
  /** The page's size in CSS pixels at zoom 1 (rotation applied). */
  size: { width: number; height: number }
  /**
   * Draws the page at `scale` (1 = 100%), sharp for `pixelRatio` device
   * pixels per CSS pixel. Sets the canvas and text layer to the page's size.
   */
  render(
    target: PdfPageTarget,
    scale: number,
    pixelRatio: number,
  ): PdfPageRender
  /**
   * The page's text for search (issue #94): its lines in reading order,
   * separated by `\n`. Empty for a page that is only an image.
   */
  getText(): Promise<string>
}

export type PdfDocument = {
  pageCount: number
  /** `number` is 1-based. */
  getPage(number: number): Promise<PdfPage>
  /** Stops the worker and frees the document. */
  destroy(): Promise<void>
}

/** Opens a PDF from its bytes. Rejects with a readable message when it can't. */
export type PdfLoader = (bytes: Uint8Array) => Promise<PdfDocument>

/**
 * pdf.js, loaded on first use: its parsing runs in a Web Worker the loader
 * starts, and the library stays out of the main bundle.
 */
export const loadWithPdfjs: PdfLoader = async (bytes) => {
  const { loadPdfjsDocument } = await import("./pdfjs-loader.ts")
  return loadPdfjsDocument(bytes)
}
