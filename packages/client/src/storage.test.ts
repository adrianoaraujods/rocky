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
