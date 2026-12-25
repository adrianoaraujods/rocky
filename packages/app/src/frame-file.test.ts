import { ClientError, type Property } from "@rocky/client"
import { describe, expect, it } from "vitest"

import { frameFile } from "./frame-file.ts"

const bytes = (text: string) => new TextEncoder().encode(text)

/** A page with `Plan.board` open, over a file in memory. */
async function openPage() {
  const vault = { text: "one", answers: true }
  const client = {
    readFile: async () => bytes(vault.text),
    readPluginFile: async () => null,
    async writeFile(_path: string, text: string) {
      vault.text = text
      if (!vault.answers) throw new ClientError("Unreachable", "no answer")
    },
    writeFileBytes: async () => {},
  }
  const file = frameFile("Plan.board")
  const page = file.forPage({ count: 0, path: "Plan.board" }, client)
  await page.readFile("Plan.board")
  return { vault, client, file, page }
}

it("does not take its own save that got no answer for a change", async () => {
  const { vault, client, file, page } = await openPage()
  vault.answers = false
  await expect(page.writeFile("Plan.board", "two")).rejects.toThrow("no answer")
  vault.answers = true

  expect(await file.changedOutside(client)).toBeUndefined()
  await page.writeFile("Plan.board", "three")
  expect(vault.text).toBe("three")
})

it("opens anew when another changed the file after such a save", async () => {
  const { vault, client, file, page } = await openPage()
  vault.answers = false
  await expect(page.writeFile("Plan.board", "two")).rejects.toThrow("no answer")
  vault.text = "theirs"
  expect(await file.changedOutside(client)).toBeTruthy()
})

const DRAWN = `{"type":"excalidraw","elements":[]}`
const titled = (title: string, elements = "[]") =>
  `{"properties":{"title":"${title}"},"type":"excalidraw","elements":${elements}}`
const property = (value: string) => [{ key: "title", value }]

async function openDrawing(text: string) {
  const vault = { text }
  const client = {
    readFile: async () => bytes(vault.text),
    readPluginFile: async () => null,
    async writeFile(_path: string, written: string) {
      vault.text = written
    },
    writeFileBytes: async () => {},
    async readProperties(read: string) {
      const { properties = {} } = JSON.parse(read)
      return {
        properties: Object.entries(properties).map(([key, value]) => ({
          key,
          value: value as string,
        })),
        title: null,
        header: null,
        error: null,
      }
    },
    async writeProperties(read: string, properties: Property[]) {
      return JSON.stringify({
        ...JSON.parse(read),
        properties: Object.fromEntries(
          properties.map(({ key, value }) => [key, value]),
        ),
      })
    },
  }
  const file = frameFile("Plan.excalidraw", true)
  const page = file.forPage({ count: 0, path: "Plan.excalidraw" }, client)
  await page.readFile("Plan.excalidraw")
  return { vault, client, file, page }
}

describe("a drawing's properties", () => {
  it("are edited while the page draws, and neither edit is lost", async () => {
    const { vault, client, file, page } = await openDrawing(DRAWN)
    await Promise.all([
      file.changeProperties(client, [], property("Plan")),
      page.writeFile("Plan.excalidraw", DRAWN.replace("[]", "[1]")),
      file.changeProperties(client, property("Plan"), property("Plans")),
      page.writeFile("Plan.excalidraw", DRAWN.replace("[]", "[1,2]")),
    ])
    expect(JSON.parse(vault.text)).toEqual(JSON.parse(titled("Plans", "[1,2]")))
    // The page need not read its file again.
    expect(await file.changedOutside(client)).toBeUndefined()
  })

  it("changed by another program leave the page open", async () => {
    const { vault, client, file, page } = await openDrawing(DRAWN)
    vault.text = titled("Theirs")
    expect(await file.changedOutside(client)).toBeUndefined()
    await page.writeFile("Plan.excalidraw", DRAWN.replace("[]", "[1]"))
    expect(vault.text).toBe(
      `{"properties": {"title":"Theirs"},"type":"excalidraw","elements":[1]}`,
    )
  })

  it("take an edit made from what the file no longer has", async () => {
    const { vault, client, file } = await openDrawing(titled("Plan"))
    vault.text = `{"properties":{"title":"Plan","tags":"new"},"type":"excalidraw","elements":[]}`
    await file.changeProperties(client, property("Plan"), property("Plans"))
    expect(JSON.parse(vault.text).properties).toEqual({
      title: "Plans",
      tags: "new",
    })
  })
})

it("does not let a drawing's page save over one that changed", async () => {
  const vault = { text: `{"type":"excalidraw","elements":[]}` }
  const client = {
    readFile: async () => bytes(vault.text),
    readPluginFile: async () => null,
    async writeFile(_path: string, text: string) {
      vault.text = text
    },
    writeFileBytes: async () => {},
  }
  const file = frameFile("Plan.excalidraw", true)
  const page = file.forPage({ count: 0, path: "Plan.excalidraw" }, client)
  await page.readFile("Plan.excalidraw")
  for (const theirs of ["{broken", `{"type":"excalidraw","elements":[1]}`]) {
    vault.text = theirs
    await expect(
      page.writeFile("Plan.excalidraw", `{"type":"excalidraw","elements":[2]}`),
    ).rejects.toThrow("changed outside")
    expect(vault.text).toBe(theirs)
  }
})
