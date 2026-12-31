/**
 * How the app makes a PDF of a page (ADR-0045): in the `dialog` for printing
 * that the browser or the system has, which can save one, or with what gives
 * its bytes.
 */
export type PagePrinter = "dialog" | ((page: Document) => Promise<Uint8Array>)

/** The whole of `page` as HTML. */
export const htmlOf = (page: Document) =>
  `<!doctype html>\n${page.documentElement.outerHTML}`
