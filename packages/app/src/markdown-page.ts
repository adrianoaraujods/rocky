import "./code-tab.css"
import "./link.css"

import { classHighlighter, highlightCode } from "@lezer/highlight"
import { toBase64 } from "@rocky/client"
import { hasUrlScheme } from "@rocky/editor"
import type { Construct } from "codemirror-obsidian-md/editor"
import { toDom } from "hast-util-to-dom"
import { render as renderMath } from "katex"
import {
  HIGHLIGHT_COLORS,
  remarkObsidianCallouts,
} from "remark-obsidian-md/syntax"
import remarkRehype, { type Options as RehypeOptions } from "remark-rehype"
import { unified } from "unified"

import { languageOf } from "./code-languages.ts"
import { isDrawingNote } from "./drawing-note.ts"
import { imageMimeType } from "./image-tab.tsx"
import { LATEX_LIMITS } from "./latex-limits.ts"
import { diagramPicture, isDiagram } from "./markdown-diagrams.ts"
import { type EmbedPlugins, embedReaders } from "./markdown-embeds.ts"
import { formattingOf } from "./markdown-html.ts"
import pageStyle from "./markdown-page.css?inline"
import { markdownTree } from "./markdown-parse.ts"
import {
  embeddedPart,
  type MarkdownPreviewHost,
  type NotePart,
  pictureSize,
  type ShownLink,
  shownLink,
} from "./markdown-preview.ts"
import { drawWholeSheet, noTable } from "./markdown-sheet.ts"
import { appStyles } from "./page-styles.ts"
import { isDrawingPath, isMarkdownPath, isSpreadsheetPath } from "./paths.ts"
import { messageOf } from "./tab-state.tsx"
import { readVaultText } from "./vault-text.ts"

// A whole Markdown note as a page to print (ADR-0045). Live preview has only
// the lines on screen, so the note's tree is made into HTML of its own, with
// the classes that the preview's style sheets know. Nothing of the note is
// ever read as HTML: its tags are text, as in live preview.

type Files = MarkdownPreviewHost["client"]

/** A node of the note's tree, and those that only the page has. */
type Part = {
  type: string
  value?: string
  children?: Part[]
  identifier?: string
  url?: string
  alt?: string | null
  checked?: boolean | null
  lang?: string | null
  depth?: number
  position?: Construct["node"]["position"]
  data?: { hName?: string; hProperties?: Record<string, unknown> }
  /** Puts what is drawn in the element of a `rockyDrawn`. */
  draw?: (element: HTMLElement) => void
}

/** The page being made, and what in it takes a while to draw. */
type Page = {
  doc: Document
  host: Pick<MarkdownPreviewHost, "client" | "drawing" | "table">
  drawing: Promise<void>[]
}

const element = (
  name: string,
  className: string | undefined,
  children: Part[],
): Part => ({
  type: "rockyElement",
  data: {
    hName: name,
    hProperties: className ? { className: [className] } : {},
  },
  children,
})
const text = (value: string): Part => ({ type: "text", value })
/** An element that `draw` fills. */
const drawn = (
  name: string,
  className: string | undefined,
  draw: NonNullable<Part["draw"]>,
): Part => ({ ...element(name, className, []), type: "rockyDrawn", draw })

function withClass(part: Part, ...className: string[]): Part {
  part.data = { ...part.data, hProperties: { className } }
  return part
}

/** What has blocks in it, as in `markdown-parse.ts`, and a note itself. */
const HOLDS_BLOCKS = new Set([
  "root",
  "blockquote",
  "footnoteDefinition",
  "listItem",
])
/** What the source of a block of HTML is in, once its links are found. */
const IN_SOURCE = new Set(["html", "link", "wikiLink"])

const COMMENTS = /^\s*(?:<!--[\s\S]*?-->\s*)+$/
const BLOCK_ID = /(?:^|\s)\^[A-Za-z0-9-]+\s*$/

const isComment = ({ type, value = "" }: Part) =>
  type === "obsidianComment" || (type === "html" && COMMENTS.test(value))

