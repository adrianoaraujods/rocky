import "remark-obsidian-md/styles.css"
import "remark-obsidian-md/styles/dark-class.css"
import "katex/dist/katex.min.css"
import "./link.css"
import "./markdown-preview.css"

import { syntaxHighlighting } from "@codemirror/language"
import {
  EditorState,
  type Extension,
  Prec,
  type Range,
  StateEffect,
  StateField,
} from "@codemirror/state"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import { classHighlighter } from "@lezer/highlight"
import type { Client, LinkResolution } from "@rocky/client"
import {
  documentText,
  hasUrlScheme,
  heldOpenEffect,
  markChips,
} from "@rocky/editor"
import type { TableAnswer } from "@rocky/spreadsheet-frame"
import {
  type Construct,
  type ConstructProvider,
  constructProviders,
  inlineProviders,
  markdownProvider,
  type NoteParser,
  obsidianMd,
} from "codemirror-obsidian-md/editor"
import { parseWikiLink } from "remark-obsidian-md/syntax"

import { markdownLanguage } from "./code-languages.ts"
import { isDrawingNote } from "./drawing-note.ts"
import type { LinkPlace } from "./drawing-link.ts"
import type { DrawPicture, FramePicture } from "./frame-pictures.ts"
import { frontmatterLength } from "./frontmatter.ts"
import { imageMimeType } from "./image-tab.tsx"
import { decodeMarkdownDestination, wikiLinkLabel } from "./link-text.ts"
import { markdownBoxes } from "./markdown-boxes.ts"
import { markdownQuotes, quoteProvider } from "./markdown-callouts.ts"
import { codeProvider, markdownCode, ruleProvider } from "./markdown-code.ts"
import {
  type DrawMarkdown,
  FootnoteNumber,
  footnoteProvider,
} from "./markdown-footnotes.ts"
import { FORMATTING, formattingOf } from "./markdown-html.ts"
import { inlineExtras } from "./markdown-inline.ts"
import { mathsKeys, MathWidget, mathsProvider } from "./markdown-maths.ts"
import {
  definitionsOf,
  footnoteOf,
  IMAGE_SIZE,
  parseMarkdownPreview,
  parseTableRow,
  partParser,
  sourceOf,
} from "./markdown-parse.ts"
import { markdownTables, type TableMenuRequest } from "./markdown-table.ts"
import { drawSheet, noTable, type ShownSheet } from "./markdown-sheet.ts"
import { asksNewTab } from "./new-tab-click.ts"
import type { KeptAnswers } from "./kept-answers.ts"
import { isDrawingPath, isMarkdownPath, isSpreadsheetPath } from "./paths.ts"
import { keepCaretInPlace } from "./scroll-anchor.ts"
import { messageOf } from "./tab-state.tsx"
import { heldChanges } from "./use-pressed.ts"
import { readVaultText } from "./vault-text.ts"

export type MarkdownPreviewHost = {
  client: Pick<Client, "readFile" | "resolveLink">
  follow(target: string, chip: LinkPlace, newTab: boolean, from: string): void
  openWeb(url: string, system: boolean): boolean
  /**
   * Draws a drawing, or the one in a note, if it is still `wanted` when its
   * turn comes; none when nothing here shows drawings.
   */
  drawing?(
    text: string,
    path: string,
    wanted: () => boolean,
  ): ReturnType<DrawPicture> | undefined
  /**
   * Reads what `place`, the part of a link after `#`, names in a spreadsheet, if
   * it is still `wanted` when its turn comes. Without it, embedded spreadsheets
   * are links.
   */
  table?(
    path: string,
    place: string,
    wanted: () => boolean,
  ): Promise<TableAnswer>
  /** What each embed showed last, which stays until the next one is there. */
  lastDrawn?: KeptAnswers<FramePicture | ShownSheet>
  /** Opens the menu of a table's row or column. */
  openTableMenu?(request: TableMenuRequest): void
  /** Extensions whose keys go before those of a table's cell. */
  cellWriting?(): Extension
  /** More extensions for the editor of a table's cell. */
  cellExtensions?(): Extension
  /** A cell's editor was made, and does not have the focus yet. */
  onCellOpen?(editor: EditorView): void
}

