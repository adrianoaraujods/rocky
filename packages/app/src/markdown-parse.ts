import {
  blockIdParser,
  type Construct,
  frontmatterLength,
  type NoteParser,
} from "codemirror-obsidian-md/editor"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import { remarkObsidianMd } from "remark-obsidian-md/syntax"
import remarkParse from "remark-parse"
import { unified } from "unified"

import { displayMaths, readingMathsOf } from "./markdown-maths.ts"

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(displayMaths)
  .use(remarkObsidianMd)
  .freeze()

function parse(text: string) {
  readingMathsOf(text)
  return processor.parse(text)
}

type Table = Extract<Construct["node"], { type: "table" }>
type TableRow = Table["children"][number]

/** Parses one table's source, for a cell edited since the note's last parse. */
export function parseTableRow(source: string): TableRow | undefined {
  const [table] = parse(source).children
  return table?.type === "table" ? table.children[0] : undefined
}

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

/** The links that name a definition, as links to what it says. */
function resolveReferences(constructs: Construct[]): Construct[] {
  const definitions = new Map<string, string>()
  for (const { node } of constructs) {
    // The first of the note wins.
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url)
  }
  if (definitions.size === 0) return constructs
  return constructs.map((construct) => {
    const { node } = construct
    if (node.type === "table") resolveCellLinks(node, definitions)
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

/**
 * A `%%…%%` that starts a line can span blocks, which the parse leaves as they
 * are: it becomes one comment, without the constructs inside it.
 */
function withBlockComments(text: string, constructs: Construct[]): Construct[] {
  const comments: Construct[] = []
  let end = 0
  for (const { type, from } of constructs) {
    if (type !== "paragraph" || from < end || !text.startsWith("%%", from))
      continue
    if (from > 0 && text[from - 1] !== "\n") continue
    const close = text.indexOf("%%", from + 2)
    end = close < 0 ? text.length : close + 2
    comments.push({
      type: "obsidianComment",
      from,
      to: end,
      node: { type: "text", value: text.slice(from, end) },
    })
  }
  if (comments.length === 0) return constructs
  return [
    ...constructs.filter(
      ({ from }) => !comments.some((c) => from >= c.from && from < c.to),
    ),
    ...comments,
  ]
}

/**
 * Every construct of a note, in the order they start. `codemirror-obsidian-md`
 * 0.3.0 has the same pipeline, but drops tables, code, maths and footnotes.
 */
function parseConstructs(text: string): Construct[] {
  // Frontmatter would read as a rule and a heading.
  const offset = frontmatterLength(text)
  const constructs: Construct[] = []
  const walk = (node: Construct["node"]) => {
    const from = node.position?.start.offset
    const to = node.position?.end.offset
    if (from !== undefined && to !== undefined)
      constructs.push({
        type: node.type,
        from: from + offset,
        to: to + offset,
        node,
      })
    // A table draws its own cells.
    if (node.type === "table" || !("children" in node)) return
    for (const child of node.children ?? []) walk(child)
  }
  try {
    for (const node of parse(text.slice(offset)).children) walk(node)
  } catch {
    return []
  }
  return resolveReferences(withBlockComments(text, constructs))
}

export const parseMarkdownPreview: NoteParser = blockIdParser(parseConstructs)
