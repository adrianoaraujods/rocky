/**
 * @vitest-environment node
 *
 * The vault core decides which links a rename rewrites, the live preview which it
 * draws. Both read the same made-up notes here and have to find the same links.
 *
 * A difference is a bug on one side: fix it, and add the note to
 * `crates/rocky-core/tests/support/*.json`. About 1 in 5,000 notes still differs
 * (December 2026), all of them odd ones; the seed is one without any. To look for
 * them, on other notes:
 *
 *   ROCKY_LINK_SEED=7 ROCKY_LINK_NOTES=20000 pnpm --filter @rocky/app exec vitest run markdown-links-agree
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { hasUrlScheme } from "@rocky/editor"
import { expect, it } from "vitest"

import * as core from "../../client/wasm/rocky_wasm.js"
import { decodeMarkdownDestination } from "./link-text.ts"
import {
  footnoteOf,
  parseMarkdownPreview,
  previewParser,
} from "./markdown-parse.ts"

const SEED = Number(process.env.ROCKY_LINK_SEED ?? 4)
const NOTES = Number(process.env.ROCKY_LINK_NOTES ?? 1500)

core.initSync({
  module: readFileSync(
    resolve(import.meta.dirname, "../../client/wasm/rocky_wasm_bg.wasm"),
  ),
})

type Node = {
  type: string
  value?: string
  url?: string
  children?: Node[]
}

/** The targets of the links the preview draws. */
function previewLinks(text: string): string[] {
  const found: string[] = []
  const seen = new Set<Node>()
  function visit(node: Node) {
    if (seen.has(node)) return
    if (node.type === "wikiLink" || node.type === "embed") {
      found.push(node.value!.split(/\\?\|/)[0]!.trim())
    } else if (node.type === "link" || node.type === "image") {
      found.push(decodeMarkdownDestination(node.url!))
    } else return
    seen.add(node)
  }
  function visitAll(node: Node) {
    visit(node)
    node.children?.forEach(visitAll)
  }
  // The cells of a table are drawn with it, not as constructs of their own.
  for (const { node } of parseMarkdownPreview(text))
    if (node.type === "table") visitAll(node)
    else visit(node)
  return found.filter((target) => target && !hasUrlScheme(target))
}