/** Reads the tree of one note, or of a part of one. */
class NoteReader {
  private readonly page: Page
  private readonly body: string
  private readonly ancestry: readonly string[]
  private readonly urls = new Map<string, string>()
  private readonly named = new Set<string>()
  /** Where the part shown ends: the rest is what it may name. */
  private readonly end: number
  /** The definitions of footnotes written in the text. */
  readonly inline: Part[] = []

  constructor(
    page: Page,
    body: string,
    end: number,
    ancestry: readonly string[],
  ) {
    this.page = page
    this.body = body
    this.end = end
    this.ancestry = ancestry
  }

  /** Notes what the note defines and names, and leaves its comments out. */
  scan(part: Part) {
    if (part.type === "definition" && part.identifier && part.url)
      if (!this.urls.has(part.identifier))
        this.urls.set(part.identifier, part.url)
    if (part.type === "footnoteReference" && part.identifier)
      this.named.add(part.identifier)
    if (!part.children) return
    part.children = part.children.filter((child) => !isComment(child))
    for (const child of part.children) this.scan(child)
  }

  /** What is in `part`, as the page shows it. */
  read(part: Part, inTable = false): Part[] {
    const children = part.children ?? []
    if (HOLDS_BLOCKS.has(part.type) || part.type === "calloutPart")
      return this.sources(children).flatMap((child) => this.shown(child, false))
    const formatting = formattingOf(
      children.map(({ type, value }) => ({ type, value })),
    )
    const until = (from: number, to: number): Part[] => {
      const parts: Part[] = []
      for (let at = from; at < to; at++) {
        const child = children[at]
        const tag = formatting.get(at)
        // One that ends after what it is in did not start in it.
        if (tag && tag.end < to) {
          parts.push(element(tag.tag, undefined, until(at + 1, tag.end)))
          at = tag.end
        } else if (child) parts.push(...this.shown(child, inTable))
      }
      return parts
    }
    return until(0, children.length)
  }

  /** The blocks of HTML among `children`, as paragraphs of their source. */
  private sources(children: readonly Part[]): Part[] {
    const blocks: Part[] = []
    let source: Part | undefined
    for (const child of children) {
      if (!IN_SOURCE.has(child.type)) {
        source = undefined
        blocks.push(child)
        continue
      }
      // Two blocks have a line between them.
      const follows =
        source?.children?.at(-1)?.type !== "html" || child.type !== "html"
      if (!source || !follows) {
        source = { type: "rockySource", children: [] }
        blocks.push(source)
      }
      source.children?.push(child)
    }
    return blocks
  }

