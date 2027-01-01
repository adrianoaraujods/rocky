/**
 * The seam between the PDF tab and pdf.js (issue #93, ADR-0029). The tab only
 * knows these types; `pdfjs-loader.ts` implements them with pdf.js, whose
 * parsing and rendering run in a Web Worker, and tests implement them with
 * fakes (pdf.js needs a real canvas and Worker, which jsdom does not have).
 */

export type PdfPageRender = {
  /** Settles when it is drawn; rejects when cancelled. */
  done: Promise<void>
  cancel(): void
}

export type PdfPage = {
  /** The page's size in CSS pixels at zoom 1 (rotation applied). */
  size: { width: number; height: number }
  /**
   * Draws the page at `scale` (1 = 100%), sharp for `pixelRatio` device
   * pixels per CSS pixel. Sets how many pixels the canvas has, not the size it
   * shows at.
   */
  render(
    canvas: HTMLCanvasElement,
    scale: number,
    pixelRatio: number,
  ): PdfPageRender
  /**
   * Fills an empty layer over the canvas with the page's selectable text. It
   * follows the `--pdf-zoom` it inherits, so it fits every zoom.
   */
  renderText(layer: HTMLElement): PdfPageRender
  /** Frees what drawing the page took; it can be drawn again. */
  release(): void
  /**
   * The page's text for search (issue #94): its lines in reading order,
   * separated by `\n`. Empty for a page that is only an image.
   */
  getText(): Promise<string>
}

/** Where an entry of a PDF's outline leads. */
export type PdfTarget =
  | {
      /** 1-based. */
      page: number
      /** How far down the page as it shows, from 0 to 1. */
      part: number
    }
  /** An `http` or `https` address. */
  | { url: string }

export type PdfOutlineEntry = {
  /** "" when the PDF gives it none. */
  title: string
  /** How many entries it is nested in. */
  depth: number
  /** Undefined for one that leads nowhere. */
  target?: PdfTarget
}

export type PdfDocument = {
  pageCount: number
  /** The document's own outline, each entry before those in it. */
  getOutline(): Promise<PdfOutlineEntry[]>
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
