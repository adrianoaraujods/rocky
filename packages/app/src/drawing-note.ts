import type { Client } from "@rocky/client"
import { decompressFromBase64 } from "lz-string"

import { formulaPicture } from "./formula-picture.ts"
import { imageMimeType } from "./image-tab.tsx"

// The notes Obsidian's Excalidraw plugin writes: Markdown whose frontmatter
// has `excalidraw-plugin`, with the drawing in a code block at its end and
// the images and formulas it uses named above that. They are only read here.

/** Whether a note is a drawing of Obsidian's Excalidraw plugin. */
export function isDrawingNote(text: string): boolean {
  return /^\uFEFF?---\r?\n(?:(?!---).*\r?\n)*?excalidraw-plugin:/.test(text)
}

type Shape = { width?: number; height?: number }
export type SceneElement = Shape & {
  id?: string
  type?: string
  fileId?: string | null
  link?: string | null
  isDeleted?: boolean
  customData?: unknown
}
type Scene = {
  type: "excalidraw"
  elements: SceneElement[]
  files?: Record<string, unknown>
}

/**
 * Where the drawing is in a note, from its heading to the end of its code. The
 * user may have such a heading too, before it.
 */
export const drawingBlock = (text: string) =>
  /^##? Drawing\r?\n(?:(?!##? Drawing\r?\n).*\r?\n)*?```(compressed-json|json)\r?\n([\s\S]*?)\r?\n```/m.exec(
    text,
  )

/** The drawing in a note; throws when it has none that can be read. */
export function readScene(text: string): Scene {
  const block = drawingBlock(text)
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
export function embeddedFiles(text: string): Map<string, string> {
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

/** What an image of a drawing is made from. */
type Picture = {
  dataURL: string
  /** The LaTeX of a formula. */
  formula?: string
  /** The path of a file of the vault, and its size. */
  file?: string
  size?: number
}

/**
 * The picture that `source`, what a note at `from` says an image of the shape
 * `shape` shows, is. Undefined when Rocky can show none for it.
 */
export async function pictureOf(
  source: string,
  shape: Shape,
  from: string,
  client: Pick<Client, "readFile" | "resolveLink">,
  doc: Document,
): Promise<Picture | undefined> {
  const formula = /^\$\$([\s\S]*)\$\$$/.exec(source)?.[1]
  if (formula !== undefined) {
    const options = { showErrors: true, shape }
    const { dataURL } = await formulaPicture(formula, doc, options)
    return { dataURL, formula }
  }
  const link = /^!?\[\[([^\]|#]+)/.exec(source)?.[1]
  if (link === undefined) return undefined
  const target = await client.resolveLink(from, link)
  if (target.status !== "resolved") return undefined
  const type = imageMimeType(target.path)
  const bytes = type && (await client.readFile(target.path))
  if (!bytes) return undefined
  return {
    dataURL: `data:${type};base64,${base64(bytes)}`,
    file: target.path,
    size: bytes.length,
  }
}

/** An image as the `files` of a drawing have it. */
export const sceneFile = (id: string, dataURL: string) => ({
  id,
  dataURL,
  mimeType: /^data:([^;,]*)/.exec(dataURL)?.[1],
  created: 0,
})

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
  const named = [...embeddedFiles(text)]
  const files: Record<string, unknown> = { ...scene.files }
  const used = new Map(scene.elements.map((one) => [one.fileId, one]))
  const found: typeof client = {
    resolveLink: (from, target) =>
      client
        .resolveLink(from, target)
        .catch(() => ({ status: "missing", heading: null })),
    readFile: (file) => client.readFile(file).catch(() => null),
  }
  const pictures = await Promise.all(
    named.map(([id, source]) => {
      const shape = used.get(id)
      return shape && pictureOf(source, shape, path, found, doc)
    }),
  )
  // In the note's order, not the order they were read in: the same drawing is
  // the same text.
  for (const [index, [id]] of named.entries()) {
    const picture = pictures[index]
    if (picture) files[id] = sceneFile(id, picture.dataURL)
  }
  return JSON.stringify({ ...scene, files })
}
