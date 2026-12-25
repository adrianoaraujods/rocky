import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import type { Panel, SidebarEdge, Tab } from "./layout.ts"
import { PhoneBar, TabSheet } from "./phone-bar.tsx"

afterEach(cleanup)

const note = (name: string): Tab => ({
  id: `${name}.typ`,
  content: { type: "note", note: { path: `${name}.typ`, name, text: "" } },
})
const panels: Panel[] = [
  { id: "a", tabs: [note("One"), note("Two")], activeTabId: "Two.typ" },
  { id: "b", tabs: [note("Three")], activeTabId: "Three.typ" },
]

it("has a button for each sidebar there is", async () => {
  const user = userEvent.setup()
  const onOpenDrawer = vi.fn<(edge: SidebarEdge) => void>()
  render(
    <PhoneBar
      edges={["left", "bottom"]}
      drawer={undefined}
      panels={panels}
      shownPanelId="a"
      tools={[]}
      switcherOpen={false}
      onOpenDrawer={onOpenDrawer}
      onOpenSwitcher={() => {}}
    />,
  )
  expect(
    screen.getAllByRole("button").map((one) => one.getAttribute("aria-label")),
  ).toEqual(["Open sidebar", "Switch tab: Two, 3 open", "Open bottom sidebar"])
  await user.click(screen.getByRole("button", { name: "Open bottom sidebar" }))
  expect(onOpenDrawer).toHaveBeenCalledWith("bottom")
})

it("lists every tab by panel, marks the one shown, picks and closes", async () => {
  const user = userEvent.setup()
  const onPick = vi.fn<(panelId: string, tabId: string) => void>()
  const onCloseTab = vi.fn<(tabId: string) => void>()
  render(
    <TabSheet
      open
      panels={panels}
      shownPanelId="a"
      tools={[]}
      onPick={onPick}
      onCloseTab={onCloseTab}
      onClose={() => {}}
    />,
  )
  const sheet = within(screen.getByRole("dialog", { name: "Open tabs" }))
  expect(
    sheet.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual(["One", "Two", "Three"])
  expect(
    sheet
      .getAllByRole("button")
      .filter((one) => one.getAttribute("aria-current") === "true")
      .map((one) => one.textContent),
  ).toEqual(["Two"])
  await user.click(sheet.getByRole("button", { name: "Three" }))
  expect(onPick).toHaveBeenCalledWith("b", "Three.typ")
  await user.click(sheet.getByRole("button", { name: "Close One" }))
  expect(onCloseTab).toHaveBeenCalledWith("One.typ")
  // The button goes with its tab; the focus does not fall out of the sheet.
  expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy()
})
