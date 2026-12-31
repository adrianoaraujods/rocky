/**
 * PDFs, made as the app makes them (see `engine.test.ts`) and read back with
 * PDF.js.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs"
import { expect, it } from "vitest"

import * as wasm from "../wasm/rocky_engine.js"
import { createPdfExporter, type EngineOptions } from "./index.ts"
import { serveEngine } from "./serve.ts"

const pkg = resolve(import.meta.dirname, "..")
wasm.initSync({ module: readFileSync(join(pkg, "wasm/rocky_engine_bg.wasm")) })

const fontsIn = (dir: string) =>
  readdirSync(join(pkg, dir))
    .filter((file) => /\.(ttf|otf)$/.test(file))
    .map((file) => readFileSync(join(pkg, dir, file)))

function exporter(options?: EngineOptions) {
  return createPdfExporter(() => {
    const { port1, port2 } = new MessageChannel()
    serveEngine(port2, async () => ({
      module: wasm,
      fonts: ["fonts/text", "fonts/code", "fonts/math"].flatMap(fontsIn),
      typstFonts: async () => fontsIn("wasm/fonts"),
    }))
    return port1
  }, options)
}

async function exported(text: string, options?: EngineOptions) {
  const result = await exporter(options)({ path: "Work/Plan.typ", text })
  if (!("pdf" in result)) throw new Error(JSON.stringify(result.errors))
  const document = await getDocument({
    data: result.pdf,
    fontExtraProperties: true,
  }).promise
  const page = await document.getPage(1)
  const { items } = await page.getTextContent()
  await page.getOperatorList()
  const fonts = new Set(
    items.flatMap((item) =>
      "fontName" in item
        ? [String(page.commonObjs.get(item.fontName).name)]
        : [],
    ),
  )
  return {
    text: items.map((item) => ("str" in item ? item.str : "")).join(""),
    outline: await document.getOutline(),
    pages: document.numPages,
    size: page.view.slice(2).map(Math.round),
    fonts: [...fonts].map((name) => name.replace(/^[A-Z]{6}\+/, "")),
  }
}

it("has text to select, and the headings as its outline", async () => {
  const { text, outline } = await exported(
    "= Plan\nFirst this.\n== Later\nThen that.\n",
  )
  expect(text).toContain("First this.")
  expect(outline).toMatchObject([
    { title: "Plan", items: [{ title: "Later" }] },
  ])
})

it("is what plain Typst makes of the note: A4 pages in Typst's fonts", async () => {
  const { size, fonts } = await exported("Text, `code` and $x$.")
  expect(size).toEqual([595, 842])
  expect(fonts.toSorted()).toEqual([
    "DejaVuSansMono",
    "LibertinusSerif-Regular",
    // The weight Typst gives equations.
    "NewCMMath-Book",
  ])
})

it("has the note's own page settings", async () => {
  const { size, pages } = await exported(
    "#set page(width: 300pt, height: 200pt)\nOne\n#pagebreak()\nTwo",
  )
  expect(size).toEqual([300, 200])
  expect(pages).toBe(2)
})

it("reads the files the note needs, from its folder", async () => {
  const { text } = await exported('#import "parts.typ": it\n#it', {
    readFile: async (request) =>
      request.kind === "source" && request.path === "/Work/parts.typ"
        ? new TextEncoder().encode("#let it = [imported]")
        : null,
  })
  expect(text).toBe("imported")
})

const errorsOf = async (text: string, options?: EngineOptions) =>
  exporter(options)({ path: "Work/Plan.typ", text })

it("makes nothing of a note with errors, and tells where they are", async () => {
  expect(await errorsOf("= Plan\n\nIt is $x")).toEqual({
    errors: [{ message: "unclosed delimiter", line: 3 }],
  })
  expect(
    await errorsOf('#import "parts.typ": it\n#it()', {
      readFile: async () => new TextEncoder().encode("\n#let it() = nope"),
    }),
  ).toEqual({
    errors: [
      { message: "unknown variable: nope", file: "/Work/parts.typ", line: 2 },
    ],
  })
})
