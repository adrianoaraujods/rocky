// Files of the vault for the page of a drawing, over a page that only listens.
import type { VaultDelta } from "@rocky/client"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import {
  type DrawingVault,
  picturesOf,
  useDrawingFiles,
  type VaultItem,
} from "./drawing-files.ts"
import type { DrawingPage } from "./plugin-frame.tsx"

afterEach(cleanup)

const MB = 1024 * 1024

// Images this large take jsdom seconds to encode. Only the length counts here.
vi.mock("@rocky/client", async (original) => ({
  ...(await original<object>()),
  toBase64: (bytes: Uint8Array) => "x".repeat(Math.ceil(bytes.length / 3) * 4),
}))

function setup(
  files: Record<string, Uint8Array | (() => Promise<Uint8Array>)>,
) {
  const sent: string[] = []
  const placed: VaultItem[][] = []
  const notices: string[] = []
  let changed!: (delta: VaultDelta) => void
  const page: DrawingPage = {
    placeFormula: async () => {},
    async placeFiles(items) {
      sent.push("place")
      placed.push([...items])
    },
    showPictures: () => void sent.push("show"),
  }
  const vault: DrawingVault = {
    client: {
      async readFile(path) {
        const file = files[path]
        return typeof file === "function" ? file() : (file ?? null)
      },
      resolveLink: async (_from, target) => ({
        status: "resolved",
        path: target.slice(1),
        heading: null,
      }),
    },
    writes: {
      subscribe(listener) {
        changed = listener
        return () => {}
      },
    },
    linkTo: async (path) => ({ target: path, path, name: path }),
    pickImage: async () => null,
    onNotice: (message) => void notices.push(message),
  }
  const { result } = renderHook(() =>
    useDrawingFiles(vault, "Plan.excalidraw", { current: page }),
  )
  return {
    files,
    sent,
    placed,
    notices,
    drawing: () => result.current,
    change: (path: string) =>
      changed({ added: [], changed: [path], removed: [] }),
  }
}

const holding = (...files: string[]) =>
  JSON.stringify({
    elements: files.map((file) => ({
      type: "image",
      customData: { rocky: { file } },
    })),
  })

it("puts what fits in a drawing, and says what does not", async () => {
  const { drawing, placed, notices } = setup({
    "a.png": new Uint8Array(15 * MB),
    "b.png": new Uint8Array(15 * MB),
    "c.png": new Uint8Array(1),
  })
  await act(() => drawing().place(["a.png", "b.png", "Ideas.md", "c.png"]))
  expect(
    placed[0]?.map((item) =>
      "link" in item ? item.link.path : item.picture.file,
    ),
  ).toEqual(["/a.png", "Ideas.md", "/c.png"])
  expect(notices).toEqual([
    "b.png could not be put in the drawing: a drawing takes 20 MB of images at a time",
  ])
})

it("says once that an image grew too large to be shown as it is", async () => {
  const { files, drawing, sent, notices, change } = setup({
    "a.png": new Uint8Array(1),
  })
  drawing().pictures.heard(holding("/a.png"))
  await vi.waitFor(() => expect(sent).toEqual(["show"]))
  files["a.png"] = new Uint8Array(21 * MB)
  change("a.png")
  await vi.waitFor(() =>
    expect(notices).toEqual([
      "The drawing keeps the copy it has of a.png: a drawing takes 20 MB of images at a time.",
    ]),
  )
  change("a.png")
  await act(() => drawing().place(["Ideas.md"]))
  expect(notices).toHaveLength(1)
  expect(sent).toEqual(["show", "place"])
})

it("sends an image that changes during a drop after the drop", async () => {
  let read!: (bytes: Uint8Array) => void
  const slow = new Promise<Uint8Array>((resolve) => {
    read = resolve
  })
  const { drawing, sent, change } = setup({
    "a.png": new Uint8Array(1),
    "slow.png": () => slow,
  })
  drawing().pictures.heard(holding("/a.png"))
  await vi.waitFor(() => expect(sent).toEqual(["show"]))
  const done = drawing().place(["a.png", "slow.png"])
  change("a.png")
  read(new Uint8Array(1))
  await act(() => done)
  await vi.waitFor(() => expect(sent).toEqual(["show", "place", "show"]))
})

it("reads a drawing's images one at a time, up to what a drawing may take", async () => {
  const names = Array.from({ length: 10 }, (_, index) => `/${index}.png`)
  let [reading, most, read] = [0, 0, 0]
  const pictures = await picturesOf(holding(...names), "Plan.excalidraw", {
    async readFile() {
      read++
      most = Math.max(most, ++reading)
      await new Promise((done) => setTimeout(done))
      reading--
      return new Uint8Array(10 * MB)
    },
    resolveLink: async (_from, target) => ({
      status: "resolved",
      path: target.slice(1),
      heading: null,
    }),
  })
  expect(most).toBe(1)
  // Three of 13.3 MB as text fit in 48 MB. The fourth says that no more do.
  expect(pictures.map(({ file }) => file)).toEqual(names.slice(0, 3))
  expect(read).toBe(4)
})

it("says once that a drawing's images are too many to show as they are", async () => {
  const names = ["a.png", "b.png", "c.png", "d.png"]
  const { drawing, sent, notices, change } = setup(
    Object.fromEntries(names.map((name) => [name, new Uint8Array(15 * MB)])),
  )
  drawing().pictures.heard(holding(...names.map((name) => `/${name}`)))
  await vi.waitFor(() => expect(sent).toEqual(["show"]))
  drawing().pictures.sendAll()
  await vi.waitFor(() => expect(sent).toEqual(["show", "show"]))
  expect(notices).toEqual([
    "The drawing keeps the copies it has of some images: a drawing takes 48 MB of images.",
  ])
  // One that is not shown is still followed.
  change("d.png")
  await vi.waitFor(() => expect(sent).toHaveLength(3))
})
