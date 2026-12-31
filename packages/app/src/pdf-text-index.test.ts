import { describe, expect, it, vi } from "vitest"

import type { PdfDocument, PdfLoader } from "./pdf-document.ts"
import { indexPdfText } from "./pdf-text-index.ts"

function document(pages: string[]): PdfDocument {
  return {
    pageCount: pages.length,
    async getPage(number) {
      return {
        size: { width: 1, height: 1 },
        render: () => ({ done: Promise.resolve(), cancel() {} }),
        renderText: () => ({ done: Promise.resolve(), cancel() {} }),
        release() {},
        getText: async () => pages[number - 1] ?? "",
      }
    },
    getOutline: async () => [],
    destroy: vi.fn<() => Promise<void>>(async () => {}),
  }
}

function setup(files: Record<string, string[] | Error | null>) {
  const documents: PdfDocument[] = []
  const client = {
    pendingText: vi.fn<(documentType: string) => Promise<string[]>>(async () =>
      Object.keys(files),
    ),
    contentHash: vi.fn<(path: string) => Promise<string | null>>(
      async (path) => (files[path] === null ? null : `hash of ${path}`),
    ),
    setText: vi.fn<
      (path: string, pages: string[], hash: string) => Promise<void>
    >(async () => {}),
    readFile: vi.fn<(path: string) => Promise<Uint8Array | null>>(
      async (path) =>
        files[path] === null ? null : new TextEncoder().encode(path),
    ),
  }
  const load = vi.fn<PdfLoader>(async (bytes) => {
    const path = new TextDecoder().decode(bytes)
    const entry = files[path]
    if (entry instanceof Error) throw entry
    const opened = document(entry ?? [])
    documents.push(opened)
    return opened
  })
  return { client, load, documents }
}

describe("indexPdfText", () => {
  it("hands each pending PDF's pages to the vault index", async () => {
    const { client, load, documents } = setup({
      "A.pdf": ["one\ntwo", "three"],
      "B.pdf": ["only"],
    })

    await indexPdfText({ client, load })

    expect(client.pendingText).toHaveBeenCalledWith("pdf")
    expect(client.setText.mock.calls).toEqual([
      ["A.pdf", ["one\ntwo", "three"], "hash of A.pdf"],
      ["B.pdf", ["only"], "hash of B.pdf"],
    ])
    for (const opened of documents) expect(opened.destroy).toHaveBeenCalled()
  })

  it("keeps going past a PDF that cannot be read and does not retry it", async () => {
    const { client, load } = setup({
      "Locked.pdf": new Error("password-protected"),
      "Gone.pdf": null,
      "B.pdf": ["fine"],
    })

    await indexPdfText({ client, load })

    expect(client.setText.mock.calls).toEqual([
      ["Locked.pdf", [], "hash of Locked.pdf"],
      ["B.pdf", ["fine"], "hash of B.pdf"],
    ])
  })

  it("says which content the text is from: the one before the file is read", async () => {
    const { client, load } = setup({ "A.pdf": ["old"] })
    let content = "one"
    client.contentHash.mockImplementation(async () => content)
    client.readFile.mockImplementation(async (path) => {
      content = "two"
      return new TextEncoder().encode(path)
    })

    await indexPdfText({ client, load })

    expect(client.setText.mock.calls).toEqual([["A.pdf", ["old"], "one"]])
  })

  it("stops when cancelled, leaving the rest pending", async () => {
    const { client, load } = setup({ "A.pdf": ["a"], "B.pdf": ["b"] })
    let stop = false
    client.setText.mockImplementation(async () => {
      stop = true
    })

    await indexPdfText({ client, load, cancelled: () => stop })

    expect(client.setText).toHaveBeenCalledTimes(1)
  })
})
