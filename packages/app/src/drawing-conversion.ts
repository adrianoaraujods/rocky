import type { Client } from "@rocky/client"
import { withFormulaData } from "@rocky/excalidraw-frame/formula"
import { withPictureFile } from "@rocky/excalidraw-frame/picture-file"

import { LARGEST } from "./drawing-files.ts"
import {
  drawingBlock,
  embeddedFiles,
  pictureOf,
  readScene,
  type SceneElement,
  sceneFile,
} from "./drawing-note.ts"

// Turning a note of Obsidian's Excalidraw plugin into an `.excalidraw` file
// (ADR-0038). The vault core writes it and moves the note to the trash.

/** What an Obsidian drawing becomes, and what the user has to know of it. */
export type ConvertedDrawing = {
  /** The text of the `.excalidraw` file. */
  drawing: string
  /** The images it cannot have, as the note names them. */
  pictures: string[]
  /** The images that stay as they are when their file changes. */
  copies: string[]
  /** The text of the note that the file has no place for. */
  text: string
}

/** The most that the copies in a drawing take, as its page has it. */
const MOST_COPIES = 48 * 1024 * 1024

// A path in a Markdown link may have pairs of parentheses.
const LINK =
  /!?\[\[.*?\]\]|!?\[[^\]\n]*\]\((?:<[^>\n]*>|(?:[^()\s]|\([^()\s]*\))*)[^)\n]*\)/g

/**
 * The link in `written` in a form that opens and follows renames: a wikilink,
 * or a path or address alone. Markdown's `[text](path)` is neither.
 */
function elementLink(written: string): string {
  const link = written.match(LINK)?.[0]
  if (!link) return written
  if (/^!?\[\[/.test(link)) return link.replace(/^!/, "")
  const [, inside, plain = ""] =
    /\]\((?:<([^>]*)>|((?:[^()\s]|\([^()\s]*\))*))/.exec(link) ?? []
  return inside === undefined ? plain : inside.replaceAll(" ", "%20")
}

/** `text` as it reads, whatever its links lead to and its lines are. */
const words = (text: string) =>
  text.replace(/\[\[[^\]|]*(\|[^\]]*)?\]\]/g, "[[$1]]").replace(/\s+/g, "")