const setPreviewFocus = StateEffect.define<boolean>()
/** Whether what the cursor is in shows its source, for a menu too. */
const previewFocus = StateField.define({
  create: () => ({ focused: false, held: false }),
  update(before, transaction) {
    let next = before
    for (const effect of transaction.effects) {
      if (effect.is(heldOpenEffect)) next = effect.value
      else if (effect.is(setPreviewFocus))
        next = { held: next.held, focused: next.held || effect.value }
    }
    return next
  },
})

function linkLabel(node: Construct["node"]): string {
  if ("value" in node && typeof node.value === "string") return node.value
  // A size after the last pipe is not part of what it says.
  if ("alt" in node && node.alt) return node.alt.replace(IMAGE_SIZE, "")
  if (!("children" in node)) return ""
  const children: Construct["node"][] = node.children ?? []
  const tags = new Set(
    [...formattingOf(children)].flatMap(([start, { end }]) => [start, end]),
  )
  return children
    .map((child, index) => (tags.has(index) ? "" : linkLabel(child)))
    .join("")
}

/** The size a picture says it has. */
export function pictureSize(svg: string) {
  const tag = /<svg[^>]*>/.exec(svg)?.[0] ?? ""
  const side = (name: string) =>
    Number(new RegExp(`\\s${name}="([\\d.]+)`).exec(tag)?.[1])
  const [width, height] = [side("width"), side("height")]
  return width > 0 && height > 0 ? { width, height } : undefined
}

type VaultWidgetOptions = ShownLink & {
  host: MarkdownPreviewHost
  ancestry: readonly string[]
}

class VaultWidget extends WidgetType {
  private static readonly disposers = new WeakMap<HTMLElement, () => void>()
  private readonly options: VaultWidgetOptions

  constructor(options: VaultWidgetOptions) {
    super()
    this.options = options
  }

  eq(other: VaultWidget) {
    return (
      this.options.host === other.options.host &&
      this.options.ancestry === other.options.ancestry &&
      this.options.target === other.options.target &&
      this.options.label === other.options.label &&
      this.options.embed === other.options.embed &&
      String(this.options.size) === String(other.options.size)
    )
  }

