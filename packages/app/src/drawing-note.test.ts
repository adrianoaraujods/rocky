import type { Client } from "@rocky/client"
import { compressToBase64 } from "lz-string"
import { describe, expect, it, vi } from "vitest"

import { drawingFile, isDrawingNote } from "./drawing-note.ts"

// Drawn from where the browser puts the letters, which jsdom does not tell: the
// browser tests look at the picture.
vi.mock("./formula-picture.ts", () => ({
  formulaPicture: async (source: string, _doc: unknown, options: object) => ({
    dataURL: `data:image/svg+xml;base64,${btoa(JSON.stringify([source, options]))}`,
  }),
}))

const FORMULA = "a".repeat(40)
const IMAGE = "b".repeat(40)
const GONE = "c".repeat(40)

function note(block: string, eol = "\n") {
  return [
    "---",
    "",
    "excalidraw-plugin: parsed",
    "tags: [excalidraw]",
    "",
    "---",
    "Some text above",
    "",
    "# Excalidraw Data",
    "## Text Elements",
    "Hello ^abc",
    "",
    "## Embedded Files",
    `${FORMULA}: $$\\begin{cases}`,
    "x \\\\ y",
    "\\end{cases}$$",
    `${IMAGE}: [[pic.png|100]]`,
    "",
    `${GONE}: [[gone.png]]`,
    "",
    "%%",
    "## Drawing",
    block,
    "%%",
    "",
  ].join(eol)
}

const scene = {
  type: "excalidraw",
  elements: [FORMULA, IMAGE, GONE].map((fileId) => ({
    type: "image",
    fileId,
    width: 40,
    height: 20,
  })),
  appState: { viewBackgroundColor: "#ffffff" },
}

const client: Pick<Client, "readFile" | "resolveLink"> = {
  readFile: async () => new Uint8Array([1, 2, 3]),
  resolveLink: async (_from, target) =>
    target === "pic.png"
      ? { status: "resolved", path: "img/pic.png", heading: null }
      : { status: "missing", heading: null },
}

describe("the notes of Obsidian's Excalidraw plugin", () => {
  it("are told by their frontmatter alone", () => {
    expect(isDrawingNote(note(""))).toBe(true)
    expect(isDrawingNote(note("", "\r\n"))).toBe(true)
    expect(isDrawingNote("excalidraw-plugin: parsed\n")).toBe(false)
    expect(isDrawingNote("---\na: 1\n---\nexcalidraw-plugin: parsed\n")).toBe(
      false,
    )
  })

  it.each(["\n", "\r\n"])(
    "hold a drawing, compressed or not, with its images and formulas (%j)",
    async (eol) => {
      const packed = compressToBase64(JSON.stringify(scene)).replace(
        /(.{64})/g,
        `$1${eol}${eol}`,
      )
      for (const block of [
        ["```compressed-json", packed, "```"].join(eol),
        ["```json", JSON.stringify(scene), "```"].join(eol),
      ]) {
        const file = JSON.parse(
          await drawingFile(note(block, eol), "Notes/D.md", client, document),
        )
        expect(file).toMatchObject(scene)
        expect(Object.keys(file.files)).toEqual([IMAGE, FORMULA].toSorted())
        expect(file.files[IMAGE]).toMatchObject({
          mimeType: "image/png",
          dataURL: "data:image/png;base64,AQID",
        })
        const [head, data] = file.files[FORMULA].dataURL.split(",")
        expect(head).toBe("data:image/svg+xml;base64")
        const [source, options] = JSON.parse(atob(data))
        expect(source.split(/\r?\n/)).toEqual([
          "\\begin{cases}",
          "x \\\\ y",
          "\\end{cases}",
        ])
        expect(options.shape).toMatchObject({ width: 40, height: 20 })
      }
    },
  )

  it("may have the headings of older versions, and an image that fails", async () => {
    const old = note(["```json", JSON.stringify(scene), "```"].join("\n"))
      .replace("## Drawing", "# Drawing")
      .replace("## Embedded Files", "# Embedded files")
    const readFile = vi
      .fn<Client["readFile"]>()
      .mockRejectedValue(new Error("no"))
    const file = JSON.parse(
      await drawingFile(old, "D.md", { ...client, readFile }, document),
    )
    expect(Object.keys(file.files)).toEqual([FORMULA])
    expect(isDrawingNote(`\uFEFF${old}`)).toBe(true)
  })

  it("say so when the drawing cannot be read", async () => {
    const read = vi.fn<Client["readFile"]>()
    for (const block of [
      "",
      "```compressed-json\nnot it\n```",
      "```json\n[]\n```",
    ])
      await expect(
        drawingFile(
          note(block),
          "D.md",
          { ...client, readFile: read },
          document,
        ),
      ).rejects.toThrow("no drawing that Rocky can read")
    expect(read).not.toHaveBeenCalled()
  })
})
