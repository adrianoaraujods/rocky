import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type {
  PdfDocument,
  PdfLoader,
  PdfOutlineEntry,
  PdfPage,
} from "./pdf-document.ts"
import { PdfOutline } from "./pdf-outline.tsx"
import { PdfPlaces, PdfPlacesContext } from "./pdf-places.ts"
import { PdfTab } from "./pdf-tab.tsx"

afterEach(cleanup)

const file = { path: "Papers/attention.pdf", name: "attention.pdf" }

type Drawn = { page: number; scale: number; pixelRatio: number }
type Size = { width: number; height: number }

const PAPER: Size = { width: 600, height: 800 }

/** A document of pages that records what was drawn, stopped and freed. */
function fakeDocument(pages: number | Size[], outline: PdfOutlineEntry[] = []) {
  const sizes =
    typeof pages === "number"
      ? Array.from({ length: pages }, () => PAPER)
      : pages
  const drawn: Drawn[] = []
  const cancelled: Drawn[] = []
  const released: number[] = []
  const destroy = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const document: PdfDocument = {
    pageCount: sizes.length,
    async getPage(number): Promise<PdfPage> {
      return {
        size: sizes[number - 1],
        getText: async () => "",
        render(_canvas, scale, pixelRatio) {
          const entry = { page: number, scale, pixelRatio }
          drawn.push(entry)
          return {
            done: Promise.resolve(),
            cancel: () => cancelled.push(entry),
          }
        },
        renderText(layer) {
          const span = layer.ownerDocument.createElement("span")
          span.textContent = `Text of page ${number}`
          layer.replaceChildren(span)
          return { done: Promise.resolve(), cancel() {} }
        },
        release: () => released.push(number),
      }
    },
    getOutline: async () => outline,
    destroy,
  }
  return { document, drawn, cancelled, released, destroy }
}

function open(pages: number | Size[] = 3, places = new PdfPlaces()) {
  const fake = fakeDocument(pages)
  const bytes = new Uint8Array([37, 80, 68, 70])
  const readFile = vi
    .fn<(path: string) => Promise<Uint8Array | null>>()
    .mockResolvedValue(bytes)
  const load = vi.fn<PdfLoader>().mockResolvedValue(fake.document)
  const tab = (revision = 0) => (
    <PdfPlacesContext value={places}>
      <PdfTab file={file} readFile={readFile} load={load} revision={revision} />
    </PdfPlacesContext>
  )
  const view = render(tab())
  const change = (revision: number) => view.rerender(tab(revision))
  return { ...fake, bytes, readFile, load, places, change, ...view }
}

const pageBox = () =>
  screen.getByRole("spinbutton", { name: "Page" }) as HTMLInputElement
const pageArea = () => screen.getByRole("document", { name: file.name })
/** The pages that are there, by number. */
const pagesThere = () =>
  [...document.querySelectorAll<HTMLElement>("[data-pdf-page]")].map((page) =>
    Number(page.dataset.pdfPage),
  )

const someBytes = async () => new Uint8Array([1])
/** An entry of the Outline tool. */
const entry = (name: string) => screen.findByRole("button", { name })
const marked = () =>
  document.querySelector('[aria-current="location"]')?.textContent

/** Scrolls as the user does. */
function scrollTo(top: number) {
  pageArea().scrollTop = top
  fireEvent.scroll(pageArea())
}

