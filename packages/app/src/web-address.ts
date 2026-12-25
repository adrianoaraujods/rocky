/**
 * Web page addresses (issue #101). A web page tab only ever shows `http:` and
 * `https:` pages: the address bar, saved layouts and links all go through
 * these checks, so `file:`, `javascript:` and the like never reach the shell.
 */

/** Whether `value` is a complete `http:` or `https:` address. */
export function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:"
  } catch {
    return false
  }
}

/**
 * The address to load for what the user typed in the address bar: a complete
 * `http(s)` address as written, a bare host or path (`example.com/docs`,
 * `localhost:3000`) with `https://` in front, anything else undefined.
 */
export function webAddress(input: string): string | undefined {
  const text = input.trim()
  if (/^https?:\/\//i.test(text)) {
    return isWebUrl(text) ? new URL(text).href : undefined
  }
  // A space means a search, which is not offered.
  if (!text || /\s/.test(text)) return undefined
  // Another scheme (`file:`, `javascript:`, `mailto:`) is never a host; a
  // `host:port` pair is not a scheme.
  if (/^[a-z][a-z0-9+.-]*:(?!\d+(\/|$))/i.test(text)) return undefined
  // A bare word is no host: it needs a dot or a port.
  if (!/^[^/?#]*(\.|:\d)/.test(text)) return undefined
  const href = `https://${text}`
  return isWebUrl(href) ? new URL(href).href : undefined
}