  private shown(part: Part, inTable: boolean): Part[] {
    const { type, value = "" } = part
    /** The same, with what is in it as the page shows it. */
    const kept = () => {
      if (part.children) part.children = this.read(part, inTable)
      return part
    }
    switch (type) {
      case "text":
        return lines(value)
      case "html":
        return /^<br\s*\/?>$/i.test(value) ? [{ type: "break" }] : lines(value)
      case "rockySource":
        return [
          element(
            "p",
            "rocky-page-source",
            (part.children ?? []).flatMap((child) =>
              child.type === "html"
                ? [{ type: "rockyRaw", value: child.value }]
                : this.shown(child, false),
            ),
          ),
        ]
      case "heading":
        withoutBlockId(part)
        return [
          withClass(
            kept(),
            "cm-obsidian-heading",
            `cm-obsidian-h${part.depth}`,
          ),
        ]
      case "paragraph":
      case "tableCell":
        withoutBlockId(part)
        kept()
        // The page is read as HTML, where no `<p>` can have a block in it.
        if (type === "paragraph" && hasBlock(part))
          part.data = {
            hName: "div",
            hProperties: { className: ["rocky-page-paragraph"] },
          }
        // What was only a comment or an id leaves no empty line.
        return part.children?.length || type === "tableCell" ? [part] : []
      case "strong":
        return [withClass(kept(), "cm-obsidian-strong")]
      case "emphasis":
        return [withClass(kept(), "cm-obsidian-em")]
      case "inlineCode":
        return [withClass(part, "cm-obsidian-code")]
      case "blockquote":
        return [element("div", "rocky-quote", this.read(part))]
      case "listItem":
        return [this.item(part)]
      case "table":
        return [
          element("div", "rocky-table", [
            element("div", "rocky-table-scroll", [
              {
                ...part,
                children: part.children?.map((row) => this.row(row)),
                data: {
                  hProperties: {
                    style: `--rocky-columns: ${part.children?.[0]?.children?.length ?? 1}`,
                  },
                },
              },
            ]),
          ]),
        ]
      case "callout":
        // Never a `<details>`: on paper nothing opens a folded one.
        part.data = {
          hName: "div",
          hProperties: { ...part.data?.hProperties, className: ["callout"] },
        }
        delete part.data.hProperties?.open
        return [kept()]
      case "calloutPart":
        part.data = { ...part.data, hName: "div" }
        if (isTitle(part)) {
          const [icon, title] = part.children ?? []
          if (title) title.children = this.title(title)
          part.children = [icon, title].filter((one) => one !== undefined)
          return [part]
        }
        return [kept()]
      case "code":
        return [this.code(part)]
      case "inlineMath":
      case "math":
        return [this.maths(part, inTable)]
      case "obsidianHighlight":
        return [this.highlight(part, inTable)]
      case "obsidianFootnote":
        return [this.footnote(value)]
      case "footnoteDefinition":
        return this.definition(part)
      case "linkReference":
      case "imageReference":
        return this.shown(
          {
            ...part,
            type: type === "linkReference" ? "link" : "image",
            url: this.urls.get(part.identifier ?? "") ?? "",
          },
          inTable,
        )
      case "link":
      case "image":
      case "wikiLink":
      case "embed":
        return this.link(part)
      default:
        return [kept()]
    }
  }

  private title(title: Part): Part[] {
    return this.read({ type: "paragraph", children: title.children })
  }

  private row(row: Part): Part {
    return {
      ...row,
      children: row.children?.flatMap((cell) => {
        withoutBlockId(cell)
        return [{ ...cell, children: this.read(cell, true) }]
      }),
    }
  }

  private item(part: Part): Part {
    const [first] = part.children ?? []
    part.children = this.read(part)
    const [shown] = part.children
    // As in live preview, by its first line and not by the items in it.
    if (part.checked && first?.type === "paragraph" && shown === first)
      first.children = [
        element("span", "cm-obsidian-task-done", first.children ?? []),
      ]
    return part
  }