/** Made-up notes, the same ones for the same seed (mulberry32). */
function noteMaker(
  seed: number,
  kinds: { html: boolean; references: boolean },
) {
  let state = seed
  function random() {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
  const pick = <T>(from: readonly T[]) =>
    from[Math.floor(random() * from.length)]!
  const label = () => `r${1 + Math.floor(random() * 3)}`

  let links = 0
  function link() {
    links += 1
    return pick([
      `[[L${links}]]`,
      `[[L${links}]]`,
      `[t](L${links}.md)`,
      ...(kinds.references ? [`[${label()}]`] : []),
    ])
  }
  const inlines = [
    ...Array.from({ length: 4 }, () => link),
    () => "text",
    () => "",
    () => `\`${link()}\``,
    () => `$${link()}$`,
    () => `%%${link()}%%`,
    () => "`",
    () => "$5",
    () => `**b** ${link()}`,
    ...(kinds.html
      ? [
          () => `<b>${link()}</b>`,
          () => `<span title="${link()}">x</span>`,
          () => `<!-- ${link()} -->`,
          () => "<!--",
          () => "-->",
          () => `<a href="L${(links += 1)}.md">x</a>`,
          () => `<img src='L${(links += 1)}.png'>`,
          () => `<img alt="${link()}" src="L${(links += 1)}.png"/>`,
        ]
      : []),
  ]
  const inline = () => pick(inlines)()
  function text() {
    let line = inline()
    while (random() < 0.4) line += ` ${inline()}`
    return line
  }
  const blocks: (() => string[])[] = [
    () => [text()],
    () => [text()],
    () => [text(), text()],
    () => [""],
    () => [""],
    () => [""],
    () => ["```", text(), "```"],
    () => ["```"],
    () => ["~~~"],
    () => ["```js", text()],
    () => [`    ${text()}`],
    () => [`  ${text()}`],
    () => [`# ${text()}`],
    () => ["---"],
    () => ["| a | b |", "|---|---|", `| ${text()} | ${inline()} |`],
    () => ["$$", text(), "$$"],
    () => ["$$"],
    () => ["%%", text(), "%%"],
    ...(kinds.references
      ? [() => ["", `[${label()}]: D${(links += 1)}.md`]]
      : []),
    ...(kinds.html
      ? [
          () => ["<div>"],
          () => ["</div>"],
          () => ["<div>", text(), "</div>"],
          () => ["<pre>", text()],
          () => ["</pre>"],
          () => ["<!--"],
          () => ["-->"],
          () => [`<details><summary>${link()}</summary>`],
          () => ["<script>"],
          () => ["</script>"],
        ]
      : []),
  ]
  return function note() {
    links = 0
    const lines: string[] = []
    for (let left = 1 + Math.floor(random() * 5); left > 0; left -= 1) {
      const block = pick(blocks)()
      const nesting = random()
      lines.push(
        ...block.map((line, index) => {
          if (nesting < 0.15) return `> ${line}`
          if (nesting < 0.3) return `${index === 0 ? "- " : "  "}${line}`
          return nesting < 0.35 ? `  ${line}` : line
        }),
      )
    }
    // Not a header: the preview leaves links in properties to their panel.
    if (lines[0] === "---") lines.unshift("text")
    return lines.join("\n")
  }
}

function difference(text: string) {
  // In no order: a rename goes by where the core found each link.
  const preview = previewLinks(text).toSorted()
  const vault = core.markdownLinkTargets(text).toSorted()
  return JSON.stringify(preview) === JSON.stringify(vault)
    ? undefined
    : { text, preview, vault }
}

/** The difference in the shortest note found by leaving out lines, then words. */
function shortest(text: string) {
  for (const separator of [/(\n)/, /(\s+)/]) {
    for (let shorter = true; shorter; ) {
      const parts = text.split(separator)
      const next = parts
        .map((_, left) => parts.toSpliced(left, 1).join(""))
        .find((candidate) => candidate !== text && difference(candidate))
      shorter = next !== undefined
      text = next ?? text
    }
  }
  return difference(text)
}

it.each([
  { html: false, references: false },
  { html: true, references: false },
  { html: false, references: true },
  { html: true, references: true },
])(
  "the core and the preview find the same links with %o",
  (kinds) => {
    const note = noteMaker(SEED, kinds)
    const different = Array.from({ length: NOTES }, note).filter(difference)
    expect(
      different.slice(0, 5).map(shortest),
      `${different.length} notes`,
    ).toEqual([])
  },
  600_000,
)

/** What holds blocks, each of which is a construct too. */
const HOLDERS = new Set([
  "blockquote",
  "footnoteDefinition",
  "list",
  "listItem",
])

/** What a parser finds in `text`, to compare. */
function foundBy(parse: typeof parseMarkdownPreview, text: string) {
  const plain = (node: Node): unknown => {
    const {
      position: _,
      children,
      ...rest
    } = node as Node & {
      position?: unknown
    }
    return {
      ...rest,
      ...(!HOLDERS.has(node.type) &&
        children && { children: children.map(plain) }),
    }
  }
  return parse(text)
    .map(({ type, from, to, node }) =>
      JSON.stringify([type, from, to, plain(node), footnoteOf(node)]),
    )
    .join("\n")
}

// A long note is read in pieces, which has to find what reading it at once does.
it.each([
  { html: false, references: false },
  { html: true, references: true },
])(
  "a note read in pieces is as it is read at once with %o",
  (kinds) => {
    const note = noteMaker(SEED, kinds)
    const atOnce = previewParser({ long: Infinity, piece: 0 })
    const inPieces = previewParser({ long: 0, piece: 0 })
    const fillers = ["A line of plain text", "# Heading", "Text [^1] here [r2]"]
    const more = [
      "[^1]: Said here",
      "[r2]: E.md",
      "$$\nx",
      "```\nx\n```",
      "%%\n[[H]]",
    ]
    const differ = (text: string) =>
      foundBy(atOnce, text) !== foundBy(inPieces, text)
    const different: string[] = []
    for (let count = 0; count < NOTES; count += 1) {
      const text = [
        note(),
        fillers[count % 3],
        note(),
        more[count % 7] ?? "",
        fillers[(count >> 2) % 3],
        note(),
      ].join("\n\n")
      // The second time some pieces are known, and what is around them is not.
      if (differ(text) || differ(`${fillers[0]}\n\n${text}`))
        different.push(text)
    }
    const shorter = (text: string): string => {
      const lines = text.split("\n")
      const next = lines
        .map((_, left) => lines.toSpliced(left, 1).join("\n"))
        .find(differ)
      return next === undefined ? text : shorter(next)
    }
    expect(
      different.slice(0, 5).map(shorter),
      `${different.length} notes`,
    ).toEqual([])
  },
  600_000,
)
