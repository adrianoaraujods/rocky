// The app's style sheets, for a page that has no address and loads nothing.

/** The fonts of the app's own files, as `data:` addresses. */
const fonts = new Map<string, Promise<string>>()

async function dataUrl(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} could not be read`)
  const blob = await response.blob()
  return new Promise((done, failed) => {
    const reader = new FileReader()
    reader.addEventListener("load", () => done(String(reader.result)))
    reader.addEventListener("error", () => failed(reader.error))
    reader.readAsDataURL(blob)
  })
}

function readFont(url: string): Promise<string> {
  const known = fonts.get(url)
  if (known) return known
  const read = dataUrl(url)
  fonts.set(url, read)
  read.catch(() => fonts.delete(url))
  return read
}

const FONT_FACE = /@font-face\s*\{[^}]*\}/g
const SOURCE = /src:[^;}]*/
/** One that the build put in the style sheet, and those to use without it. */
const OWN_SOURCE = /src:\s*(url\(["']?data:[^)]*\))[^;}]*/
const WOFF2 = /url\(\s*["']?([^"')]+\.woff2[^"')]*)["']?\s*\)/

/** `css`, which is at `base`, with the app's own fonts in it. */
async function withFonts(css: string, base: string): Promise<string> {
  const faces = await Promise.all(
    [...css.matchAll(FONT_FACE)].map(async ([face]) => {
      if (OWN_SOURCE.test(face)) return face.replace(OWN_SOURCE, "src:$1")
      const written = WOFF2.exec(face)?.[1]
      const url = written && new URL(written, base)
      // A snippet's font may be anywhere on the web.
      if (!url || url.origin !== new URL(document.baseURI).origin) return face
      const font = await readFont(url.href)
      return face.replace(SOURCE, () => `src:url(${font}) format("woff2")`)
    }),
  )
  let next = 0
  return css.replace(FONT_FACE, () => faces[next++] ?? "")
}

/** The text of each style sheet of the app, the user's snippets too. */
export async function appStyles(): Promise<string[]> {
  const sheets = document.querySelectorAll<HTMLStyleElement | HTMLLinkElement>(
    'style, link[rel="stylesheet"]',
  )
  return Promise.all(
    [...sheets].map(async (sheet) => {
      if (!(sheet instanceof HTMLLinkElement))
        return withFonts(sheet.textContent ?? "", document.baseURI)
      const response = await fetch(sheet.href)
      if (!response.ok) throw new Error("the app's styles could not be read")
      return withFonts(await response.text(), sheet.href)
    }),
  )
}