  toDOM(view: EditorView) {
    const { host, ancestry, target, label, embed, size } = this.options
    const doc = view.dom.ownerDocument
    const container = doc.createElement("span")
    const chip = doc.createElement("a")
    const from = ancestry[ancestry.length - 1] ?? ""
    // Where it leads, which a spreadsheet's embed tells more of once it is read.
    let leadsTo = target
    const external = hasUrlScheme(target)
    chip.textContent = label
    if (external) {
      if (/^(https?:|mailto:|tel:)/i.test(target)) {
        chip.href = target
        chip.target = "_blank"
        chip.rel = "noopener noreferrer"
        chip.className = "rocky-link"
      }
    } else {
      chip.setAttribute("href", target)
      chip.addEventListener("auxclick", (event) => {
        event.preventDefault()
        if (event.button === 1) host.follow(leadsTo, chip, true, from)
      })
    }
    chip.addEventListener("mousedown", (event) => {
      if (event.button === 0 || (event.button === 1 && !external))
        event.preventDefault()
    })
    chip.addEventListener("click", (event) => {
      const newTab = asksNewTab(event)
      if (!external) {
        event.preventDefault()
        host.follow(leadsTo, chip, newTab, from)
      } else if (
        /^https?:/i.test(target) &&
        host.openWeb(target, newTab || event.shiftKey)
      ) {
        event.preventDefault()
      }
    })
    container.append(chip)
    if (external) return container

    const resolution = host.client.resolveLink(from, target)
    markChips(container, {
      resolve: async () => (await resolution).status,
    })
    if (!embed) return container

    let alive = true
    const objectUrls: string[] = []
    let nested: EditorView | undefined
    // What loads makes the embed taller, and pushes what is under it away. A
    // link that is being pressed would lose its click.
    const changes = heldChanges()
    /** Shows what has loaded, if that is still wanted by then. */
    const show = (change: () => void) =>
      changes.run(() => {
        if (alive) change()
      })
    VaultWidget.disposers.set(container, () => {
      alive = false
      changes.stop()
      nested?.destroy()
      for (const url of objectUrls) URL.revokeObjectURL(url)
    })
    const image = (data: BlobPart, type: string) => {
      const img = doc.createElement("img")
      const url = URL.createObjectURL(new Blob([data], { type }))
      objectUrls.push(url)
      img.src = url
      img.alt = label
      if (size?.[1]) img.width = Number(size[1])
      // One too wide for the note keeps its shape. The app's styles take the
      // height of images from their width.
      if (size?.[2]) img.style.aspectRatio = `${size[1]} / ${size[2]}`
      img.addEventListener("load", () => view.requestMeasure(), { once: true })
      return img
    }
    container.className = "rocky-markdown-embed"
    // Pictures of drawings take their room before they have loaded, so that
    // the note does not jump.
    const drawn = (svg: string, className: string) => {
      const img = image(svg, "image/svg+xml")
      const natural = pictureSize(svg)
      if (natural && !size?.[2]) {
        if (!size?.[1]) img.width = natural.width
        img.style.aspectRatio = `${natural.width} / ${natural.height}`
      }
      img.className = className
      return img
    }
    const showDrawing = ({ light, dark }: FramePicture) => {
      chip.replaceChildren(
        drawn(light, "rocky-drawing-light"),
        drawn(dark, "rocky-drawing-dark"),
      )
      container.dataset.block = ""
    }
    const [file = "", ...rest] = target.split("#")
    const showSheet = (sheet: ShownSheet) => {
      container.replaceChildren(drawSheet(chip, sheet))
      leadsTo = `${file}#${sheet.table.place}`
      chip.setAttribute("href", leadsTo)
      container.dataset.block = ""
    }
    const last = `${from}\0${target}`
    const before = host.lastDrawn?.get(last)
    if (before && "table" in before) showSheet(before)
    else if (before) showDrawing(before)
    const keep = (shown: FramePicture | ShownSheet) =>
      host.lastDrawn?.set(last, shown)
    /** Leaves the link, and says why there is no picture or table. */
    const linkOnly = (reason?: string) => {
      host.lastDrawn?.delete(last)
      const change = () => {
        leadsTo = target
        delete container.dataset.block
        chip.setAttribute("href", target)
        chip.textContent = label
        container.replaceChildren(chip)
        if (!reason) return
        const says = doc.createElement("span")
        says.className = "rocky-embed-missing"
        says.textContent = ` ${reason}`
        container.append(says)
      }
      void show(() => keepCaretInPlace(view, change))
    }
    const draw = async (path: string, text: string) => {
      const picture = await host.drawing?.(text, path, () => alive)
      if (!alive) return
      if (!picture) return linkOnly()
      if (picture === "empty") return linkOnly("This drawing is empty")
      keep(picture)
      if (picture !== before)
        await show(() => keepCaretInPlace(view, () => showDrawing(picture)))
    }
    const tabulate = async (path: string) => {
      const answer = await host.table?.(path, rest.join("#"), () => alive)
      if (!alive) return
      if (!answer) return linkOnly()
      if (!("table" in answer)) return linkOnly(noTable(answer, path))
      const { table } = answer
      const shown = before && "table" in before ? before : undefined
      if (shown?.table === table && shown.path === path) return keep(shown)
      // Changed, it stays where the reader had scrolled it to.
      const { top = 0, left = 0 } = shown ?? {}
      const sheet = { path, table, top, left }
      keep(sheet)
      await show(() => keepCaretInPlace(view, () => showSheet(sheet)))
    }
    const drawingFailed = (cause: unknown) => {
      if (alive)
        linkOnly(`This drawing could not be shown: ${messageOf(cause)}`)
    }
    const sheetFailed = (cause: unknown) => {
      if (alive)
        linkOnly(`This spreadsheet could not be shown: ${messageOf(cause)}`)
    }
    void resolution
      .then(async (result) => {
        if (!alive) return
        if (result.status !== "resolved") {
          const isMissing = result.status === "missing"
          if (isMissing && host.table && isSpreadsheetPath(file))
            linkOnly(`There is no file “${file}”`)
          else if (before) linkOnly()
          return
        }
        if (isSpreadsheetPath(result.path)) {
          await tabulate(result.path).catch(sheetFailed)
          return
        }
        if (isDrawingPath(result.path)) {
          await readVaultText(host.client, result.path)
            .then((text) => (alive ? draw(result.path, text) : undefined))
            .catch(drawingFailed)
          return
        }
        // A Markdown note may be a drawing too: its text tells.
        if (before && !isMarkdownPath(result.path)) linkOnly()
        const type = imageMimeType(result.path)
        if (type) {
          const bytes = await host.client.readFile(result.path)
          if (!alive) return
          if (!bytes) throw new Error("The image is missing")
          const img = image(new Uint8Array(bytes), type)
          // To have its size; one that cannot be shown says so itself.
          await img.decode?.().catch(() => undefined)
          await show(() => {
            chip.replaceChildren(img)
            container.dataset.block = ""
            view.requestMeasure()
          })
        } else if (
          result.path.toLowerCase().endsWith(".md") &&
          !ancestry.includes(result.path) &&
          ancestry.length < 5
        ) {
          const text = await readVaultText(host.client, result.path)
          if (!alive) return
          if (isDrawingNote(text)) {
            // Without what draws it, its text says nothing: it is a link.
            await draw(result.path, text).catch(drawingFailed)
            return
          }
          if (before) linkOnly()
          const part = embeddedPart(text, target, result)
          await show(() => {
            const body = doc.createElement("span")
            body.className = "rocky-embedded-note"
            container.append(body)
            container.dataset.block = ""
            if (part === null) {
              body.classList.add("rocky-embed-missing")
              body.textContent = `Nothing in this note matches “${target.slice(target.indexOf("#") + 1)}”`
            } else {
              nested = readOnlyPreview(body, part, host, [
                ...ancestry,
                result.path,
              ])
            }
            view.requestMeasure()
          })
        } else if (result.path.toLowerCase().endsWith(".txt")) {
          const text = await readVaultText(host.client, result.path)
          if (!alive) return
          const preview = doc.createElement("span")
          preview.className = "rocky-embedded-text"
          preview.textContent =
            text.length > 400 ? `${text.slice(0, 400)}…` : text
          await show(() => {
            container.append(preview)
            container.dataset.block = ""
            view.requestMeasure()
          })
        }
      })
      .catch((cause: unknown) => {
        // The picture that shows is not that of the file any more.
        const shown = host.lastDrawn?.get(last)
        if (shown && "table" in shown) sheetFailed(cause)
        else if (shown) drawingFailed(cause)
        else if (alive) {
          chip.setAttribute("data-link-state", "missing")
          chip.setAttribute(
            "aria-description",
            "The embedded file could not be read",
          )
        }
      })
    return container
  }