/** The text of the note, taken apart. `rest` gets what is in no known place. */
function readNote(text: string) {
  const rest: string[] = []
  const header = /^\uFEFF?---\r?\n([\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(
    text,
  )
  const comments = (header?.[1] ?? "")
    .split(/\r?\n/)
    .filter((line) => /^\s*#/.test(line) || /^[^"']*\s#/.test(line))
  rest.push(...comments)

  const from = header?.[0].length ?? 0
  const block = drawingBlock(text)
  const drawingAt = block?.index ?? text.length
  const before = text.slice(from, drawingAt)
  // The user may have such headings too, on the back of the note.
  const titles = [...before.matchAll(/^# Excalidraw Data[ \t]*$/gm)]
  const first =
    titles.at(-1) ??
    /^##? (?:Text Elements|Element Links|Embedded files)[ \t]*$/im.exec(before)
  const dataAt = first?.index ?? before.length
  rest.push(
    before
      .slice(0, dataAt)
      .replace(/^==⚠.*EXCALIDRAW VIEW.*$/m, "")
      .replace(/^%%\s*$(?![\s\S]*\S)/m, ""),
  )

  const sections = new Map<string, string>()
  const parts = before
    .slice(dataAt)
    .replace(/^# Excalidraw Data[ \t]*$/m, "")
    .split(/^##? (Text Elements|Element Links|Embedded files)[ \t]*$/im)
  rest.push(withoutMarks(parts[0] ?? ""))
  for (let at = 1; at < parts.length; at += 2) {
    const name = (parts[at] ?? "").toLowerCase()
    // One that is there twice is not the plugin's.
    if (sections.has(name)) rest.push(parts[at + 1] ?? "")
    else sections.set(name, withoutMarks(parts[at + 1] ?? ""))
  }
  // Between its heading and its code.
  rest.push(
    withoutMarks(/^.*\n([\s\S]*?)^```/m.exec(block?.[0] ?? "")?.[1] ?? ""),
  )
  const after = text.slice(drawingAt + (block?.[0].length ?? 0))
  return { rest, sections, after: withoutMarks(after) }
}

/** `text` without the `%%` around the plugin's part of the note. */
const withoutMarks = (text: string) => text.replace(/^%%[ \t]*$/gm, "")

/** The elements' own entries in the note, by id, and what is no such entry. */
function readTexts(section: string) {
  const texts = new Map<string, string>()
  let end = 0
  for (const found of section.matchAll(
    /([\s\S]*?)\s\^([\w-]{8})[ \t]*(?=\r?\n|$)/g,
  )) {
    texts.set(found[2] ?? "", (found[1] ?? "").trim())
    end = found.index + found[0].length
  }
  return { texts, rest: section.slice(end) }
}

function readLinks(section: string) {
  const links = new Map<string, string>()
  const rest: string[] = []
  for (const line of section.split(/\r?\n/)) {
    const [, id, link] = /^([\w-]+): *(.*\S)\s*$/.exec(line) ?? []
    if (id && link) links.set(id, link)
    else rest.push(line)
  }
  return { links, rest: rest.join("\n") }
}

/** What an image shows, and what comes after it in the note. */
function readSource(entry: string): [source: string, rest: string] {
  const end = entry.startsWith("$$")
    ? entry.lastIndexOf("$$") + 2
    : entry.search(/\r?\n|$/)
  return end > 2 ? [entry.slice(0, end).trim(), entry.slice(end)] : [entry, ""]
}

/**
 * The Obsidian drawing `text`, the note at `path`, as an `.excalidraw` file.
 * The same note makes the same text. Fails when the drawing, its properties or
 * one of its images cannot be read.
 */
export async function convertedDrawing(
  text: string,
  path: string,
  client: Pick<
    Client,
    "readFile" | "resolveLink" | "readProperties" | "writeProperties"
  >,
  doc: Document,
): Promise<ConvertedDrawing> {
  const scene = readScene(text)
  const { properties, error } = await client.readProperties(text, "markdown")
  if (error) throw new Error(`Its properties can't be read: ${error.message}`)

  const { rest, sections, after } = readNote(text)
  const { texts, rest: afterTexts } = readTexts(
    sections.get("text elements") ?? "",
  )
  const { links, rest: aroundLinks } = readLinks(
    sections.get("element links") ?? "",
  )
  const live = scene.elements.filter((element) => !element.isDeleted)
  const byId = new Map(live.map((element) => [element.id, element]))

  for (const [id, written] of texts) {
    if (!isShown(written, byId.get(id))) rest.push(written)
    else if (!links.has(id)) rest.push(...(written.match(LINK) ?? []).slice(1))
  }
  rest.push(afterTexts)
  for (const [id, link] of links) if (!byId.has(id)) rest.push(`${id}: ${link}`)
  rest.push(aroundLinks)

  const used = new Map(live.map((element) => [element.fileId, element]))
  const files: Record<string, unknown> = {}
  const data = new Map<string, (customData: unknown) => unknown>()
  const sources = new Map<string, string>()
  const copies: string[] = []
  const embedded = sections.get("embedded files") ?? ""
  const named = embeddedFiles(`## Embedded Files\n${embedded}`)
  const start = /^(?:[0-9a-f]{40}|[\w-]{21}): /m.exec(embedded)
  rest.push(embedded.slice(0, start?.index ?? embedded.length))
  // Where `embeddedFiles` stops.
  const end = embedded.search(/^%%|^#{1,2} /m)
  if (start && end > start.index) rest.push(embedded.slice(end))
  // One at a time, so that the images are never all in memory at once.
  for (const [id, entry] of named) {
    const [source, following] = readSource(entry)
    rest.push(following)
    const shape = used.get(id)
    if (!shape) {
      rest.push(source)
      continue
    }
    sources.set(id, source)
    const picture = await pictureOf(source, shape, path, client, doc)
    if (!picture) continue
    const { dataURL, formula, file, size = 0 } = picture
    if (size > LARGEST)
      throw new Error(`${file} is too large: an image takes 20 MB at most.`)
    files[id] = sceneFile(id, dataURL)
    if (formula !== undefined)
      data.set(id, (customData) =>
        withFormulaData(customData, { language: "latex", source: formula }),
      )
    // A link would end at the `#`.
    else if (file?.includes("#")) copies.push(file)
    else if (file)
      data.set(id, (customData) => withPictureFile(customData, `/${file}`))
  }
  // Those the drawing has in itself.
  for (const [id, file] of Object.entries(scene.files ?? {}))
    if (used.has(id)) files[id] ??= file
  if (JSON.stringify(files).length > MOST_COPIES)
    throw new Error("The images in the drawing take too much space.")

  const pictures = new Set<string>()
  const elements = live.map((element) => {
    const { id = "", fileId } = element
    const written = links.get(id) ?? linkIn(texts.get(id)) ?? element.link
    const next: SceneElement = { ...element }
    if (written) next.link = elementLink(written)
    if (element.type !== "image" || !fileId) return next
    if (!files[fileId]) {
      const source = sources.get(fileId)
      pictures.add(source ?? "an image the note does not name")
      if (source && /^(!?\[\[|https?:)/.test(source))
        next.link ||= elementLink(source)
    }
    const withData = data.get(fileId)
    if (withData) next.customData = withData(element.customData)
    return next
  })
  const file = JSON.stringify({ ...scene, elements, files }, null, 2)
  rest.push(after)
  return {
    drawing: await client.writeProperties(
      `${file}\n`,
      properties.filter(({ key }) => !key.startsWith("excalidraw-")),
      "drawing",
    ),
    pictures: [...pictures],
    copies,
    text: rest
      .map((part) => part.trim())
      .filter(Boolean)
      .join("\n\n"),
  }
}

const linkIn = (written: string | undefined) => written?.match(LINK)?.[0]

/** Whether `written`, the note's text of `element`, is what it shows. */
function isShown(written: string, element: SceneElement | undefined): boolean {
  if (!element) return false
  const { rawText, originalText, text, name } = element as Record<
    string,
    unknown
  >
  return [rawText, originalText, text, name].some(
    (shown) => typeof shown === "string" && words(shown) === words(written),
  )
}
