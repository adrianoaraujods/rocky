import type { Client, Property } from "@rocky/client"
import { compressToBase64 } from "lz-string"
import { describe, expect, it, vi } from "vitest"

import { convertedDrawing } from "./drawing-conversion.ts"

vi.mock("./formula-picture.ts", () => ({
  formulaPicture: async (source: string) => ({
    dataURL: `data:image/svg+xml;base64,${btoa(source)}`,
  }),
}))

const FORMULA = "a".repeat(40)
const IMAGE = "b".repeat(40)
const WEB = "c".repeat(40)

type Parts = {
  frontmatter?: string[]
  back?: string
  texts?: string
  links?: string
  files?: string
  elements?: object[]
  after?: string
  packed?: boolean
}

function note({
  frontmatter = [],
  back = "",
  texts = "",
  links = "",
  files = "",
  elements = [],
  after = "",
  packed = true,
}: Parts = {}) {
  const json = JSON.stringify({ type: "excalidraw", version: 2, elements })
  const block = packed
    ? ["```compressed-json", compressToBase64(json), "```"]
    : ["```json", json, "```"]
  return [
    "---",
    "excalidraw-plugin: parsed",
    ...frontmatter,
    "---",
    "==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== You can decompress Drawing data with the command palette.",
    "",
    back,
    "",
    "# Excalidraw Data",
    "",
    "## Text Elements",
    texts,
    "## Element Links",
    links,
    "## Embedded Files",
    files,
    "%%",
    "## Drawing",
    ...block,
    "%%",
    after,
  ].join("\n")
}

const image = (fileId: string, more: object = {}) => ({
  id: `el-${fileId.slice(0, 5)}`,
  type: "image",
  fileId,
  x: 5,
  y: 6,
  width: 40,
  height: 20,
  angle: 0.5,
  link: null,
  ...more,
})

/** A client whose properties are those `properties` says any text has. */
function client(properties: Property[] = [], more: Partial<Client> = {}) {
  const paths: Record<string, string> = {
    "pic.png": "img/pic.png",
    "a#b.png": "a#b.png",
    "Plan.pdf": "Plan.pdf",
  }
  return {
    readFile: async () => new Uint8Array([1, 2, 3]),
    resolveLink: async (_from: string, target: string) =>
      paths[target]
        ? { status: "resolved", path: paths[target], heading: null }
        : { status: "missing", heading: null },
    readProperties: async () => ({
      properties,
      title: null,
      header: null,
      error: null,
    }),
    // The core's own is tested there: here it only shows what it was given.
    writeProperties: async (text: string, given: Property[], type?: string) =>
      JSON.stringify({ ...JSON.parse(text), given, documentType: type }),
    ...more,
  } as unknown as Client
}

async function convert(text: string, from = client()) {
  const made = await convertedDrawing(text, "Notes/D.md", from, document)
  return { ...made, scene: JSON.parse(made.drawing) }
}

