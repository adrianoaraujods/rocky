import "remark-obsidian-md/styles.css"
import "remark-obsidian-md/styles/dark-class.css"
import "katex/dist/katex.min.css"
import "./markdown-preview.css"

import {
  EditorState,
  type Extension,
  StateEffect,
  StateField,
  Text,
} from "@codemirror/state"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { Client, LinkResolution } from "@rocky/client"
import { hasUrlScheme, markChips } from "@rocky/editor"
import {
  blockIdParser,
  calloutEmbed,
  type Construct,
  type ConstructProvider,
  constructProviders,
  createNoteParser,
  frontmatterLength,
  inlineProviders,
  markdownProvider,
  type NoteParser,
  obsidianMd,
} from "codemirror-obsidian-md/editor"
import { render as renderMath } from "katex"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import { parseWikiLink, remarkObsidianMd } from "remark-obsidian-md/syntax"
import remarkParse from "remark-parse"
import { unified } from "unified"

import { imageMimeType } from "./image-tab.tsx"
import { withLineFeeds } from "./lone-cr.ts"
import { markdownTables, type TableMenuRequest } from "./markdown-table.ts"
import { readVaultText } from "./vault-text.ts"

export type MarkdownPreviewHost = {
  client: Pick<Client, "readFile" | "resolveLink">
  follow(target: string, chip: Element, beside: boolean, from: string): void
  openWeb(url: string, system: boolean): boolean
  /** Opens the menu of a table's row or column. */
  openTableMenu?(request: TableMenuRequest): void
  /** More extensions for the editor of a table's cell. */
  cellExtensions?(): Extension
  /** A cell's editor was made, and does not have the focus yet. */
  onCellOpen?(editor: EditorView): void
}

const parseNote = blockIdParser()
// The published bundle also registers an embed provider. Rocky owns those ranges.
const calloutProvider = EditorState.create({ extensions: calloutEmbed() })
  .facet(constructProviders)
  .find((provider) => provider.types.includes("blockquote"))

const markdownBlocks: ConstructProvider = {
  ...markdownProvider,
  decorate(construct, context) {
    if (construct.type === "blockquote" && calloutProvider) {
      const { state } = context
      const first = state.doc.lineAt(construct.from)
      // 0.3.0's callout matcher rejects a trailing CR. The provider sees a
      // same-length, preview-only line so its source positions stay valid.
      const calloutState = first.text.endsWith("\r")
        ? EditorState.create({
            doc: state.doc.replace(first.to - 1, first.to, Text.of([" "])),
          })
        : state
      const callout = calloutProvider.decorate(construct, {
        ...context,
        state: calloutState,
      })
      if (callout) return callout
    }
    return markdownProvider.decorate(construct, context)
  },
}

function resolveReferences(
  constructs: ReturnType<NoteParser>,
): ReturnType<NoteParser> {
  const definitions = new Map<string, string>()
  for (const { node } of constructs) {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url)
    }
  }
  return constructs.map((construct) => {
    const { node } = construct
    if (node.type !== "linkReference") return construct
    const url = definitions.get(node.identifier)
    if (url === undefined) return construct
    return {
      ...construct,
      type: "link",
      node: { type: "link", url, children: node.children },
    }
  })
}
const parseMath = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkObsidianMd)
  .freeze()

/** A row of dashes, which every table has. */
const TABLE_DASHES = /^[^\n]*-[ \t:|]*\r?$/m

/** The definitions of a note, for the links in its tables. */
function resolveCellLinks(
  table: Construct["node"],
  definitions: Map<string, string>,
) {
  const pending: Construct["node"][] = [table]
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (!("children" in node) || !node.children) continue
    for (const [index, child] of node.children.entries()) {
      const url =
        child.type === "linkReference" && definitions.get(child.identifier)
      if (url)
        node.children[index] = { type: "link", url, children: child.children }
      pending.push(node.children[index] ?? child)
    }
  }
}

