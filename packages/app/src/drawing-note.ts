import type { Client } from "@rocky/client"
import { render as renderMath } from "katex"
import { decompressFromBase64 } from "lz-string"

import { imageMimeType } from "./image-tab.tsx"

// The notes Obsidian's Excalidraw plugin writes: Markdown whose frontmatter
// has `excalidraw-plugin`, with the drawing in a code block at its end and
// the images and formulas it uses named above that. They are only read here.

/** Whether a note is a drawing of Obsidian's Excalidraw plugin. */
export function isDrawingNote(text: string): boolean {
  return /^\uFEFF?---\r?\n(?:(?!---).*\r?\n)*?excalidraw-plugin:/.test(text)
}

type SceneElement = { fileId?: string | null; width?: number; height?: number }
type Scene = {
  type: "excalidraw"
  elements: SceneElement[]
  files?: Record<string, unknown>
}

/** The drawing in a note; throws when it has none that can be read. */
function readScene(text: string): Scene {
  const block =
    /^##? Drawing\r?\n(?:.*\r?\n)*?```(compressed-json|json)\r?\n([\s\S]*?)\r?\n```/m.exec(
      text,
    )
  let scene: unknown
  try {
    const source = block?.[2] ?? ""
    scene = JSON.parse(
      block?.[1] === "json"
        ? source
        : (decompressFromBase64(source.replace(/\s/g, "")) ?? ""),
    )
  } catch {
    scene = undefined
  }
  if (
    typeof scene !== "object" ||
    scene === null ||
    !Array.isArray((scene as { elements?: unknown }).elements)
  )
    throw new Error("The note has no drawing that Rocky can read.")
  return { ...scene, type: "excalidraw" } as Scene
}

/** What the images of a drawing show, by their id in it. */
function embeddedFiles(text: string): Map<string, string> {
  const section =
    /^##? Embedded files\r?\n([\s\S]*?)(?=^%%|^#{1,2} |(?![\s\S]))/im.exec(text)
  const found = new Map<string, string>()
  // A formula goes on until the next id.
  for (const [, id = "", source = ""] of (section?.[1] ?? "").matchAll(
    /^([0-9a-f]{40}|[\w-]{21}): ([\s\S]*?)(?=^(?:[0-9a-f]{40}|[\w-]{21}): |(?![\s\S]))/gm,
  ))
    found.set(id, source.trim())
  return found
}

function base64(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/**
 * A formula as an image that fills `shape` without stretching. MathML needs no
 * fonts, which an image cannot load.
 */
function formulaImage(tex: string, shape: SceneElement, doc: Document): string {
  const box = doc.createElement("div")
  renderMath(tex, box, {
    displayMode: true,
    output: "mathml",
    throwOnError: false,
    trust: false,
    maxExpand: 1000,
    maxSize: 20,
  })
  // Measured as the image draws it: without the page's styles.
  for (const styled of box.querySelectorAll("[class]"))
    styled.removeAttribute("class")
  const look = "all:initial;display:block;width:max-content;font-size:20px"
  box.style.cssText = `${look};position:absolute;visibility:hidden`
  doc.body.append(box)
  const { width, height } = box.getBoundingClientRect()
  box.remove()
  box.style.cssText = look
  const w = Math.ceil(width) || 1
  const h = Math.ceil(height) || 1
  const content = new XMLSerializer().serializeToString(box)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Number(shape.width) || w}" height="${Number(shape.height) || h}" viewBox="0 0 ${w} ${h}"><foreignObject width="${w}" height="${h}">${content}</foreignObject></svg>`
  return `data:image/svg+xml;base64,${base64(new TextEncoder().encode(svg))}`
}

/**
 * The drawing of a note as the text of an `.excalidraw` file, with the vault's
 * images and the formulas it uses in it. What cannot be found is left out.
 */
export async function drawingFile(
  text: string,
  path: string,
  client: Pick<Client, "readFile" | "resolveLink">,
  doc: Document,
): Promise<string> {
  const scene = readScene(text)
  const named = embeddedFiles(text)
  const files: Record<string, unknown> = { ...scene.files }
  const used = new Map(scene.elements.map((one) => [one.fileId, one]))
  const images = await Promise.all(
    [...named].map(async ([id, source]) => {
      const shape = used.get(id)
      if (!shape) return
      const tex = /^\$\$([\s\S]*)\$\$$/.exec(source)?.[1]
      if (tex !== undefined) return formulaImage(tex, shape, doc)
      const link = /^!?\[\[([^\]|#]+)/.exec(source)?.[1]
      if (link === undefined) return
      const target = await client.resolveLink(path, link).catch(() => null)
      if (target?.status !== "resolved") return
      const type = imageMimeType(target.path)
      const bytes =
        type && (await client.readFile(target.path).catch(() => null))
      if (bytes) return `data:${type};base64,${base64(bytes)}`
    }),
  )
  // In the note's order, not the order they were read in: the same drawing is
  // the same text.
  for (const [index, id] of [...named.keys()].entries()) {
    const dataURL = images[index]
    if (!dataURL) continue
    files[id] = {
      id,
      dataURL,
      mimeType: /^data:([^;,]*)/.exec(dataURL)?.[1],
      created: 0,
    }
  }
  return JSON.stringify({ ...scene, files })
}
