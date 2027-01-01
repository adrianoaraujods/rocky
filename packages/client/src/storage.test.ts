import { expect, test } from "vitest"

import { directoryStorage } from "./storage.ts"

test("a write keeps its bytes when WASM memory grows before the file is open", async () => {
  const written: Uint8Array[] = []
  const file = {
    createWritable: async () => ({
      write: async (data: Uint8Array) => void written.push(data),
      close: async () => {},
    }),
  }
  const root = { getFileHandle: async () => file }
  const memory = new WebAssembly.Memory({ initial: 1 })
  const view = new Uint8Array(memory.buffer, 0, 3)
  view.set([1, 2, 3])

  const storage = directoryStorage(root as unknown as FileSystemDirectoryHandle)
  const writing = storage.write("a.md", view)
  // Growing the memory detaches every view of it.
  memory.grow(1)
  await writing

  expect(written).toEqual([new Uint8Array([1, 2, 3])])
})

const missing = () => new DOMException("", "NotFoundError")

/** A folder in memory that counts what is asked of it. */
function countedFolder() {
  const calls = { folders: 0, opened: 0 }
  const folder = (entries: Record<string, unknown>) => ({
    kind: "directory",
    getDirectoryHandle: async (name: string) => {
      calls.folders++
      if (!(name in entries)) throw missing()
      return entries[name]
    },
    getFileHandle: async (name: string) => {
      if (!(name in entries)) throw missing()
      return entries[name]
    },
    entries: async function* () {
      yield* Object.entries(entries)
    },
  })
  const file = (text: string) => ({
    kind: "file",
    getFile: async () => {
      calls.opened++
      return new File([text], "", { lastModified: 1 })
    },
  })
  const inner: Record<string, unknown> = {
    "A.md": file("a"),
    "B.md": file("b"),
  }
  const root: Record<string, unknown> = {
    Work: folder({ Deep: folder(inner) }),
  }
  return {
    calls,
    root,
    folder,
    file,
    storage: directoryStorage(
      folder(root) as unknown as FileSystemDirectoryHandle,
    ),
  }
}

test("listing names opens no file", async () => {
  const { storage, calls } = countedFolder()

  expect(await storage.list("Work/Deep", false)).toEqual([
    { name: "A.md", kind: "file" },
    { name: "B.md", kind: "file" },
  ])
  expect(calls.opened).toBe(0)
  expect((await storage.list("Work/Deep"))?.[0].version?.size).toBe(1)
})

test("reads made together look a folder up once, and later ones anew", async () => {
  const { storage, calls, root, folder, file } = countedFolder()
  const read = async (path: string) => {
    const bytes = await storage.read(path)
    return bytes && new TextDecoder().decode(bytes)
  }

  expect(
    await Promise.all(
      ["Work/Deep/A.md", "Work/Deep/B.md", "Work/Gone/C.md"].map(read),
    ),
  ).toEqual(["a", "b", null])
  expect(calls.folders).toBe(3)

  root.Work = folder({ Deep: folder({ "A.md": file("another") }) })
  expect(await read("Work/Deep/A.md")).toBe("another")
})

/** A file that is replaced as it is read, `times` times, with `error`. */
function replacedFile(times: number, error: string) {
  let left = times
  const getFile = async () => ({
    arrayBuffer: async () => {
      if (left-- > 0) throw new DOMException("", error)
      return new TextEncoder().encode("whole").buffer
    },
  })
  const root = { getFileHandle: async () => ({ getFile }) }
  return directoryStorage(root as unknown as FileSystemDirectoryHandle)
}

// What Chromium, and with the last Firefox, says when a write ends between
// `getFile` and reading what it gave. The first would pass for a file that is
// not there.
const REPLACED = ["NotFoundError", "NotReadableError", "AbortError"]
test.each(REPLACED)(
  "a file that is replaced as it is read is read whole, after a %s",
  async (error) => {
    const bytes = await replacedFile(2, error).read("a.md")
    expect(bytes && new TextDecoder().decode(bytes)).toBe("whole")
  },
)

test("a file that never can be read is no missing file", async () => {
  for (const error of REPLACED)
    await expect(
      replacedFile(Infinity, error).read("a.md"),
    ).rejects.toMatchObject({ name: "NotReadableError" })
})
