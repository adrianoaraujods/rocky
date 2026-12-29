import type { Construct } from "codemirror-obsidian-md/editor"

import { expect, it } from "vitest"

import { previewParser } from "./markdown-parse.ts"
import { nextNote, readInPieces } from "./markdown-pieces.ts"

const section = (at: number) =>
  `## Version ${at}\n\n- a change with [text](https://example.com/${at})\n\nMore of it.\n\n`
const note = (sections: number) =>
  Array.from({ length: sections }, (_, at) => section(at)).join("")

/** How much of `text` is read for it. */
function readFor(text: string) {
  let length = 0
  nextNote()
  readInPieces(text, 1000, (piece) => {
    length += piece.length
    const node: Construct["node"] = { type: "paragraph", children: [] }
    return {
      constructs: [{ type: "paragraph", from: 0, to: piece.length, node }],
      last: undefined,
    }
  })
  return length
}

it("reads only the part of a long note that was edited again", () => {
  const text = note(500)
  expect(readFor(text)).toBe(text.length)
  const middle = text.indexOf("a change", text.length / 2)
  const edited = `${text.slice(0, middle)}typed ${text.slice(middle)}`
  expect(readFor(edited)).toBeLessThan(3000)
  expect(readFor(edited)).toBe(0)
})

it("does not read a note over and over when something in it is left open", () => {
  let length = 0
  const text = `\`\`\`\n${note(500)}`
  const parse = previewParser({ long: 0, piece: 1000 })
  const constructs = parse(text)
  expect(constructs).toHaveLength(1)
  nextNote()
  readInPieces(text, 1000, (piece) => {
    length += piece.length
    const node = {
      type: "code" as const,
      value: "",
      position: {
        start: { line: 1, column: 1, offset: 0 },
        end: { line: 1, column: 1, offset: piece.length },
      },
    }
    return { constructs: [], last: node }
  })
  expect(length).toBeLessThan(text.length * 3)
})

it("finds a link whose definition is far from it", () => {
  const text = `[Text][name] and [^1].\n\n${note(200)}[Name]: Ideas.md\n[^1]: Said here.\n`
  const constructs = previewParser({ long: 0, piece: 1000 })(text)
  expect(
    constructs.find(({ type, from }) => type === "link" && from === 0)?.node,
  ).toMatchObject({ url: "Ideas.md" })
  expect(constructs.some(({ type }) => type === "footnoteReference")).toBe(true)
})

it.each([
  [
    "an escaped bracket in its name",
    `[a\\[b]\n\n${note(200)}[a\\[b]: Ideas.md\n`,
  ],
  [
    "a fence inside code",
    `\`\`\`\n    \`\`\`\n\n${note(200)}\n\`\`\`\n\n# After\n`,
  ],
  ["code in a list", `- a\n\n  \`\`\`\n  b\n  \`\`\`\n\n${note(200)}`],
])("reads a note with %s as it is read at once", (_, text) => {
  const shown = (parse: ReturnType<typeof previewParser>) =>
    parse(text).map(({ type, from, to }) => ({ type, from, to }))
  expect(shown(previewParser({ long: 0, piece: 100 }))).toEqual(
    shown(previewParser({ long: Infinity, piece: 0 })),
  )
})