  private code(part: Part): Part {
    const { value = "", lang } = part
    const { page } = this
    if (value.trim() && isDiagram(part as Construct["node"]))
      return drawn("div", "rocky-diagram", (box) => {
        page.drawing.push(drawDiagram(box, value))
      })
    return drawn("div", "rocky-code", (box) => {
      const head = page.doc.createElement("div")
      head.className = "rocky-code-language"
      head.textContent = /^[^\s{]+/.exec(lang ?? "")?.[0] ?? ""
      const code = page.doc.createElement("pre")
      code.textContent = value
      box.append(...(head.textContent ? [head] : []), code)
      page.drawing.push(colour(code, value, lang ?? ""))
    })
  }

  private maths({ value = "", position }: Part, inTable: boolean): Part {
    const display =
      !inTable && this.body.startsWith("$$", position?.start.offset ?? -1)
    return drawn(
      display ? "div" : "span",
      display ? "rocky-display-math" : undefined,
      (box) =>
        renderMath(inTable ? value.replaceAll("\\|", "|") : value, box, {
          ...LATEX_LIMITS,
          displayMode: display,
          throwOnError: false,
          output: "html",
        }),
    )
  }

  private highlight(part: Part, inTable: boolean): Part {
    const inside = (part.value ?? "").slice(2, -2)
    const first = String.fromCodePoint(inside.codePointAt(0) ?? 0)
    const color = (HIGHLIGHT_COLORS as Record<string, string>)[first]
    const children = part.children
      ? this.read(part, inTable)
      : lines(inside.slice(color ? first.length : 0))
    return {
      ...element("mark", undefined, children),
      data: {
        hName: "mark",
        hProperties: color ? { "data-highlight": color } : {},
      },
    }
  }

  private footnote(value: string): Part {
    // No footnote of the note can have a space in its name.
    const identifier = `inline ${this.inline.length}`
    const { tree } = markdownTree(value)
    const definition: Part = {
      type: "footnoteDefinition",
      identifier,
      children: [],
    }
    this.inline.push(definition)
    this.scan(tree as Part)
    definition.children = this.read(tree as Part)
    return { type: "footnoteReference", identifier }
  }

  private definition(part: Part): Part[] {
    const { identifier = "", position } = part
    part.children = this.read(part)
    // Those named are at the end of the note.
    if (this.named.has(identifier)) return [part]
    if ((position?.start.offset ?? 0) >= this.end) return []
    return [
      element("div", "rocky-footnote-definition", [
        text(`[^${identifier}]: `),
        ...part.children,
      ]),
    ]
  }

  private link(part: Part): Part[] {
    const link = shownLink(part as Construct["node"])
    if (!link) return []
    const { target, label, embed } = link
    if (embed) {
      const { page, ancestry } = this
      return [
        drawn("span", "rocky-markdown-embed", (box) => {
          page.drawing.push(drawEmbed(page, box, link, ancestry))
        }),
      ]
    }
    // A file of the vault is not there for who reads the PDF.
    if (!/^(?:https?:|mailto:|tel:)/i.test(target))
      return [
        hasUrlScheme(target)
          ? text(label)
          : element("span", "rocky-link", [text(label)]),
      ]
    return [
      {
        ...element("a", "rocky-link", [text(label)]),
        data: {
          hName: "a",
          hProperties: { className: ["rocky-link"], href: target },
        },
      },
    ]
  }
}

/** Whether something in `part` is drawn as a block. */
const hasBlock = ({ children = [] }: Part): boolean =>
  children.some(
    (child) =>
      (child.type === "rockyDrawn" &&
        child.data?.hProperties?.className !== undefined) ||
      hasBlock(child),
  )

const isTitle = ({ data }: Part) =>
  (data?.hProperties?.className as string[] | undefined)?.includes(
    "callout-title",
  ) ?? false

/** A text with its lines, each on a line of its own as in live preview. */
function lines(value: string): Part[] {
  return value
    .split(/[ \t]*\r?\n[ \t]*/)
    .flatMap((line, index) => [
      ...(index > 0 ? [{ type: "break" }] : []),
      ...(line ? [text(line)] : []),
    ])
}

function withoutBlockId({ children = [] }: Part) {
  const last = children.at(-1)
  if (last?.type !== "text" || !last.value) return
  last.value = last.value.replace(BLOCK_ID, "")
  if (!last.value) children.pop()
}

/** Colours `code` by its language, as the preview does; plain without one. */
async function colour(code: HTMLElement, value: string, info: string) {
  const language = languageOf(info)
  if (!language) return
  const support = await language.load().catch(() => undefined)
  if (!support) return
  const doc = code.ownerDocument
  code.textContent = ""
  highlightCode(
    value,
    support.language.parser.parse(value),
    classHighlighter,
    (part, classes) => {
      if (!classes) return code.append(part)
      const token = doc.createElement("span")
      token.className = classes
      token.textContent = part
      code.append(token)
    },
    () => code.append("\n"),
  )
}

const svgUrl = (svg: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

async function drawDiagram(box: HTMLElement, source: string) {
  const doc = box.ownerDocument
  const failed = (reason?: string) => {
    const code = doc.createElement("pre")
    code.className = "rocky-code"
    code.textContent = source
    box.replaceChildren(code)
    if (!reason) return
    const says = doc.createElement("div")
    says.className = "rocky-diagram-error"
    says.textContent = `This diagram could not be drawn: ${reason}`
    box.append(says)
  }
  try {
    const picture = await diagramPicture({ text: source })
    if (picture === "empty") return failed()
    const image = doc.createElement("img")
    image.alt = "Mermaid diagram"
    image.src = svgUrl(picture.light)
    box.replaceChildren(image)
  } catch (cause) {
    failed(messageOf(cause).split("\n")[0])
  }
}

/** Draws what an embed shows, by the rules of live preview's own. */
async function drawEmbed(
  { doc, host, ...page }: Page,
  box: HTMLElement,
  { target, label, size }: ShownLink,
  ancestry: readonly string[],
): Promise<void> {
  const name = doc.createElement("span")
  name.className = "rocky-link"
  name.textContent = label
  box.append(name)
  /** Leaves the name, and says why there is nothing else. */
  const missing = (reason: string) => {
    const says = doc.createElement("span")
    says.className = "rocky-embed-missing"
    says.textContent = ` ${reason}`
    box.append(says)
  }
  const show = (...shown: Node[]) => {
    box.dataset.block = ""
    box.replaceChildren(...shown)
  }
  const image = (src: string, natural?: { width: number; height: number }) => {
    const picture = doc.createElement("img")
    picture.src = src
    picture.alt = label
    const [, width = natural?.width, height] = size ?? []
    if (width) picture.setAttribute("width", String(width))
    if (height) picture.style.aspectRatio = `${width} / ${height}`
    else if (natural)
      picture.style.aspectRatio = `${natural.width} / ${natural.height}`
    show(picture)
  }
  const draw = async (path: string, content: string) => {
    const picture = await host.drawing?.(content, path, () => true)
    if (picture === "empty") missing("This drawing is empty")
    else if (picture) image(svgUrl(picture.light), pictureSize(picture.light))
  }
  const [file = "", ...place] = target.split("#")
  try {
    const from = ancestry.at(-1) ?? ""
    const result = await host.client.resolveLink(from, target)
    if (result.status !== "resolved") {
      if (result.status === "missing") missing(`There is no file “${file}”`)
      return
    }
    const { path } = result
    const type = imageMimeType(path)
    if (isSpreadsheetPath(path)) {
      const answer = await host.table?.(path, place.join("#"), () => true)
      if (!answer) return
      if (!("table" in answer)) return missing(noTable(answer, path))
      show(drawWholeSheet(name, { path, table: answer.table }))
    } else if (isDrawingPath(path)) {
      await draw(path, await readVaultText(host.client, path))
    } else if (type) {
      const bytes = await host.client.readFile(path)
      if (!bytes) throw new Error("the image is missing")
      image(`data:${type};base64,${toBase64(new Uint8Array(bytes))}`)
    } else if (path.toLowerCase().endsWith(".txt")) {
      const all = await readVaultText(host.client, path)
      const preview = doc.createElement("span")
      preview.className = "rocky-embedded-text"
      preview.textContent = all.length > 400 ? `${all.slice(0, 400)}…` : all
      box.dataset.block = ""
      box.append(preview)
    } else if (
      isMarkdownPath(path) &&
      !ancestry.includes(path) &&
      ancestry.length < 5
    ) {
      const content = await readVaultText(host.client, path)
      if (isDrawingNote(content)) return await draw(path, content)
      const note = doc.createElement("div")
      note.className = "rocky-embedded-note"
      const part = embeddedPart(content, target, result)
      box.dataset.block = ""
      box.append(note)
      if (part === null) {
        note.classList.add("rocky-embed-missing")
        note.textContent = `Nothing in this note matches “${place.join("#")}”`
        return
      }
      const inside: Page = { ...page, doc, host, drawing: [] }
      drawNote(inside, note, part, [...ancestry, path])
      await allDrawn(inside)
    }
  } catch (cause) {
    missing(`This file could not be shown: ${messageOf(cause)}`)
  }
}

/** Waits for all that takes a while, and for what that brings. */
async function allDrawn({ drawing }: Page) {
  for (let one = drawing.shift(); one; one = drawing.shift()) await one
}

/** What the page draws itself, by the element it is for. */
const drawers = new WeakMap<object, NonNullable<Part["draw"]>>()

const handlers = {
  rockyRaw: (_state: unknown, { value = "" }: Part) => ({
    type: "text",
    value,
  }),
  rockyDrawn: (_state: unknown, { data, draw }: Part) => {
    const made = {
      type: "element",
      tagName: data?.hName ?? "div",
      properties: data?.hProperties ?? {},
      children: [],
    }
    if (draw) drawers.set(made, draw)
    return made
  },
} as RehypeOptions["handlers"]

/** Draws a note, or a part of one, in `parent`. */
function drawNote(
  page: Page,
  parent: HTMLElement,
  { source, definitions }: NotePart,
  ancestry: readonly string[],
) {
  const { tree, body } = markdownTree(
    definitions ? `${source}\n\n${definitions}` : source,
  )
  const length = definitions ? source.length : Number.POSITIVE_INFINITY
  remarkObsidianCallouts(undefined as never)(
    tree,
    { value: body } as never,
    () => {},
  )
  const root = tree as Part
  const reader = new NoteReader(page, body, length, ancestry)
  reader.scan(root)
  root.children = reader.read(root)
  root.children.push(...reader.inline)
  const hast = unified()
    .use(remarkRehype, {
      handlers,
      // Nothing to press on paper.
      footnoteBackContent: () => [],
    })
    .runSync(tree)
  const shown = toDom(hast as Parameters<typeof toDom>[0], {
    document: page.doc,
    fragment: true,
    afterTransform(node, dom) {
      drawers.get(node)?.(dom as HTMLElement)
    },
  }) as DocumentFragment
  // They are named by their line above them.
  shown.querySelector("#footnote-label")?.remove()
  // The page has no address, so some browsers make one of the app's of `#…`.
  for (const number of shown.querySelectorAll("[data-footnote-ref]"))
    number.removeAttribute("href")
  // Browsers draw a box that cannot be used in grey.
  for (const box of shown.querySelectorAll("input")) box.disabled = false
  parent.append(shown)
}

/**
 * The preview's styles win over the reset of the app's. Each app's build links
 * the sheets in an order of its own, which would decide this otherwise.
 */
const LAYERS =
  "@layer properties, theme, base, components, utilities, rocky-markdown;"

/**
 * The page of a Markdown note: a document of its own with all it shows in it,
 * in the light theme, which reads nothing from anywhere and runs no scripts.
 * `text` is the note with its edits that are not saved.
 */
export async function markdownPage(
  { path, title, text: note }: { path: string; title: string; text: string },
  client: Files,
  plugins: () => EmbedPlugins,
): Promise<Document> {
  if (isDrawingNote(note))
    throw new Error("it is a drawing, which can't be exported yet")
  // It has no window, so nothing in it loads or runs.
  const doc = document.implementation.createHTMLDocument(title)
  doc.documentElement.lang = document.documentElement.lang
  const policy = doc.createElement("meta")
  policy.httpEquiv = "Content-Security-Policy"
  policy.content =
    "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"
  const charset = doc.createElement("meta")
  charset.setAttribute("charset", "utf-8")
  doc.head.prepend(charset, policy)
  for (const css of [LAYERS, ...(await appStyles()), pageStyle]) {
    const style = doc.createElement("style")
    style.textContent = css
    doc.head.append(style)
  }

  // As the editor's elements are, whose styles these are.
  const editor = doc.createElement("main")
  editor.className =
    "cm-editor markdown-rendered rocky-markdown-preview rocky-page"
  editor.dataset.codeEditor = ""
  const scroller = doc.createElement("div")
  scroller.className = "cm-scroller"
  editor.append(scroller)
  doc.body.append(editor)
  const page: Page = {
    doc,
    host: { client, ...embedReaders(client, plugins) },
    drawing: [],
  }
  drawNote(page, scroller, { source: note, definitions: "" }, [path])
  await allDrawn(page)
  return doc
}
