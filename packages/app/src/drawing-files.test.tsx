// Files of the vault for the page of a drawing, over a page that only listens.
import type { VaultDelta } from "@rocky/client"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import {
  type DrawingVault,
  useDrawingFiles,
  type VaultItem,
} from "./drawing-files.ts"
import type { DrawingPage } from "./plugin-frame.tsx"

afterEach(cleanup)

const MB = 1024 * 1024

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

const holding = (file: string) =>
  JSON.stringify({
    elements: [{ type: "image", customData: { rocky: { file } } }],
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
