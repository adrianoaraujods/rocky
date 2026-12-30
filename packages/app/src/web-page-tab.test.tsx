import type {
  WebPageBounds,
  WebPageEvent,
  WebPageHost,
  WebPageOptions,
  WebPageSession,
} from "@rocky/client"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { AppZoomContext } from "./app-zoom.tsx"
import type { LayoutAction } from "./layout.ts"
import { WebPageTab } from "./web-page-tab.tsx"

afterEach(cleanup)

type Opened = {
  options: WebPageOptions
  calls: string[]
  closed: boolean
  session: WebPageSession
}

function fakeHost(delay = false) {
  const opened: Opened[] = []
  const host: WebPageHost = {
    async open(options) {
      const calls: string[] = []
      const record: Opened = {
        options,
        calls,
        closed: false,
        session: {
          setBounds: async (b: WebPageBounds) => {
            calls.push(`bounds ${b.x},${b.y} ${b.width}x${b.height}`)
          },
          setVisible: async (v) => {
            calls.push(`visible ${v}`)
          },
          navigate: async (url) => {
            calls.push(`navigate ${url}`)
          },
          back: async () => {
            calls.push("back")
          },
          forward: async () => {
            calls.push("forward")
          },
          reload: async () => {
            calls.push("reload")
          },
          close: async () => {
            record.closed = true
          },
        },
      }
      opened.push(record)
      if (delay) await new Promise((resolve) => setTimeout(resolve, 20))
      return record.session
    },
  }
  return { host, opened }
}

/** Gives the page area a place in the window, as layout would. */
function place(rect: Partial<WebPageBounds>) {
  const area = screen.getByRole("region", { name: "Web page" })
  const box = { x: 100, y: 40, width: 600, height: 400, ...rect }
  area.getBoundingClientRect = () =>
    ({
      ...box,
      left: box.x,
      top: box.y,
      right: box.x + box.width,
      bottom: box.y + box.height,
    }) as DOMRect
}

function setup(
  props: {
    url?: string
    active?: boolean
    delay?: boolean
    zoom?: number
  } = {},
) {
  const { host, opened } = fakeHost(props.delay)
  const dispatched: LayoutAction[] = []
  const newWindows: string[] = []
  const external: string[] = []
  const element = (next: typeof props) => (
    <AppZoomContext
      value={{ zoom: next.zoom ?? 1, canRun: () => true, run: () => {} }}
    >
      <WebPageTab
        tabId="web:1"
        url={next.url ?? "https://example.com/"}
        host={host}
        active={next.active ?? true}
        dispatch={(action) => dispatched.push(action)}
        onNewWindow={(url) => newWindows.push(url)}
        openExternal={(url) => {
          external.push(url)
        }}
      />
    </AppZoomContext>
  )
  const view = render(element(props))
  return {
    opened,
    dispatched,
    newWindows,
    external,
    user: userEvent.setup(),
    rerender: (next: typeof props) => view.rerender(element(next)),
    unmount: view.unmount,
  }
}

async function opening(t: ReturnType<typeof setup>, count = 1) {
  await waitFor(() => expect(t.opened).toHaveLength(count))
  return t.opened[count - 1]
}

const emit = (page: Opened, event: WebPageEvent) =>
  act(() => page.options.onEvent(event))

