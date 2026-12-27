import type { Client, MarkdownLinks } from "@rocky/client"
import { describe, expect, it } from "vitest"

import { decodeMarkdownDestination } from "./link-text.ts"
import { parseMarkdownPreview } from "./markdown-parse.ts"
import { sheetEmbeds } from "./sheet-embeds.ts"

type Style = "shortest" | "vault-root" | "relative"

/** Names files as the vault core does, for one that has its name alone. */
function embeds(style: Style, syntax?: MarkdownLinks) {
  const client: Pick<Client, "linkTarget"> = {
    linkTarget: async (from, path) => {
      const name = path.slice(path.lastIndexOf("/") + 1)
      if (style === "vault-root") return `/${path}`
      if (style === "shortest") return name
      if (from !== path) throw new Error("not the file's own folder")
      return `./${name}`
    },
  }
  const { textFor, pasted } = sheetEmbeds()
  return {
    textFor: (path: string, place: string) =>
      textFor({ client, syntax, path, place }),
    pasted,
  }
}

/** What the only embed of a note leads to. */
function leadsTo(text: string): string | undefined {
  const [found, ...others] = parseMarkdownPreview(`${text}\n`).filter(
    ({ type }) => type !== "paragraph",
  )
  expect(others).toEqual([])
  expect(found && text.slice(found.from, found.to)).toBe(text)
  const node = found?.node as { type: string; url?: string; value?: string }
  return node.type === "embed"
    ? node.value
    : decodeMarkdownDestination(node.url ?? "")
}

describe("the text that embeds cells of a spreadsheet", () => {
  it("names the file as the vault's setting says", async () => {
    const path = "Work/Costs.xlsx"
    const place = "Budget!A1:C3"
    expect(await embeds("shortest").textFor(path, place)).toBe(
      "![[Costs.xlsx#Budget!A1:C3]]",
    )
    expect(await embeds("vault-root").textFor(path, place)).toBe(
      "![[/Work/Costs.xlsx#Budget!A1:C3]]",
    )
    expect(await embeds("shortest", "markdown").textFor(path, "B2")).toBe(
      "![](Costs.xlsx#B2)",
    )
  })

  it("is relative to the note it is pasted in, when the setting says so", async () => {
    const relative = embeds("relative")
    const text = await relative.textFor("Work/Costs.xlsx", "Budget!A1")
    // It leads there from any folder, wherever else it is pasted.
    expect(text).toBe("![[/Work/Costs.xlsx#Budget!A1]]")
    // The menu opened again, and nothing copied.
    await relative.textFor("Work/Costs.xlsx", "Budget!C3")
    expect(relative.pasted(text, "Work/Uses.md")).toBe(
      "![[./Costs.xlsx#Budget!A1]]",
    )
    expect(relative.pasted(text, "Notes/2026/Uses.md")).toBe(
      "![[../../Work/Costs.xlsx#Budget!A1]]",
    )
    expect(relative.pasted("other text", "Work/Uses.md")).toBe("other text")
    const shortest = embeds("shortest")
    const short = await shortest.textFor("Work/Costs.xlsx", "Budget!A1")
    expect(shortest.pasted(short, "Notes/Uses.md")).toBe(short)
  })

  it("leads to the sheet whatever its name has", async () => {
    for (const name of [
      "My sheet''s",
      "A|B",
      "100%%",
      "50%20",
      "#1!",
      "R&D (new) <x>",
      "`a` $b$ ==c== **d** __e__",
    ])
      for (const syntax of ["wikilink", "markdown"] as const) {
        const place = `'${name}'!A1:C3`
        const text = await embeds("shortest", syntax).textFor("C.xlsx", place)
        expect(leadsTo(text)).toBe(`C.xlsx#${place}`)
      }
    expect(await embeds("shortest").textFor("C.xlsx", "'A|B'!A1")).toBe(
      "![](C.xlsx#'A%7CB'!A1)",
    )
  })

  it("is not made for a file that no link can name", async () => {
    await expect(
      embeds("vault-root").textFor("Year #1/Costs.xlsx", "A1"),
    ).rejects.toThrow("# in its name")
  })
})