describe("an Obsidian drawing converted to an .excalidraw file", () => {
  it("has formulas that can be edited and pictures connected to their files", async () => {
    const elements = [
      image(FORMULA, { link: "[[Sums]]", customData: { other: 1 } }),
      image(IMAGE, { crop: { x: 1 } }),
      { id: "gone", type: "rectangle", isDeleted: true },
    ]
    const files = `${FORMULA}: $$x^2$$\n${IMAGE}: [[pic.png|100]]\n`
    for (const packed of [true, false]) {
      const { scene, pictures, text, copies } = await convert(
        note({ elements, files, packed }),
      )
      expect(scene.elements).toEqual([
        {
          ...elements[0],
          customData: {
            other: 1,
            rocky: { formula: { language: "latex", source: "x^2" } },
          },
        },
        { ...elements[1], customData: { rocky: { file: "/img/pic.png" } } },
      ])
      expect(Object.keys(scene.files)).toEqual([FORMULA, IMAGE])
      expect(scene.files[IMAGE].dataURL).toBe("data:image/png;base64,AQID")
      expect({ pictures, text, copies }).toEqual({
        pictures: [],
        text: "",
        copies: [],
      })
    }
  })

  it("is the same text each time, so that a stopped conversion goes on", async () => {
    const text = note({
      elements: [image(IMAGE), image(FORMULA)],
      files: `${FORMULA}: $$x$$\n${IMAGE}: [[pic.png]]`,
    })
    const [one, other] = [await convert(text), await convert(text)]
    expect(one.drawing).toBe(other.drawing)
  })

  it("has the note's properties, but for the plugin's own", async () => {
    const kept = [
      { key: "tags", value: ["excalidraw", "trip"] },
      { key: "budget", value: 40 },
    ]
    const given = [
      { key: "excalidraw-plugin", value: "parsed" },
      ...kept,
      { key: "excalidraw-open-md", value: true },
    ]
    const { scene } = await convert(note(), client(given))
    expect(scene).toMatchObject({ given: kept, documentType: "drawing" })
  })

  it("is refused when the properties cannot be read", async () => {
    const broken = client([], {
      readProperties: async () => ({
        properties: [],
        title: null,
        header: null,
        error: { message: "bad indent", from: 0, to: 1 },
      }),
    })
    await expect(convert(note(), broken)).rejects.toThrow("bad indent")
  })

  it("has the links of the note's text, which are newer than the drawing's", async () => {
    const elements = [
      { id: "box00001", type: "rectangle", link: "[[Old name]]" },
      {
        id: "text0001",
        type: "text",
        text: "See Rome",
        rawText: "See [[Old|Rome]]",
        link: "[[Old]]",
      },
      { id: "text0002", type: "text", text: "the plan", link: null },
      { id: "box00002", type: "ellipse", link: "[the plan](../My%20plan.md)" },
      { id: "box00003", type: "ellipse", link: "https://example.org/a" },
      { id: "box00004", type: "ellipse", link: "[plan](<../My plan.md>)" },
    ]
    const { scene, text } = await convert(
      note({
        elements,
        texts:
          "See [[Trips/Rome|Rome]] ^text0001\n\n[the plan](Plan.md) ^text0002\n",
        links: "box00001: [[New name]]\n",
      }),
    )
    expect(scene.elements.map(({ link }: { link: string }) => link)).toEqual([
      "[[New name]]",
      "[[Trips/Rome|Rome]]",
      "Plan.md",
      "../My%20plan.md",
      "https://example.org/a",
      "../My%20plan.md",
    ])
    // The words shown are not those of a drawing that says them otherwise.
    expect(text).toBe("[the plan](Plan.md)")
  })

  it("tells of the text that is no part of the drawing", async () => {
    const { text } = await convert(
      note({
        frontmatter: ["# a comment", "colour: red # why"],
        back: "Written on the back.\n\n## Text Elements\nOnly a heading",
        texts:
          "Shown words ^text0001\n\nChanged words ^text0002\n\nOrphan ^text0009\n",
        links: "box00009: [[Nowhere]]\n",
        files: `${IMAGE}: [[pic.png]]\n\nBetween the lines`,
        elements: [
          { id: "text0001", type: "text", text: "Shown\nwords" },
          { id: "text0002", type: "text", text: "Other words" },
          image(IMAGE),
        ],
        after: "At the end",
      }),
    )
    expect(text.split("\n").filter(Boolean)).toEqual([
      "# a comment",
      "colour: red # why",
      "Written on the back.",
      "## Text Elements",
      "Only a heading",
      "Changed words",
      "Orphan",
      "box00009: [[Nowhere]]",
      "Between the lines",
      "At the end",
    ])
  })

  it("is not misled by the user's own headings", async () => {
    const { scene, text } = await convert(
      note({
        back: "## Drawing\nmy words",
        files: `${IMAGE}: [[pic.png]]\n## Shopping\nBuy paint`,
        links: "el-bbbbb: [[Harbour]]",
        elements: [image(IMAGE)],
      }).replace("```compressed-json", "Above the code\n```compressed-json"),
    )
    expect(scene.elements[0]).toMatchObject({
      link: "[[Harbour]]",
      customData: { rocky: { file: "/img/pic.png" } },
    })
    expect(text.split("\n").filter(Boolean)).toEqual([
      "## Drawing",
      "my words",
      "Above the code",
      "## Shopping",
      "Buy paint",
    ])
  })

  it.each([
    ["[Plan (v2)](Plan%20(v2).md)", "Plan%20(v2).md"],
    [
      "[Rome](https://example.org/Rome_(city))",
      "https://example.org/Rome_(city)",
    ],
    ['[Rome](Rome.md "The city")', "Rome.md"],
  ])("has the whole path of %s", async (link, path) => {
    const elements = [{ id: "box00001", type: "rectangle", link }]
    const { scene } = await convert(note({ elements }))
    expect(scene.elements[0].link).toBe(path)
  })

  it("tells of a second link in a text, as an element has one", async () => {
    const raw = "[[A|one]] and [[B|two]]"
    const { scene, text } = await convert(
      note({
        texts: `${raw} ^text0001\n`,
        elements: [
          { id: "text0001", type: "text", text: "one and two", rawText: raw },
        ],
      }),
    )
    expect(scene.elements[0].link).toBe("[[A|one]]")
    expect(text).toBe("[[B|two]]")
  })

  it("tells of images it cannot have, which keep what they were as a link", async () => {
    const PDF = "d".repeat(40)
    const HASH = "e".repeat(40)
    const { scene, pictures, copies } = await convert(
      note({
        elements: [image(WEB), image(PDF, { link: "[[Mine]]" }), image(HASH)],
        files: `${WEB}: https://example.org/a.png\n${PDF}: [[Plan.pdf#page=2]]\n${HASH}: [[a#b.png]]`,
      }),
      client([], {
        resolveLink: async (_from, target) =>
          target === "a"
            ? { status: "resolved", path: "a#b.png", heading: null }
            : { status: "resolved", path: target, heading: null },
      }),
    )
    expect(pictures).toEqual([
      "https://example.org/a.png",
      "[[Plan.pdf#page=2]]",
    ])
    expect(scene.elements[0].link).toBe("https://example.org/a.png")
    expect(scene.elements[1].link).toBe("[[Mine]]")
    // A link cannot have the path of this one.
    expect(copies).toEqual(["a#b.png"])
    expect(scene.elements[2].customData).toBeUndefined()
    expect(scene.files[HASH]).toBeDefined()
  })

  it("is refused when an image fails to be read or is too large", async () => {
    const text = note({
      elements: [image(IMAGE)],
      files: `${IMAGE}: [[pic.png]]`,
    })
    const failing = client([], {
      readFile: async () => {
        throw new Error("no permission")
      },
    })
    await expect(convert(text, failing)).rejects.toThrow("no permission")
    const large = client([], {
      readFile: async () => new Uint8Array(20 * 1024 * 1024 + 1),
    })
    await expect(convert(text, large)).rejects.toThrow("pic.png")
  })

  it("is refused when the drawing cannot be read", async () => {
    await expect(
      convert("---\nexcalidraw-plugin: parsed\n---\nNothing"),
    ).rejects.toThrow("no drawing that Rocky can read")
  })
})
