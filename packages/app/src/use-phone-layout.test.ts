import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import { initialLayout, layout, type LayoutState } from "./layout.ts"
import { usePhoneLayout } from "./use-phone-layout.ts"

afterEach(cleanup)

const note = (name: string) => ({ path: `${name}.typ`, name, text: "" })

/** Two main panels, the second focused, and tools on the left. */
function twoPanels(): LayoutState {
  const start = initialLayout([{ id: "files", defaultEdge: "left" }])
  const one = layout(start, { type: "openNote", note: note("A") })
  const split = layout(one, { type: "splitPanel" })
  return layout(split, { type: "openNote", note: note("B"), keep: true })
}

const show = (state: LayoutState, narrow = true) =>
  renderHook((props) => usePhoneLayout(props.state, props.narrow), {
    initialProps: { state, narrow },
  })

describe("what a phone shows", () => {
  it("is the main panel last focused, while a sidebar's has the focus", () => {
    const state = layout(twoPanels(), {
      type: "openNote",
      note: note("C"),
    })
    const [, second] = state.main.panels
    const view = show(state)
    const moved = layout(state, {
      type: "moveTabToEdge",
      tabId: "C.typ",
      edge: "right",
    })
    expect(moved.focusedPanelId).not.toBe(second.id)
    view.rerender({ state: moved, narrow: true })
    expect(view.result.current.shownPanelId).toBe(second.id)
  })

  it("closes on widening, and does not open again on narrowing", () => {
    const state = twoPanels()
    const view = show(state)
    act(() => view.result.current.openDrawer("left"))
    expect(view.result.current).toMatchObject({ drawer: "left", covered: true })
    view.rerender({ state, narrow: false })
    expect(view.result.current.covered).toBe(false)
    view.rerender({ state, narrow: true })
    expect(view.result.current.drawer).toBeUndefined()
  })

  it("closes a drawer whose last tab left, and waits for one on its way", () => {
    const state = twoPanels()
    const view = show(state)
    act(() => view.result.current.openDrawer("right", true))
    expect(view.result.current.covered).toBe(false)
    const right = layout(state, {
      type: "moveTabToEdge",
      tabId: "B.typ",
      edge: "right",
    })
    view.rerender({ state: right, narrow: true })
    expect(view.result.current).toMatchObject({ drawer: "right", still: true })
    const closed = layout(right, { type: "closeTab", tabId: "B.typ" })
    view.rerender({ state: closed, narrow: true })
    expect(view.result.current.covered).toBe(false)
    view.rerender({ state: right, narrow: true })
    expect(view.result.current.drawer).toBeUndefined()
  })
})