// 0.3.0 drops tables and math nodes before providers can see them. Add their
// original ranges from the same remark pipeline, excluding source-only regions
// and comments.
export const parseMarkdownPreview: NoteParser = (text) => {
  const mayHaveTable = text.includes("|") && TABLE_DASHES.test(text)
  if (!text.includes("$") && !mayHaveTable)
    return resolveReferences(parseNote(text))
  const offset = frontmatterLength(text)
  const pending = [...parseMath.parse(text.slice(offset)).children]
  const found: Construct[] = []
  const definitions = new Map<string, string>()
  const ends = new Map<string, number>()
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node || node.type === "footnoteDefinition") continue
    if (node.type === "blockquote" || node.type === "listItem")
      ends.set(
        `${node.type} ${(node.position?.start.offset ?? 0) + offset}`,
        (node.position?.end.offset ?? 0) + offset,
      )
    if (
      node.type === "math" ||
      node.type === "inlineMath" ||
      node.type === "table"
    ) {
      const from = (node.position?.start.offset ?? 0) + offset
      const to = (node.position?.end.offset ?? 0) + offset
      if (to > from) found.push({ type: node.type, from, to, node })
    } else if (node.type === "definition") {
      // The first of the note wins; they come out last to first.
      if (!definitions.has(node.identifier))
        definitions.set(node.identifier, node.url)
    } else if ("children" in node) {
      for (const child of (node.children ?? []).toReversed())
        pending.push(child)
    }
  }
  // Tables take most of a parse, and the note's own parser drops them: it
  // reads the note with their rows blank.
  let rest = text
  for (const { node, from, to } of found) {
    if (node.type !== "table") continue
    resolveCellLinks(node, definitions)
    const blank = text
      .slice(from, to)
      .split("\n")
      .map((line, index) => {
        const kept = index === 0 ? "" : (/^[\s>]*/.exec(line)?.[0] ?? "")
        return kept + line.slice(kept.length).replace(/[^\r]/g, " ")
      })
      .join("\n")
    rest = rest.slice(0, from) + blank + rest.slice(to)
  }
  // A quote or list that ends with a table still ends after it.
  const constructs = resolveReferences(parseNote(rest)).map((construct) => {
    const to = ends.get(`${construct.type} ${construct.from}`)
    return to === undefined ? construct : { ...construct, to }
  })
  const comments = constructs.filter((c) => c.type === "obsidianComment")
  return [
    ...constructs,
    ...found.filter(
      ({ from, to }) => !comments.some((c) => c.from < to && c.to > from),
    ),
  ]
}

const setPreviewFocus = StateEffect.define<boolean>()
const previewFocus = StateField.define({
  create: () => false,
  update(focused, transaction) {
    return (
      transaction.effects.find((effect) => effect.is(setPreviewFocus))?.value ??
      focused
    )
  },
})

class MathWidget extends WidgetType {
  readonly value: string
  readonly display: boolean

  constructor(value: string, display: boolean) {
    super()
    this.value = value
    this.display = display
  }

  eq(other: MathWidget) {
    return this.value === other.value && this.display === other.display
  }

  toDOM(view: EditorView) {
    const element = view.dom.ownerDocument.createElement("span")
    if (this.display) element.className = "rocky-display-math"
    renderMath(this.value, element, {
      displayMode: this.display,
      throwOnError: false,
      trust: false,
      maxExpand: 1000,
      maxSize: 20,
    })
    return element
  }

  ignoreEvent() {
    return false
  }
}

const maths: ConstructProvider = {
  name: "rocky-maths",
  types: ["math", "inlineMath"],
  decorate({ from, to, node }, { revealed }) {
    if (revealed || (node.type !== "math" && node.type !== "inlineMath")) return
    return Decoration.replace({
      widget: new MathWidget(node.value, node.type === "math"),
      block: node.type === "math",
    }).range(from, to)
  },
}