describe("PdfTab", () => {
  it("shows the document again when its file changed, on the same page if it is still there", async () => {
    const user = userEvent.setup()
    const { load, destroy, change } = open(3)
    await screen.findByText("Text of page 1")
    await user.click(screen.getByRole("button", { name: "Next page" }))
    await user.click(screen.getByRole("button", { name: "Next page" }))
    await screen.findByText("Text of page 3")

    const loading: ((document: PdfDocument) => void)[] = []
    load.mockReturnValue(new Promise((resolve) => loading.push(resolve)))
    change(1)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    // The old one shows until the new one is there.
    expect(screen.getByText("Text of page 3")).toBeTruthy()
    expect(destroy).not.toHaveBeenCalled()

    const shorter = fakeDocument(2)
    await act(async () => loading[0]?.(shorter.document))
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
    expect(pageBox().value).toBe("1")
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

  it("says which page could not be shown, and shows the others", async () => {
    const { document } = fakeDocument(2)
    const getPage = document.getPage
    document.getPage = async (number) => {
      if (number === 1) throw new Error("Bad stream")
      return getPage(number)
    }
    render(
      <PdfTab
        file={file}
        readFile={async () => new Uint8Array([1])}
        load={async () => document}
      />,
    )
    const alert = await screen.findByRole("alert")
    expect(alert.textContent).toBe("Page 1 could not be shown: Bad stream")
    await userEvent.click(screen.getByRole("button", { name: "Next page" }))
    expect(await screen.findByText("Text of page 2")).toBeTruthy()
  })

  it("stops drawing a page that is left, and frees it", async () => {
    const user = userEvent.setup()
    const { cancelled, released } = open()
    await screen.findByText("Text of page 1")

    await user.click(screen.getByRole("button", { name: "Next page" }))
    await screen.findByText("Text of page 2")

    expect(cancelled).toEqual([{ page: 1, scale: 1, pixelRatio: 1 }])
    await waitFor(() => expect(released).toEqual([1]))
    expect(pagesThere()).toEqual([2])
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
    let height = 0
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
      height = 0
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
        () => height,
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

    it("draws only the pages near the view, and frees the others' canvases", async () => {
      width = 632
      height = 800
      const { released } = open(1000)
      await screen.findByText("Text of page 1")
      expect(pagesThere()).toEqual([1, 2])
      await waitFor(() =>
        expect(document.querySelectorAll("canvas")).toHaveLength(2),
      )
      const [first] = document.querySelectorAll("canvas")

      // Each page takes 816 pixels with the room under it, after the first 16.
      scrollTo(16 + 816 * 499)
      expect(await screen.findByText("Text of page 500")).toBeTruthy()
      expect(pagesThere()).toEqual([499, 500, 501])
      expect(pageBox().value).toBe("500")
      expect(first.width).toBe(0)
      await waitFor(() => expect(released).toEqual([1, 2]))
    })

    it("shows the page that fills most of the view in the page box", async () => {
      width = 632
      height = 800
      open(3)
      await screen.findByText("Text of page 1")
      scrollTo(400)
      expect(pageBox().value).toBe("1")
      scrollTo(440)
      expect(pageBox().value).toBe("2")
    })

    it("makes each page as big as it is, and fits the widest one", async () => {
      width = 632
      height = 400
      open([PAPER, { width: 1200, height: 500 }, PAPER])
      await screen.findByText("Text of page 1")
      expect(screen.getByText("50%")).toBeTruthy()
      const boxes = [
        ...document.querySelectorAll<HTMLElement>("[data-pdf-page]"),
      ].map(({ style }) => [
        style.getPropertyValue("--pdf-page-top"),
        style.getPropertyValue("--pdf-page-width"),
        style.getPropertyValue("--pdf-page-height"),
      ])
      expect(boxes).toEqual([
        ["16px", "300px", "400px"],
        ["432px", "600px", "250px"],
        ["698px", "300px", "400px"],
      ])
    })

    it("keeps the point under the pointer in place as Ctrl and the wheel zoom", async () => {
      width = 632
      height = 800
      open(10)
      await screen.findByText("Text of page 1")
      // Page 3 starts at 1648; the pointer is a quarter down it.
      scrollTo(1648)
      fireEvent.wheel(pageArea(), { ctrlKey: true, deltaY: -1, clientY: 200 })
      expect(await screen.findByText("125%")).toBeTruthy()
      // At 125% it starts at 16 + 2 * 1016 = 2048, and is 1000 high.
      expect(pageArea().scrollTop).toBe(2048 + 250 - 200)
    })

    it("keeps the middle of the view in place when a button zooms", async () => {
      width = 632
      height = 800
      const user = userEvent.setup()
      open(10)
      await screen.findByText("Text of page 1")
      scrollTo(1648)
      await user.click(screen.getByRole("button", { name: "Zoom in" }))
      expect(pageArea().scrollTop).toBe(2048 + 500 - 400)
    })

    it("keeps its place when the file changes", async () => {
      width = 632
      height = 800
      const { load, change } = open(10)
      await screen.findByText("Text of page 1")
      scrollTo(1748)
      load.mockResolvedValue(fakeDocument(12).document)
      change(1)
      expect(await screen.findByText("of 12")).toBeTruthy()
      expect(pageArea().scrollTop).toBe(1748)
      expect(pageBox().value).toBe("3")
    })

    it("comes back to its place and zoom after another tab was shown", async () => {
      width = 632
      height = 800
      const { places, unmount } = open(10)
      await screen.findByText("Text of page 1")
      await userEvent.click(screen.getByRole("button", { name: "Zoom in" }))
      scrollTo(2148)
      unmount()

      open(10, places)
      expect(await screen.findByText("Text of page 3")).toBeTruthy()
      expect(screen.getByText("125%")).toBeTruthy()
      expect(pageArea().scrollTop).toBe(2148)
    })

    it("keeps its place when the file is renamed, until its tab closes", () => {
      const places = new PdfPlaces()
      const kept = {
        place: { page: 3, part: 0.5, past: 0, across: 0 },
        scale: 2,
      }
      places.keep("Papers/attention.pdf", kept)
      places.renamed("Papers", "Read")
      expect(places.keptAt("Read/attention.pdf")).toEqual(kept)
      places.keepOnly(new Set(["Read/attention.pdf"]))
      expect(places.keptAt("Read/attention.pdf")).toEqual(kept)
      places.keepOnly(new Set())
      expect(places.keptAt("Read/attention.pdf")).toBeUndefined()
    })

    it("goes to a page asked for from elsewhere, open or not yet", async () => {
      width = 632
      height = 800
      const places = new PdfPlaces()
      await places.openAt(file.path, 4, async () => true)
      open(10, places)
      expect(await screen.findByText("Text of page 4")).toBeTruthy()
      expect(pageBox().value).toBe("4")

      await act(() => places.openAt(file.path, 7, async () => true))
      expect(await screen.findByText("Text of page 7")).toBeTruthy()
      expect(pageArea().scrollTop).toBe(816 * 6)
    })

    describe("its outline in the Outline tool", () => {
      const OUTLINE: PdfOutlineEntry[] = [
        { title: "Start", depth: 0, target: { page: 1, part: 0 } },
        { title: "Method", depth: 0, target: { page: 3, part: 0 } },
        { title: "Data", depth: 1, target: { page: 3, part: 0.25 } },
        { title: "Model", depth: 1, target: { page: 3, part: 0.5 } },
        { title: "Results", depth: 0, target: { page: 6, part: 0 } },
        { title: "Website", depth: 0, target: { url: "https://a.example/" } },
        { title: "Broken", depth: 0 },
      ]
      const openWeb = vi.fn<(url: string, system: boolean) => void>()

      /** The PDF's tab with the tool beside it. */
      function openBoth(outline = OUTLINE, pages = 10) {
        width = 632
        height = 800
        const fake = fakeDocument(pages, outline)
        const places = new PdfPlaces()
        const load = vi.fn<PdfLoader>().mockResolvedValue(fake.document)
        const both = (revision: number) => (
          <PdfPlacesContext value={places}>
            <PdfTab
              file={file}
              readFile={someBytes}
              load={load}
              revision={revision}
            />
            <PdfOutline file={file} active onOpenWeb={openWeb} />
          </PdfPlacesContext>
        )
        const view = render(both(0))
        return {
          load,
          change: (revision: number) => view.rerender(both(revision)),
        }
      }

      it("lists the entries, and scrolls to the place of the one picked", async () => {
        openBoth()
        await userEvent.click(await entry("Model"))
        // Page 3 starts at 1648 and is 800 high; some room stays above.
        expect(pageArea().scrollTop).toBe(1648 + 400 - 16)
        expect(pageBox().value).toBe("3")
        await waitFor(() => expect(marked()).toBe("Model"))

        await userEvent.click(await entry("Results"))
        expect(pageArea().scrollTop).toBe(816 * 5)
        await waitFor(() => expect(marked()).toBe("Results"))
      })

      it("marks the entry of the page in view, as it scrolls", async () => {
        openBoth()
        await entry("Start")
        await waitFor(() => expect(marked()).toBe("Start"))
        scrollTo(816 * 2)
        await waitFor(() => expect(marked()).toBe("Method"))
        scrollTo(816 * 2 + 210)
        await waitFor(() => expect(marked()).toBe("Data"))
        // A page with no entry of its own is under the last one before it.
        scrollTo(816 * 4)
        await waitFor(() => expect(marked()).toBe("Model"))
        scrollTo(816 * 7)
        await waitFor(() => expect(marked()).toBe("Results"))
      })

      it("marks the entry that starts further down the page in view", async () => {
        openBoth([
          { title: "One", depth: 0, target: { page: 1, part: 0 } },
          { title: "Two", depth: 0, target: { page: 2, part: 0.6 } },
        ])
        await entry("One")
        scrollTo(816)
        await waitFor(() => expect(marked()).toBe("Two"))
      })

      it("marks the one picked of two that lead to the same place", async () => {
        openBoth([
          { title: "Part", depth: 0, target: { page: 4, part: 0 } },
          { title: "Chapter", depth: 1, target: { page: 4, part: 0 } },
        ])
        await userEvent.click(await entry("Part"))
        await waitFor(() => expect(marked()).toBe("Part"))
        await userEvent.click(await entry("Chapter"))
        await waitFor(() => expect(marked()).toBe("Chapter"))
      })

      it("opens an entry that leads to the web, and none that leads nowhere", async () => {
        openBoth()
        await userEvent.click(await entry("Website"))
        expect(openWeb).toHaveBeenCalledExactlyOnceWith(
          "https://a.example/",
          false,
        )
        const broken = await entry("Broken")
        expect(broken.getAttribute("aria-disabled")).toBe("true")
        await userEvent.click(broken)
        expect(pageArea().scrollTop).toBe(0)
        await waitFor(() => expect(marked()).toBe("Start"))
      })

      it("says so when the PDF has no outline", async () => {
        openBoth([])
        expect(await screen.findByText("This PDF has no outline.")).toBeTruthy()
      })

      it("says why when the PDF could not be opened", async () => {
        const { load, change } = openBoth()
        await entry("Start")
        load.mockRejectedValue(new Error("Invalid PDF structure."))
        change(1)
        expect(
          await screen.findByText(
            "The outline could not be read: Invalid PDF structure.",
          ),
        ).toBeTruthy()
      })

      it("lists the entries of the file as it is now", async () => {
        const { load, change } = openBoth()
        await entry("Start")
        load.mockResolvedValue(
          fakeDocument(10, [
            { title: "New", depth: 0, target: { page: 1, part: 0 } },
          ]).document,
        )
        change(1)
        expect(await entry("New")).toBeTruthy()
        expect(screen.queryByRole("button", { name: "Start" })).toBeNull()
      })
    })

    it("keeps the text of the pages a selection goes over", async () => {
      width = 632
      height = 800
      open(20)
      const start = await screen.findByText("Text of page 1")
      const end = await screen.findByText("Text of page 2")
      act(() => {
        window.getSelection()?.setBaseAndExtent(start, 0, end, 1)
        fireEvent(document, new Event("selectionchange"))
      })
      scrollTo(816 * 9)
      await screen.findByText("Text of page 10")
      expect(pagesThere()).toEqual([1, 2, 9, 10, 11])
      expect(document.querySelectorAll("canvas")).toHaveLength(3)

      act(() => {
        window.getSelection()?.removeAllRanges()
        fireEvent(document, new Event("selectionchange"))
      })
      expect(pagesThere()).toEqual([9, 10, 11])
    })
  })
})
