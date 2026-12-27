/** What a browser leaves out of an address before it reads it. */
// oxlint-disable-next-line no-control-regex
const IGNORED = /^[\u0000-\u0020]+|[\t\n\r]/g

const SCRIPT = /^(javascript|data|vbscript):/i

/**
 * Stands in for `@braintree/sanitize-url`, which Excalidraw passes every link
 * through as it loads it. That one takes links into the vault for addresses:
 * `[[data#Sources: two]]` became `about:blank`, and was saved so. Excalidraw
 * also writes the quotes in a link as `&quot;`, which they are here again.
 *
 * What a link leads to is checked by the app, which opens it. This only keeps
 * scripts out of the address of the link Excalidraw shows.
 */
export function sanitizeUrl(url: string): string {
  const link = url.replaceAll("&quot;", '"')
  return SCRIPT.test(link.replace(IGNORED, "")) ? "about:blank" : link
}
