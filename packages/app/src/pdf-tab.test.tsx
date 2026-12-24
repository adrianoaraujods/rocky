import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
  it("shows the document again when its file changed, on the same page if it is still there", async () => {
    const user = userEvent.setup()
    const { readFile, load, destroy, rerender } = open(3)
    await screen.findByText("Text of page 1")
    await user.click(screen.getByRole("button", { name: "Next page" }))
    await user.click(screen.getByRole("button", { name: "Next page" }))
    await screen.findByText("Text of page 3")

    let finish: (document: PdfDocument) => void = () => {}
    load.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const props = { file, readFile, load }
    rerender(<PdfTab {...props} revision={1} />)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    // The old one shows until the new one is there.
    expect(screen.getByText("Text of page 3")).toBeTruthy()
    expect(destroy).not.toHaveBeenCalled()

    const shorter = fakeDocument(2)
    await act(async () => finish(shorter.document))
    expect(await screen.findByText("Text of page 2")).toBeTruthy()
    expect(screen.getByText("of 2")).toBeTruthy()
    expect(shorter.drawn.map(({ page }) => page)).toEqual([2])
    expect(destroy).toHaveBeenCalledTimes(1)
  })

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

  it("opens again on request after it could not be read", async () => {
    const { document } = fakeDocument(1)
    const load = vi
      .fn<PdfLoader>()
      .mockRejectedValueOnce(new Error("Interrupted"))
      .mockResolvedValue(document)
    render(
      <PdfTab
        file={file}
        readFile={async () => new Uint8Array([1])}
        load={load}
      />,
    )
    await screen.findByRole("alert")
    await userEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Text of page 1")).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  describe("in a panel with a width", () => {
    let width = 0
    let resized: () => void = vi.fn<() => void>()

    /** Lays the page area out `next` pixels wide, as its panel would. */
    function resizeTo(next: number) {
      width = next
      act(() => resized())
    }

    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
        () => width,
      )
      vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
        run()
        return 0
      })
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            resized = callback
          }
          observe() {}
          disconnect() {}
        },
      )
    })
    afterEach(() => {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    })

    it("opens a page wider than the panel at the panel's width, never larger than itself", async () => {
      width = 332 // 300 without the margins, half the page
      open()
      await screen.findByText("Text of page 1")
      expect(screen.getByText("50%")).toBeTruthy()

      resizeTo(1232)
      expect(await screen.findByText("100%")).toBeTruthy()
    })

    it("keeps fitting the width as the panel is resized, until a zoom is picked", async () => {
      const user = userEvent.setup()
      width = 632
      open()
      await screen.findByText("Text of page 1")

      const fit = screen.getByRole("button", { name: "Fit width" })
      await user.click(fit)
      expect(fit.getAttribute("aria-pressed")).toBe("true")
      resizeTo(932)
      expect(await screen.findByText("150%")).toBeTruthy()

      await user.click(screen.getByRole("button", { name: "Zoom out" }))
      expect(screen.getByText("125%")).toBeTruthy()
      expect(fit.getAttribute("aria-pressed")).toBe("false")
      resizeTo(632)
      expect(screen.getByText("125%")).toBeTruthy()
    })
  })
})
