import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import type {
  PdfDocument,
  PdfLoader,
  PdfPage,
  PdfPageTarget,
} from "./pdf-document.ts"
import { PdfTab } from "./pdf-tab.tsx"

afterEach(cleanup)

const file = { path: "Papers/attention.pdf", name: "attention.pdf" }

type Drawn = { page: number; scale: number; pixelRatio: number }

/** A document of `pageCount` pages that records what was drawn and cancelled. */
function fakeDocument(pageCount: number) {
  const drawn: Drawn[] = []
  const cancelled: Drawn[] = []
  const destroy = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const document: PdfDocument = {
    pageCount,
    async getPage(number): Promise<PdfPage> {
      return {
        size: { width: 600, height: 800 },
        getText: async () => "",
        render(target: PdfPageTarget, scale, pixelRatio) {
          const entry = { page: number, scale, pixelRatio }
          drawn.push(entry)
          target.canvas.style.width = `${600 * scale}px`
          const span = target.textLayer.ownerDocument.createElement("span")
          span.textContent = `Text of page ${number}`
          target.textLayer.replaceChildren(span)
          return {
            done: Promise.resolve(),
            cancel: () => cancelled.push(entry),
          }
        },
      }
    },
    destroy,
  }
  return { document, drawn, cancelled, destroy }
}

function open(pageCount = 3) {
  const fake = fakeDocument(pageCount)
  const bytes = new Uint8Array([37, 80, 68, 70])
  const readFile = vi
    .fn<(path: string) => Promise<Uint8Array | null>>()
    .mockResolvedValue(bytes)
  const load = vi.fn<PdfLoader>().mockResolvedValue(fake.document)
  const view = render(<PdfTab file={file} readFile={readFile} load={load} />)
  return { ...fake, bytes, readFile, load, ...view }
}

describe("PdfTab", () => {
  it("reads the file, opens it and shows the first page and its page count", async () => {
    const { readFile, load, bytes, drawn } = open()

    expect(await screen.findByText("Text of page 1")).toBeTruthy()
    expect(readFile).toHaveBeenCalledWith("Papers/attention.pdf")
    expect(load).toHaveBeenCalledWith(bytes)
    expect(
      (screen.getByRole("spinbutton", { name: "Page" }) as HTMLInputElement)
        .value,
    ).toBe("1")
    expect(screen.getByText("of 3")).toBeTruthy()
    expect(drawn.at(-1)).toMatchObject({ page: 1, scale: 1 })
  })

  it("goes to the next and previous page, stopping at the ends", async () => {
    const user = userEvent.setup()
    open(2)
    await screen.findByText("Text of page 1")
    const previous = screen.getByRole("button", { name: "Previous page" })
    const next = screen.getByRole("button", { name: "Next page" })
    expect((previous as HTMLButtonElement).disabled).toBe(true)

    await user.click(next)
    expect(await screen.findByText("Text of page 2")).toBeTruthy()
    expect((next as HTMLButtonElement).disabled).toBe(true)

    await user.click(previous)
    expect(await screen.findByText("Text of page 1")).toBeTruthy()
  })

  it("jumps to a page typed in the page box, clamped to the document", async () => {
    const user = userEvent.setup()
    open(5)
    await screen.findByText("Text of page 1")
    const box = screen.getByRole("spinbutton", { name: "Page" })

    await user.clear(box)
    await user.type(box, "4{Enter}")
    expect(await screen.findByText("Text of page 4")).toBeTruthy()

    await user.clear(box)
    await user.type(box, "99{Enter}")
    expect(await screen.findByText("Text of page 5")).toBeTruthy()
    expect((box as HTMLInputElement).value).toBe("5")
  })

  it("turns pages with the keyboard when the page area has focus", async () => {
    const user = userEvent.setup()
    open(3)
    await screen.findByText("Text of page 1")

    screen.getByRole("document", { name: "attention.pdf" }).focus()
    await user.keyboard("{PageDown}")
    expect(await screen.findByText("Text of page 2")).toBeTruthy()
    await user.keyboard("{PageUp}")
    expect(await screen.findByText("Text of page 1")).toBeTruthy()
  })

  it("zooms in and out and redraws the page at the new scale", async () => {
    const user = userEvent.setup()
    const { drawn } = open()
    await screen.findByText("Text of page 1")
    expect(screen.getByText("100%")).toBeTruthy()

    await user.click(screen.getByRole("button", { name: "Zoom in" }))
    expect(screen.getByText("125%")).toBeTruthy()
    await waitFor(() => expect(drawn.at(-1)).toMatchObject({ scale: 1.25 }))

    await user.click(screen.getByRole("button", { name: "Zoom out" }))
    await user.click(screen.getByRole("button", { name: "Zoom out" }))
    expect(screen.getByText("75%")).toBeTruthy()
    await waitFor(() => expect(drawn.at(-1)).toMatchObject({ scale: 0.75 }))
  })

  it("cancels the page still drawing when another page or zoom replaces it", async () => {
    const user = userEvent.setup()
    const { cancelled } = open()
    await screen.findByText("Text of page 1")

    await user.click(screen.getByRole("button", { name: "Next page" }))
    await screen.findByText("Text of page 2")

    expect(cancelled).toEqual([{ page: 1, scale: 1, pixelRatio: 1 }])
  })

  it("keeps the text on a layer over the page so it can be selected", async () => {
    const { container } = open()
    await screen.findByText("Text of page 1")

    const layer = container.querySelector(".textLayer")
    expect(layer?.textContent).toBe("Text of page 1")
    expect(container.querySelector("canvas")).toBeTruthy()
  })

  it("destroys the document when the tab closes", async () => {
    const { destroy, unmount } = open()
    await screen.findByText("Text of page 1")

    unmount()

    expect(destroy).toHaveBeenCalled()
  })

  it("says so when the file is no longer in the vault", async () => {
    const load = vi.fn<PdfLoader>()
    render(<PdfTab file={file} readFile={async () => null} load={load} />)

    const alert = await screen.findByRole("alert")
    expect(alert.textContent).toContain(
      "attention.pdf is no longer in the vault",
    )
    expect(load).not.toHaveBeenCalled()
  })

  it("shows why a PDF could not be opened", async () => {
    render(
      <PdfTab
        file={file}
        readFile={async () => new Uint8Array([1])}
        load={async () => {
          throw new Error("Invalid PDF structure.")
        }}
      />,
    )

    const alert = await screen.findByRole("alert")
    expect(alert.textContent).toContain("Invalid PDF structure.")
  })
})