describe("a web page tab (issue #101)", () => {
  it("opens its page in a webview, and shows it once its area has a place", async () => {
    const t = setup()
    const page = await opening(t)

    expect(page.options.url).toBe("https://example.com/")
    // jsdom lays nothing out: the area is empty, so the page starts hidden.
    expect(page.options.visible).toBe(false)

    place({ x: 100, y: 40, width: 600, height: 400 })
    await waitFor(() => expect(page.calls).toContain("bounds 100,40 600x400"))
    await waitFor(() => expect(page.calls).toContain("visible true"))
  })

  it("stays over its area when the app is zoomed", async () => {
    const t = setup({ zoom: 1.5 })
    const page = await opening(t)
    place({ x: 100, y: 40, width: 600, height: 400 })
    await waitFor(() => expect(page.calls).toContain("bounds 150,60 900x600"))
    // Another scale moves it, even where the area measures the same.
    t.rerender({ zoom: 0.5 })
    await waitFor(() => expect(page.calls).toContain("bounds 50,20 300x200"))
  })

  it("follows its area as the panel moves, resizes and collapses", async () => {
    const t = setup()
    const page = await opening(t)
    place({ x: 100, y: 40, width: 600, height: 400 })
    await waitFor(() => expect(page.calls).toContain("bounds 100,40 600x400"))

    // A split narrows the panel.
    place({ x: 100, y: 40, width: 300, height: 400 })
    await waitFor(() => expect(page.calls).toContain("bounds 100,40 300x400"))

    // A sidebar expanding moves it without resizing it.
    place({ x: 260, y: 40, width: 300, height: 400 })
    await waitFor(() => expect(page.calls).toContain("bounds 260,40 300x400"))

    // A collapsed panel measures nothing: the page hides.
    place({ width: 0, height: 0 })
    await waitFor(() => expect(page.calls).toContain("visible false"))
  })

  it("sends nothing while nothing moves", async () => {
    const t = setup()
    const page = await opening(t)
    place({ x: 1, y: 2, width: 30, height: 40 })
    await waitFor(() => expect(page.calls).toContain("bounds 1,2 30x40"))
    const before = page.calls.length

    await new Promise((resolve) => setTimeout(resolve, 80))

    expect(page.calls).toHaveLength(before)
  })

  it("hides behind another tab and shows again when it comes back", async () => {
    const t = setup()
    place({})
    const page = await opening(t)
    await waitFor(() => expect(page.calls).toContain("bounds 100,40 600x400"))

    t.rerender({ active: false })
    await waitFor(() => expect(page.calls).toContain("visible false"))
    t.rerender({ active: true })
    await waitFor(() => expect(page.calls.at(-1)).toBe("visible true"))
  })

  it("hides while a tab is dragged and while a dialog is open", async () => {
    const t = setup()
    place({})
    const page = await opening(t)
    await waitFor(() => expect(page.calls).toContain("bounds 100,40 600x400"))

    // What a dragged tab and a dragged divider both draw over the window.
    const shield = document.createElement("div")
    shield.setAttribute("data-covers-web-pages", "")
    document.body.append(shield)
    await waitFor(() => expect(page.calls).toContain("visible false"))
    shield.remove()
    await waitFor(() => expect(page.calls.at(-1)).toBe("visible true"))

    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    document.body.append(dialog)
    await waitFor(() => expect(page.calls.at(-1)).toBe("visible false"))
    dialog.remove()
    await waitFor(() => expect(page.calls.at(-1)).toBe("visible true"))
  })

  it("hides while the app is out of use, as while its vault closes", async () => {
    const t = setup()
    place({})
    const page = await opening(t)
    await waitFor(() => expect(page.calls).toContain("bounds 100,40 600x400"))

    const shell = document.createElement("div")
    shell.setAttribute("data-shell", "")
    shell.setAttribute("inert", "")
    document.body.append(shell)
    await waitFor(() => expect(page.calls.at(-1)).toBe("visible false"))
    shell.remove()
    await waitFor(() => expect(page.calls.at(-1)).toBe("visible true"))
  })

  it("starts hidden when its tab is not showing", async () => {
    const t = setup({ active: false })
    const page = await opening(t)

    expect(page.options.visible).toBe(false)
  })

  it("has back, forward, reload and an address that follow the page", async () => {
    const t = setup()
    const page = await opening(t)
    const back = screen.getByRole("button", { name: "Back" })
    const forward = screen.getByRole("button", { name: "Forward" })
    expect(back).toHaveProperty("disabled", true)
    expect(forward).toHaveProperty("disabled", true)

    emit(page, {
      type: "navigated",
      url: "https://example.com/next",
      canGoBack: true,
      canGoForward: false,
    })
    await waitFor(() => expect(back).toHaveProperty("disabled", false))
    expect(forward).toHaveProperty("disabled", true)
    expect(
      (screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement)
        .value,
    ).toBe("https://example.com/next")
    expect(t.dispatched).toContainEqual({
      type: "webPageChanged",
      tabId: "web:1",
      url: "https://example.com/next",
    })

    await t.user.click(back)
    await t.user.click(screen.getByRole("button", { name: "Reload" }))
    expect(page.calls).toEqual(expect.arrayContaining(["back", "reload"]))

    emit(page, {
      type: "navigated",
      url: "https://example.com/",
      canGoBack: false,
      canGoForward: true,
    })
    await waitFor(() => expect(forward).toHaveProperty("disabled", false))
    await t.user.click(forward)
    expect(page.calls).toContain("forward")
  })

  it("names its tab after the page's title", async () => {
    const t = setup()
    const page = await opening(t)

    emit(page, { type: "title", title: "Example Domain" })

    expect(t.dispatched).toContainEqual({
      type: "webPageChanged",
      tabId: "web:1",
      title: "Example Domain",
    })
  })

  it("shows when the page is loading", async () => {
    const t = setup()
    const page = await opening(t)

    emit(page, { type: "loading", loading: true })
    expect(await screen.findByText("Loading…")).toBeTruthy()
    emit(page, { type: "loading", loading: false })
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull())
  })

  it("loads what is typed in the address bar, giving a bare host https", async () => {
    const t = setup()
    const page = await opening(t)
    const bar = screen.getByRole("textbox", { name: "Address" })

    await t.user.clear(bar)
    await t.user.type(bar, "docs.example.org/guide{Enter}")

    expect(t.dispatched).toContainEqual({
      type: "webPageChanged",
      tabId: "web:1",
      url: "https://docs.example.org/guide",
    })
    t.rerender({ url: "https://docs.example.org/guide" })
    await waitFor(() =>
      expect(page.calls).toContain("navigate https://docs.example.org/guide"),
    )
  })

  it("does not follow an address that is not a web one", async () => {
    const t = setup()
    const page = await opening(t)
    const bar = screen.getByRole("textbox", { name: "Address" })

    await t.user.clear(bar)
    await t.user.type(bar, "file:///etc/passwd{Enter}")

    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(t.dispatched.filter((a) => a.type === "webPageChanged")).toEqual([])
    expect(page.calls.some((call) => call.startsWith("navigate"))).toBe(false)
  })

  it("does not open a webview for a blank tab until an address is typed", async () => {
    const t = setup({ url: "" })

    expect(screen.getByText(/Type an address/)).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(t.opened).toHaveLength(0)

    await t.user.type(
      screen.getByRole("textbox", { name: "Address" }),
      "example.com{Enter}",
    )
    expect(t.dispatched).toContainEqual({
      type: "webPageChanged",
      tabId: "web:1",
      url: "https://example.com/",
    })
    t.rerender({ url: "https://example.com/" })
    await opening(t)
  })

  it("hands a page's new-window request to the app", async () => {
    const t = setup()
    const page = await opening(t)

    emit(page, { type: "new-window", url: "https://example.com/popup" })

    expect(t.newWindows).toEqual(["https://example.com/popup"])
  })

  it("opens the page in the system browser on request", async () => {
    const t = setup()
    await opening(t)

    await t.user.click(
      screen.getByRole("button", { name: "Open in system browser" }),
    )

    expect(t.external).toEqual(["https://example.com/"])
  })

  it("closes its webview when the tab goes, even before the page has opened", async () => {
    const t = setup({ delay: true })
    const page = await opening(t)
    t.unmount()
    await waitFor(() => expect(page.closed).toBe(true))
  })

  it("closes the webview when the tab closes after it opened", async () => {
    const t = setup()
    const page = await opening(t)
    await vi.waitFor(() => expect(page.calls.length).toBeGreaterThanOrEqual(0))
    await new Promise((resolve) => setTimeout(resolve, 10))
    t.unmount()
    await waitFor(() => expect(page.closed).toBe(true))
  })

  it("says so when the shell cannot open the page", async () => {
    const host: WebPageHost = {
      open: async () => {
        throw new Error("Only http and https addresses open")
      },
    }
    render(
      <WebPageTab
        tabId="web:1"
        url="https://example.com/"
        host={host}
        active
        dispatch={() => {}}
        onNewWindow={() => {}}
      />,
    )

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Only http and https addresses open",
    )
  })

  it("tries a page the shell could not open again, from the button or the bar", async () => {
    const { host, opened } = fakeHost()
    const open = vi
      .fn<WebPageHost["open"]>()
      .mockRejectedValueOnce(new Error("No webview"))
      .mockRejectedValueOnce(new Error("No webview"))
      .mockImplementation(host.open)
    render(
      <WebPageTab
        tabId="web:1"
        url="https://example.com/"
        host={{ open }}
        active
        dispatch={() => {}}
        onNewWindow={() => {}}
      />,
    )
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", { name: "Try again" }))
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2))
    await screen.findByRole("alert")

    await user.type(screen.getByRole("textbox", { name: "Address" }), "{Enter}")
    await waitFor(() => expect(opened).toHaveLength(1))
    expect(screen.queryByRole("alert")).toBeNull()
  })
})
