import { cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"

import { initialLayout, layout, type LayoutState } from "./layout.ts"
import { useOpenPath } from "./use-open-path.ts"

afterEach(cleanup)

const tools = [{ id: "files", defaultEdge: "left" as const }]
const note = (path: string) => ({ path, name: path, text: "" })

function twoNotes(): LayoutState {
  const first = layout(initialLayout(tools), {
    type: "openNote",
    note: note("A.typ"),
  })
  return layout(layout(first, { type: "splitPanel" }), {
    type: "openNote",
    note: note("B.typ"),
  })
}

it("stays on the file last focused while a tool has the focus", () => {
  const state = twoNotes()
  const [first] = state.main.panels
  const sidebar = state.sidebars.left?.panels[0]
  const { result, rerender } = renderHook(
    (at: LayoutState) => useOpenPath(at),
    {
      initialProps: state,
    },
  )
  expect(result.current).toBe("B.typ")

  const onA = layout(state, { type: "focusPanel", panelId: first.id })
  rerender(onA)
  expect(result.current).toBe("A.typ")

  rerender(
    layout(onA, { type: "focusPanel", panelId: sidebar?.id ?? "missing" }),
  )
  expect(result.current).toBe("A.typ")
})

it("is nothing while no file is open", () => {
  const { result } = renderHook(() => useOpenPath(initialLayout(tools)))
  expect(result.current).toBeUndefined()
})
