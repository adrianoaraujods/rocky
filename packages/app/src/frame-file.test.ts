import { ClientError, FileChangedError, type Property } from "@rocky/client"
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
    async writeFileBytes(_path: string, written: Uint8Array) {
      vault.text = new TextDecoder().decode(written)
    },
  }
  const conflicts: boolean[] = []
  const file = frameFile("Plan.board", false, (one) => conflicts.push(one))
  const page = file.forPage({ count: 0, path: "Plan.board" }, client)
  await page.readFile("Plan.board")
  return { vault, client, file, page, conflicts }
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

it("takes a change that comes as it saves for one made before", async () => {
  const { vault, client, file, conflicts } = await openPage()
  // The file changes once it was looked at.
  const write = client.writeFile
  client.writeFile = async (path: string, text: string, base?: string) => {
    if (base !== vault.text) throw new FileChangedError(vault.text)
    await write(path, text)
  }
  const { readFile } = client
  client.readFile = async () => {
    const read = await readFile()
    vault.text = "theirs"
    client.readFile = readFile
    return read
  }
  const again = file.forPage({ count: 0, path: "Plan.board" }, client)
  await expect(again.writeFile("Plan.board", "two")).rejects.toThrow(
    "changed outside",
  )
  expect(vault.text).toBe("theirs")
  expect(conflicts.at(-1)).toBe(true)
})

it("opens anew when another changed the file after such a save", async () => {
  const { vault, client, file, page } = await openPage()
  vault.answers = false
  await expect(page.writeFile("Plan.board", "two")).rejects.toThrow("no answer")
  vault.text = "theirs"
  expect(await file.changedOutside(client)).toBeTruthy()
})

it("does not save over bytes that another window saves at the same moment", async () => {
  const { vault, client, file, conflicts } = await openPage()
  let theirs: string | undefined = "theirs"
  const shell = {
    ...client,
    async writeFileBytes(_path: string, next: Uint8Array, base?: Uint8Array) {
      // It lands between the page's read of the file and its save.
      vault.text = theirs ?? vault.text
      theirs = undefined
      if (new TextDecoder().decode(base) !== vault.text)
        throw new ClientError("Changed", "changed")
      vault.text = new TextDecoder().decode(next)
    },
  }
  const page = file.forPage({ count: 0, path: "Plan.board" }, shell)
  await page.readFile("Plan.board")
  await expect(
    page.writeFileBytes("Plan.board", bytes("mine")),
  ).rejects.toThrow("changed outside")
  expect(vault.text).toBe("theirs")
  expect(conflicts.at(-1)).toBe(true)

  await file.saveOver(shell)
  await page.writeFileBytes("Plan.board", bytes("mine"))
  expect(vault.text).toBe("mine")
})

it("does not let a page save over a file that changed, as text or as bytes", async () => {
  const { vault, page, conflicts } = await openPage()
  await page.writeFile("Plan.board", "two")
  vault.text = "theirs"
  await expect(page.writeFile("Plan.board", "three")).rejects.toThrow(
    "changed outside",
  )
  await expect(
    page.writeFileBytes("Plan.board", bytes("three")),
  ).rejects.toThrow("changed outside")
  expect(vault.text).toBe("theirs")
  expect(conflicts.at(-1)).toBe(true)
})

it("saves over such a file once the user says so, but not over a newer one", async () => {
  const { vault, client, file, page, conflicts } = await openPage()
  vault.text = "theirs"
  await expect(page.writeFile("Plan.board", "two")).rejects.toThrow(
    "changed outside",
  )
  await file.saveOver(client)
  vault.text = "newer"
  await expect(page.writeFile("Plan.board", "two")).rejects.toThrow(
    "changed outside",
  )
  await file.saveOver(client)
  await page.writeFile("Plan.board", "two")
  expect(vault.text).toBe("two")
  expect(conflicts.at(-1)).toBe(false)
})

it("keeps the page of a file that changed while it holds edits", async () => {
  const { vault, client, file, page } = await openPage()
  vault.text = "theirs"
  expect(await file.changedOutside(client, () => true)).toBe("unsaved")
  // The page still knows only what it read.
  await expect(page.writeFile("Plan.board", "two")).rejects.toThrow(
    "changed outside",
  )
  expect(await file.changedOutside(client, () => false)).toMatchObject({
    count: 1,
  })
})

const DRAWN = `{"type":"excalidraw","elements":[]}`
const titled = (title: string, elements = "[]") =>
  `{"properties":{"title":"${title}"},"type":"excalidraw","elements":${elements}}`
const title = (value: string) => new Map([["title", value]])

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
      file.changeProperties(client, title("Plan")),
      page.writeFile("Plan.excalidraw", DRAWN.replace("[]", "[1]")),
      file.changeProperties(client, title("Plans")),
      page.writeFile("Plan.excalidraw", DRAWN.replace("[]", "[1,2]")),
    ])
    expect(JSON.parse(vault.text)).toEqual(JSON.parse(titled("Plans", "[1,2]")))
    // The page need not read its file again.
    expect(await file.changedOutside(client)).toBeUndefined()
  })

  it.each([undefined, "disk full"])(
    "being written as the page saves lose neither, with the error %s",
    async (error) => {
      const { vault, client, file, page } = await openDrawing(DRAWN)
      let answer: (() => void) | undefined
      const slow = {
        ...client,
        async writeProperties(read: string, properties: Property[]) {
          await new Promise<void>((resolve, reject) => {
            answer = () => (error ? reject(new Error(error)) : resolve())
          })
          return client.writeProperties(read, properties)
        },
      }
      const changed = file.changeProperties(slow, title("Plan")).then(
        () => undefined,
        (cause: Error) => cause.message,
      )
      const saved = page.writeFile(
        "Plan.excalidraw",
        DRAWN.replace("[]", "[1]"),
      )
      await new Promise((resolve) => setTimeout(resolve, 5))
      answer?.()
      expect(await changed).toBe(error)
      await saved
      expect(JSON.parse(vault.text)).toEqual(
        JSON.parse(error ? DRAWN.replace("[]", "[1]") : titled("Plan", "[1]")),
      )
    },
  )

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
    await file.changeProperties(client, title("Plans"))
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