  /** Lets go of every embed inside `dom`. */
  static release(dom: HTMLElement) {
    for (const embed of dom.querySelectorAll<HTMLElement>(
      ".rocky-markdown-embed",
    )) {
      VaultWidget.disposers.get(embed)?.()
      VaultWidget.disposers.delete(embed)
    }
  }

  destroy(dom: HTMLElement) {
    VaultWidget.disposers.get(dom)?.()
    VaultWidget.disposers.delete(dom)
  }
}

/** A note or a part of one, with the definitions the rest of it has. */
export type NotePart = { source: string; definitions: string }

/** A note, or a part of one, that is only read. */
function readOnlyPreview(
  parent: HTMLElement,
  { source, definitions }: NotePart,
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
): EditorView {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: source,
      extensions: [
        EditorState.readOnly.of(true),
        EditorState.changeFilter.of(() => false),
        EditorView.editable.of(false),
        obsidianMd(source, { parser: partParser(definitions) }),
        markdownPreview(host, ancestry, true),
      ],
    }),
  })
  if (/^[ \t>]*(?:```|~~~)/m.test(source))
    void markdownLanguage.load().then(
      (language) =>
        view.dispatch({
          effects: StateEffect.appendConfig.of([
            language,
            syntaxHighlighting(classHighlighter),
          ]),
        }),
      // Without its grammar the code is plain.
      () => {},
    )
  return view
}

/** What an embed shows of a note, or null when it has no such part. */
export function embeddedPart(
  file: string,
  target: string,
  result: Extract<LinkResolution, { status: "resolved" }>,
): NotePart | null {
  const text = documentText(file)
  const part = target.includes("#") ? target.slice(target.indexOf("#") + 1) : ""
  const block = part.startsWith("^")
  if (!block && !result.heading)
    return part
      ? null
      : {
          source: text.slice(frontmatterLength(text)).trimEnd(),
          definitions: "",
        }
  const constructs = parseMarkdownPreview(text)
  const source =
    block || !result.heading
      ? blockSource(text, constructs, part)
      : headingSource(
          text,
          constructs,
          documentText(file.slice(0, result.heading.offset)).length,
        )
  return source === null
    ? null
    : { source, definitions: definitionsOf(text, constructs) }
}

/** A heading and what is under it. */
function headingSource(
  text: string,
  constructs: readonly Construct[],
  from: number,
): string {
  const headings = constructs.filter((c) => c.node.type === "heading")
  const heading = headings.find((c) => c.from === from)?.node
  const next = headings.find(
    (c) =>
      c.from > from &&
      c.node.type === "heading" &&
      heading?.type === "heading" &&
      c.node.depth <= heading.depth,
  )
  return text.slice(from, next?.from).trimEnd()
}

/** The block a `^id` names: the one it ends, or the one above it. */
function blockSource(
  text: string,
  constructs: readonly Construct[],
  id: string,
): string | null {
  const alone = constructs.find(
    ({ type, from, to }) =>
      type === "paragraph" && text.slice(from, to).trim() === id,
  )
  if (alone) {
    // The last to end, and the outermost of those that end there.
    const end = Math.max(
      ...constructs.map(({ to }) => (to < alone.from ? to : -1)),
    )
    const above = constructs.find(({ to }) => to === end)
    return above ? sourceOf(text, above) : null
  }
  const mark = constructs.find(
    ({ type, from, to }) => type === "blockId" && text.slice(from, to) === id,
  )
  if (!mark) return null
  const around = constructs.filter(
    ({ from, to }) => from <= mark.from && to >= mark.to,
  )
  const block =
    around.find(({ type }) => type === "blockquote") ??
    around.findLast(({ type }) => type === "listItem") ??
    around.findLast(({ type }) => type === "heading" || type === "paragraph")
  return block ? sourceOf(text, block) : null
}

/** Where a link or an embed leads, and what is shown for it. */
export type ShownLink = {
  target: string
  label: string
  embed: boolean
  /** The width and height that an embed asks for, second and third. */
  size: RegExpMatchArray | null
}

/** What is shown for a link or an embed; none for another node. */
export function shownLink(node: Construct["node"]): ShownLink | undefined {
  // In a table the pipe before the alias is escaped.
  const wiki =
    node.type === "wikiLink" || node.type === "embed"
      ? parseWikiLink((node.value ?? "").replaceAll("\\|", "|"))
      : null
  const target =
    wiki?.rawTarget ??
    (node.type === "link" || node.type === "image"
      ? hasUrlScheme(node.url)
        ? node.url
        : decodeMarkdownDestination(node.url)
      : "")
  if (!target) return undefined
  // A picture from the web is a link: opening a note loads nothing from it.
  const embed =
    node.type === "embed" || (node.type === "image" && !hasUrlScheme(node.url))
  const size = embed
    ? (((node.type === "image" ? node.alt : wiki?.alias) ?? "").match(
        /^(?:.*\|)?(\d+)(?:x(\d+))?$/i,
      ) ?? null)
    : null
  const label =
    (node.type === "link" || node.type === "image"
      ? linkLabel(node)
      : size
        ? null
        : wiki?.alias) || (wiki ? wikiLinkLabel(target) : target)
  return { target, label, embed, size }
}

/** The widget of a link or an embed; none for another node. */
function vaultWidget(
  node: Construct["node"],
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
): VaultWidget | undefined {
  const link = shownLink(node)
  return link && new VaultWidget({ host, ancestry, ...link })
}

function vaultLinks(
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
): ConstructProvider {
  return {
    name: "rocky-vault-links",
    types: ["link", "wikiLink", "embed", "image"],
    decorate({ from, to, node }, { revealed }) {
      if (revealed) return
      const widget = vaultWidget(node, host, ancestry)
      return widget && Decoration.replace({ widget }).range(from, to)
    },
  }
}

/**
 * What a table's cell can hold: text on one line. A footnote stays as written,
 * since a cell does not know its number.
 */
const CELL_TYPES = new Set([
  // Drawn by nothing; its spelling is checked.
  "text",
  "strong",
  "emphasis",
  "inlineCode",
  "inlineMath",
  "link",
  "wikiLink",
  "embed",
  "obsidianHighlight",
  "obsidianComment",
  "delete",
  "escape",
  FORMATTING,
])
const parseCell: NoteParser = (text) =>
  parseMarkdownPreview(text).filter(({ type }) => CELL_TYPES.has(type))

/** Draws what a footnote says. */
function footnoteDrawer(
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
): DrawMarkdown {
  return (parent, source, definitions) => {
    const preview = readOnlyPreview(
      parent,
      { source, definitions },
      host,
      ancestry,
    )
    return () => preview.destroy()
  }
}

function tables(
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
  embedded: boolean,
) {
  const draw = footnoteDrawer(host, ancestry)
  return markdownTables({
    renderInline(node, view) {
      if (node.type === "inlineMath")
        return new MathWidget(node.value.replaceAll("\\|", "|"), false).toDOM(
          view,
        )
      const widget =
        FootnoteNumber.of(footnoteOf(node), draw) ??
        vaultWidget(node, host, ancestry)
      return widget?.toDOM(view) ?? null
    },
    release(dom) {
      VaultWidget.release(dom)
      FootnoteNumber.release(dom)
    },
    parseRow: parseTableRow,
    cellPreview: embedded
      ? undefined
      : (text) => [
          host.cellExtensions?.() ?? [],
          obsidianMd(text, { parser: parseCell }),
          textPreview(host, ancestry, false),
        ],
    cellWriting: host.cellWriting,
    onCellOpen: host.onCellOpen,
    openMenu: host.openTableMenu,
  })
}

export function markdownPreview(
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
  embedded = false,
) {
  return [
    textPreview(host, ancestry, embedded),
    markdownBoxes,
    markdownQuotes,
    markdownCode,
    tables(host, ancestry, embedded),
  ]
}

/** A mark goes around the widgets at its ends too, such as a link's. */
function aroundWidgets({ from, to, value }: Range<Decoration>) {
  return value.point
    ? value.range(from, to)
    : Decoration.mark({ ...value.spec, inclusive: true }).range(from, to)
}

function textPreview(
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
  embedded: boolean,
) {
  const providers = [
    {
      ...markdownProvider,
      types: markdownProvider.types.filter((type) => type !== "blockquote"),
    },
    quoteProvider,
    codeProvider,
    ruleProvider,
    ...inlineProviders.filter(
      ({ types }) =>
        !types.includes("wikiLink") && !types.includes("obsidianFootnote"),
    ),
    ...inlineExtras,
    footnoteProvider(footnoteDrawer(host, ancestry)),
    vaultLinks(host, ancestry),
    mathsProvider,
  ]
  return [
    EditorView.editorAttributes.of({
      class: "markdown-rendered rocky-markdown-preview",
    }),
    EditorView.lineWrapping,
    Prec.high(mathsKeys),
    previewFocus,
    EditorView.focusChangeEffect.of((_state, focusing) =>
      setPreviewFocus.of(focusing),
    ),
    // Selection transactions tell 0.3.0 to rebuild decorations. On focus
    // changes keep the selection and render its syntax only while editing.
    EditorState.transactionFilter.of((transaction) =>
      transaction.effects.some(
        (effect) => effect.is(setPreviewFocus) || effect.is(heldOpenEffect),
      )
        ? [
            transaction,
            { selection: transaction.newSelection, sequential: true },
          ]
        : transaction,
    ),
    ...providers.map((provider) =>
      constructProviders.of({
        ...provider,
        decorate(construct, context) {
          const drawn = provider.decorate(construct, {
            ...context,
            revealed:
              !embedded &&
              context.state.field(previewFocus).focused &&
              context.revealed,
          })
          return drawn && [drawn].flat().map(aroundWidgets)
        },
      }),
    ),
  ]
}
