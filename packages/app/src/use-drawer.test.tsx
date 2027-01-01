import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useRef, useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useDrawer } from "./use-drawer.ts"

const WIDTH = 300

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  // jsdom has no layout: the drawer is 300px wide.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(WIDTH)
  // The keyboard state is shared: each test starts from a pointer.
  fireEvent.pointerDown(document.body)
})
afterEach(async () => {
  cleanup()
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers()
  vi.useRealTimers()
  // A drawer that closed takes a step back of its own a moment later. Going
  // back in the next test while it is under way would be lost.
  await vi.waitUntil(() => window.history.state?.rockyOverlay !== true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Harness({ initial = false }: { initial?: boolean }) {
  const [open, setOpen] = useState(initial)
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const scrim = useRef<HTMLButtonElement>(null)
  const shows = useDrawer({
    edge: "left",
    active: true,
    open,
    swipeOpens: !open,
    onOpen: () => setOpen(true),
    onClose: () => setOpen(false),
    root,
    panel,
    scrim,
  })
  return (
    <div data-shell>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <p>Note</p>
      <div ref={root} hidden={!shows} inert={!open} data-testid="root">
        <button ref={scrim} type="button" onClick={() => setOpen(false)}>
          Scrim
        </button>
        <div ref={panel} tabIndex={-1} data-testid="panel">
          <button type="button">First</button>
          <button type="button">Last</button>
          <button type="button" disabled tabIndex={0}>
            Disabled
          </button>
        </div>
      </div>
    </div>
  )
}

function WithToast({ leaving }: { leaving: boolean }) {
  return (
    <>
      <ol data-sonner-toaster>
        <li data-removed={leaving}>
          <button type="button">Toast</button>
        </li>
      </ol>
      <Harness initial />
    </>
  )
}

const root = () => screen.getByTestId("root")
const panel = () => screen.getByTestId("panel")
const isOpen = () => !root().hidden && !root().hasAttribute("inert")

type Kind = "touchStart" | "touchMove" | "touchEnd" | "touchCancel"

/** Sends one touch at a moment; true when the app kept it from scrolling. */
function touch(on: Element, kind: Kind, x: number, at: number, y = 400) {
  const point = { identifier: 1, clientX: x, clientY: y, target: on }
  const lifted = kind === "touchEnd" || kind === "touchCancel"
  const event = createEvent[kind](on, {
    touches: lifted ? [] : [point],
    changedTouches: [point],
    cancelable: true,
  })
  Object.defineProperty(event, "timeStamp", { value: at })
  fireEvent(on, event)
  return event.defaultPrevented
}

const settled = () => act(() => vi.advanceTimersByTime(300))

describe("a swipe from the edge", () => {
  it("moves the drawer with the finger, one to one", () => {
    render(<Harness />)
    const note = screen.getByText("Note")
    touch(note, "touchStart", 10, 0)
    expect(root().hidden).toBe(true)
    expect(touch(note, "touchMove", 20, 16)).toBe(true)
    expect(root().hidden).toBe(false)
    touch(note, "touchMove", 170, 32)
    // 150 of 300 pixels since it took hold.
    expect(panel().style.transform).toMatch("translate3d(-50%,")
    touch(note, "touchMove", 95, 48)
    expect(panel().style.transform).toMatch("translate3d(-75%,")
    // Not open yet: the note behind keeps the focus.
    expect(root().hasAttribute("inert")).toBe(true)
  })

  it("opens on a flick that went a short way", () => {
    render(<Harness />)
    const note = screen.getByText("Note")
    touch(note, "touchStart", 10, 0)
    touch(note, "touchMove", 20, 16)
    touch(note, "touchMove", 60, 32)
    touch(note, "touchEnd", 60, 36)
    expect(isOpen()).toBe(true)
    settled()
    expect(panel().style.transform).toBe("none")
  })

  it("goes back when let go slowly before half way", () => {
    render(<Harness />)
    const note = screen.getByText("Note")
    touch(note, "touchStart", 10, 0)
    touch(note, "touchMove", 20, 16)
    touch(note, "touchMove", 120, 200)
    touch(note, "touchEnd", 120, 600)
    settled()
    expect(root().hidden).toBe(true)
  })

  it("leaves scrolling, taps, long presses and the middle alone", () => {
    render(<Harness />)
    const note = screen.getByText("Note")
    for (const [from, to, y, at] of [
      [10, 20, 440, 16], // a scroll
      [200, 260, 400, 16], // not from the edge
      [10, 60, 400, 500], // a long press
    ] as const) {
      touch(note, "touchStart", from, 0)
      expect(touch(note, "touchMove", to, at, y)).toBe(false)
      touch(note, "touchEnd", to, at + 10, y)
      expect(root().hidden).toBe(true)
    }
  })
})

describe("an open drawer", () => {
  it("is swiped shut, and can be caught on its way out", () => {
    render(<Harness initial />)
    settled()
    const first = screen.getByText("First")
    touch(first, "touchStart", 250, 0)
    touch(first, "touchMove", 240, 16)
    touch(first, "touchMove", 200, 32)
    touch(first, "touchEnd", 200, 36)
    expect(root().hasAttribute("inert")).toBe(true)
    expect(root().hidden).toBe(false)

    // jsdom does not run transitions: say where it is half way.
    vi.stubGlobal(
      "DOMMatrix",
      class {
        m41 = -150
        m42 = 0
      },
    )
    vi.spyOn(panel(), "getBoundingClientRect").mockReturnValue(
      new DOMRect(-150, 0, WIDTH, 800),
    )
    touch(document.querySelector("p")!, "touchStart", 100, 60)
    expect(panel().style.transform).toMatch("translate3d(-50%,")
    touch(document.querySelector("p")!, "touchMove", 110, 76)
    touch(document.querySelector("p")!, "touchMove", 170, 92)
    expect(panel().style.transform).toMatch("translate3d(-30%,")
    touch(document.querySelector("p")!, "touchEnd", 170, 96)
    settled()
    expect(isOpen()).toBe(true)
  })

  it("takes the focus, keeps it, and gives it back", async () => {
    vi.useRealTimers()
    const user = userEvent.setup()
    render(<Harness />)
    const opener = screen.getByRole("button", { name: "Open" })
    await user.click(opener)
    expect(document.activeElement).toBe(panel())
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByText("Last"))
    await user.tab()
    expect(document.activeElement).toBe(screen.getByText("Scrim"))
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(screen.getByText("Last"))
    await user.keyboard("{Escape}")
    expect(root().hidden).toBe(true)
    expect(document.activeElement).toBe(opener)
  })

  it("goes to the toasts with Tab, but not to one that is leaving", async () => {
    vi.useRealTimers()
    const user = userEvent.setup()
    const { rerender } = render(<WithToast leaving={false} />)
    act(() => screen.getByText("Last").focus())
    await user.tab()
    expect(document.activeElement).toBe(screen.getByText("Toast"))

    rerender(<WithToast leaving />)
    act(() => screen.getByText("Last").focus())
    await user.tab()
    expect(document.activeElement).toBe(screen.getByText("Scrim"))
  })

  it("takes the focus back when what had it is gone", async () => {
    vi.useRealTimers()
    const user = userEvent.setup()
    render(<Harness initial />)
    act(() => (document.activeElement as HTMLElement).blur())
    await user.tab()
    expect(document.activeElement).toBe(screen.getByText("Scrim"))
  })

  it("closes on Back", async () => {
    vi.useRealTimers()
    render(<Harness initial />)
    act(() => window.history.back())
    await vi.waitFor(() => expect(root().hasAttribute("inert")).toBe(true))
  })
})

describe("motion", () => {
  it("follows a pointer, for at most 250ms", () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole("button", { name: "Open" }))
    expect(panel().style.transition).toContain("transform 250ms")
    settled()
    expect(panel().style.transition).toBe("none")
  })

  it("does not happen for the keyboard", () => {
    render(<Harness />)
    fireEvent.keyDown(document.body, { key: "Enter" })
    fireEvent.click(screen.getByRole("button", { name: "Open" }))
    expect(panel().style.transition).toBe("none")
    expect(panel().style.transform).toBe("none")
  })

  it("is only a fade with reduced motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
    }))
    render(<Harness />)
    fireEvent.click(screen.getByRole("button", { name: "Open" }))
    expect(panel().style.transition).toContain("opacity 120ms")
    expect(panel().style.transition).not.toContain("transform")
    expect(panel().style.transform).toBe("none")
  })
})
