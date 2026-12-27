import type { Size } from "./picture-file.ts"

/** A picture the page can draw, and its size in its own pixels. */
export type DrawnImage = Size & { dataURL: string }

const SVG = "data:image/svg+xml;base64,"

/** An SVG for its default size, when it says none. */
const NO_SIZE = { width: "300", height: "150" }

/**
 * An SVG that says its size, which Firefox cannot draw on a canvas without. Its
 * scripts stay in it and never run: it is only drawn as an image.
 */
function withSize(dataURL: string): string {
  const bytes = Uint8Array.from(atob(dataURL.slice(SVG.length)), (character) =>
    character.charCodeAt(0),
  )
  const type = "image/svg+xml"
  const doc = new DOMParser().parseFromString(
    new TextDecoder().decode(bytes),
    type,
  )
  const svg = doc.documentElement
  if (svg.localName !== "svg") throw new Error("It is not an SVG.")
  const says = (side: "width" | "height") =>
    /^\s*[\d.]+(?!.*%)/.test(svg.getAttribute(side) ?? "")
  if (says("width") && says("height")) return dataURL
  const [, , width, height] =
    svg
      .getAttribute("viewBox")
      ?.trim()
      .split(/[\s,]+/) ?? []
  const size =
    Number(width) > 0 && Number(height) > 0 ? { width, height } : NO_SIZE
  svg.setAttribute("width", String(size.width))
  svg.setAttribute("height", String(size.height))
  let binary = ""
  for (const byte of new TextEncoder().encode(
    new XMLSerializer().serializeToString(doc),
  ))
    binary += String.fromCharCode(byte)
  return SVG + btoa(binary)
}

/** Reads a picture, and fails when it is damaged or half written. */
export async function readImage(given: string): Promise<DrawnImage> {
  const dataURL = given.startsWith(SVG) ? withSize(given) : given
  const image = new Image()
  await new Promise((resolve, reject) => {
    image.addEventListener("load", resolve)
    image.addEventListener("error", () =>
      reject(
        new Error("it is damaged, or not an image that can be shown here"),
      ),
    )
    image.src = dataURL
  })
  const { naturalWidth: width, naturalHeight: height } = image
  if (!width || !height) throw new Error("the image is empty")
  return { dataURL, width, height }
}

export const mimeTypeOf = (dataURL: string) =>
  /^data:([^;,]*)/.exec(dataURL)?.[1] ?? ""
