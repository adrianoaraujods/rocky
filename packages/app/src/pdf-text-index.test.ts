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
        getText: async () => pages[number - 1] ?? "",
      }
    },
    destroy: vi.fn<() => Promise<void>>(async () => {}),
  }
}

function setup(files: Record<string, string[] | Error | null>) {
  const documents: PdfDocument[] = []
  const client = {
    pendingText: vi.fn<(documentType: string) => Promise<string[]>>(async () =>
      Object.keys(files),
    ),
    setText: vi.fn<(path: string, pages: string[]) => Promise<void>>(
      async () => {},
    ),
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
      ["A.pdf", ["one\ntwo", "three"]],
      ["B.pdf", ["only"]],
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
      ["Locked.pdf", []],
      ["B.pdf", ["fine"]],
    ])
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