function markdownTarget(url: string): string {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

function linkLabel(node: Construct["node"]): string {
  if ("value" in node && typeof node.value === "string") return node.value
  if ("alt" in node && node.alt) return node.alt
  return "children" in node
    ? (node.children?.map(linkLabel).join("") ?? "")
    : ""
}

type VaultWidgetOptions = {
  host: MarkdownPreviewHost
  ancestry: readonly string[]
  target: string
  label: string
  embed: boolean
  size: RegExpMatchArray | null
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
    const external = hasUrlScheme(target)
    chip.textContent = label
    if (external) {
      if (/^(https?:|mailto:|tel:)/i.test(target)) {
        chip.href = target
        chip.target = "_blank"
        chip.rel = "noopener noreferrer"
        chip.className = "external-link"
      }
    } else {
      chip.setAttribute("href", target)
      chip.addEventListener("auxclick", (event) => event.preventDefault())
    }
    chip.addEventListener("mousedown", (event) => {
      if (event.button === 0) event.preventDefault()
    })
    chip.addEventListener("click", (event) => {
      const beside = event.ctrlKey || event.metaKey
      if (!external) {
        event.preventDefault()
        host.follow(target, chip, beside, from)
      } else if (
        /^https?:/i.test(target) &&
        host.openWeb(target, beside || event.shiftKey)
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
    let objectUrl: string | undefined
    let nested: EditorView | undefined
    VaultWidget.disposers.set(container, () => {
      alive = false
      nested?.destroy()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    })
    container.className = "rocky-markdown-embed"
    void resolution
      .then(async (result) => {
        if (!alive || result.status !== "resolved") return
        const type = imageMimeType(result.path)
        if (type) {
          const bytes = await host.client.readFile(result.path)
          if (!alive) return
          if (!bytes) throw new Error("The image is missing")
          const img = doc.createElement("img")
          objectUrl = URL.createObjectURL(
            new Blob([new Uint8Array(bytes)], { type }),
          )
          img.src = objectUrl
          img.alt = label
          if (size?.[1]) img.width = Number(size[1])
          if (size?.[2]) img.height = Number(size[2])
          img.addEventListener("load", () => view.requestMeasure(), {
            once: true,
          })
          chip.replaceChildren(img)
        } else if (
          result.path.toLowerCase().endsWith(".md") &&
          !ancestry.includes(result.path) &&
          ancestry.length < 5
        ) {
          const text = await readVaultText(host.client, result.path)
          if (!alive) return
          const body = doc.createElement("span")
          body.className = "rocky-embedded-note"
          container.append(body)
          const source = embeddedSource(withLineFeeds(text), result)
          nested = new EditorView({
            parent: body,
            state: EditorState.create({
              doc: source,
              extensions: [
                EditorState.readOnly.of(true),
                EditorState.changeFilter.of(() => false),
                EditorView.editable.of(false),
                obsidianMd(source, { parser: parseMarkdownPreview }),
                markdownPreview(host, [...ancestry, result.path], true),
              ],
            }),
          })
        } else if (result.path.toLowerCase().endsWith(".txt")) {
          const text = await readVaultText(host.client, result.path)
          if (!alive) return
          const preview = doc.createElement("span")
          preview.className = "rocky-embedded-text"
          preview.textContent =
            text.length > 400 ? `${text.slice(0, 400)}…` : text
          container.append(preview)
        }
        view.requestMeasure()
      })
      .catch(() => {
        if (alive) {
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

function embeddedSource(
  text: string,
  result: Extract<LinkResolution, { status: "resolved" }>,
) {
  if (!result.heading) return text.slice(frontmatterLength(text))
  const headings = createNoteParser()(text).filter(
    (c) => c.node.type === "heading",
  )
  const from = result.heading.offset
  const heading = headings.find((c) => c.from === from)?.node
  const next = headings.find(
    (c) =>
      c.from > from &&
      c.node.type === "heading" &&
      heading?.type === "heading" &&
      c.node.depth <= heading.depth,
  )
  return text.slice(from, next?.from)
}

/** The widget of a link or an embed; none for another node. */
function vaultWidget(
  node: Construct["node"],
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
): VaultWidget | undefined {
  // In a table the pipe before the alias is escaped.
  const wiki =
    node.type === "wikiLink" || node.type === "embed"
      ? parseWikiLink((node.value ?? "").replaceAll("\\|", "|"))
      : null
  const target =
    wiki?.rawTarget ??
    (node.type === "link"
      ? hasUrlScheme(node.url)
        ? node.url
        : markdownTarget(node.url)
      : "")
  if (!target) return undefined
  const embed = node.type === "embed"
  const size = embed
    ? (wiki?.alias?.match(/^(\d+)(?:x(\d+))?$/i) ?? null)
    : null
  const label =
    (node.type === "link" ? linkLabel(node) : size ? null : wiki?.alias) ||
    target
  return new VaultWidget({ host, ancestry, target, label, embed, size })
}

function vaultLinks(
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
): ConstructProvider {
  return {
    name: "rocky-vault-links",
    types: ["link", "wikiLink", "embed"],
    decorate({ from, to, node }, { revealed }) {
      if (revealed) return
      const widget = vaultWidget(node, host, ancestry)
      return widget && Decoration.replace({ widget }).range(from, to)
    },
  }
}

/** What a table's cell can hold: text on one line. */
const CELL_TYPES = new Set([
  "strong",
  "emphasis",
  "inlineCode",
  "inlineMath",
  "link",
  "wikiLink",
  "embed",
  "obsidianHighlight",
  "obsidianComment",
  "obsidianFootnote",
])
const parseCell: NoteParser = (text) =>
  parseMarkdownPreview(text).filter(({ type }) => CELL_TYPES.has(type))

function tables(
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
  embedded: boolean,
) {
  return markdownTables({
    renderInline(node, view) {
      if (node.type === "inlineMath")
        return new MathWidget(node.value.replaceAll("\\|", "|"), false).toDOM(
          view,
        )
      if (node.type === "image" && hasUrlScheme(node.url)) {
        const { url } = node
        const children = [{ type: "text" as const, value: node.alt || url }]
        return (
          vaultWidget({ type: "link", url, children }, host, ancestry)?.toDOM(
            view,
          ) ?? null
        )
      }
      return vaultWidget(node, host, ancestry)?.toDOM(view) ?? null
    },
    release: VaultWidget.release,
    parseRow(source) {
      const [table] = parseMath.parse(source).children
      return table?.type === "table" ? table.children[0] : undefined
    },
    cellPreview: embedded
      ? undefined
      : (text) => [
          host.cellExtensions?.() ?? [],
          obsidianMd(text, { parser: parseCell }),
          textPreview(host, ancestry, false),
        ],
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
    tables(host, ancestry, embedded),
  ]
}

function textPreview(
  host: MarkdownPreviewHost,
  ancestry: readonly string[],
  embedded: boolean,
) {
  const providers = [
    markdownBlocks,
    ...inlineProviders.filter(
      (provider) => !provider.types.includes("wikiLink"),
    ),
    vaultLinks(host, ancestry),
    maths,
  ]
  return [
    EditorView.editorAttributes.of({
      class: "markdown-rendered rocky-markdown-preview",
    }),
    EditorView.lineWrapping,
    previewFocus,
    EditorView.focusChangeEffect.of((_state, focusing) =>
      setPreviewFocus.of(focusing),
    ),
    // Selection transactions tell 0.3.0 to rebuild decorations. On focus
    // changes keep the selection and render its syntax only while editing.
    EditorState.transactionFilter.of((transaction) =>
      transaction.effects.some((effect) => effect.is(setPreviewFocus))
        ? [
            transaction,
            { selection: transaction.newSelection, sequential: true },
          ]
        : transaction,
    ),
    ...providers.map((provider) =>
      constructProviders.of({
        ...provider,
        decorate: (construct, context) =>
          provider.decorate(construct, {
            ...context,
            revealed:
              !embedded &&
              context.state.field(previewFocus) &&
              context.revealed,
          }),
      }),
    ),
  ]
}
