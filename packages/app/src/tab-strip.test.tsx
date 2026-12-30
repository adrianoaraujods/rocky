import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useReducer } from "react"
import { afterEach, describe, expect, it } from "vitest"

import {
  layout,
  type LayoutState,
  newExtraToolTab,
  permanentToolTab,
  type SidebarEdge,
  type Tab,
} from "./layout.ts"
import { tabDetails } from "./tab-label.ts"
import { TabStrip } from "./tab-strip.tsx"

afterEach(cleanup)

const tools = [
  { id: "files", name: "Files", defaultEdge: "left" as const },
  { id: "search", name: "Search", defaultEdge: "left" as const },
]

function note(path: string): Tab {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.typ$/, "")
  return { id: path, content: { type: "note", note: { path, name, text: "" } } }
}

function Harness({ tabs, edge }: { tabs: Tab[]; edge?: SidebarEdge }) {
  const panel = { id: "strip", tabs, activeTabId: tabs[0].id }
  const [state, dispatch] = useReducer(layout, {
    main: { panels: edge ? [{ id: "main", tabs: [] }] : [panel] },
    sidebars: edge ? { [edge]: { panels: [panel], collapsed: false } } : {},
    focusedPanelId: "strip",
  } satisfies LayoutState)
  const shown = (edge ? state.sidebars[edge] : state.main)?.panels[0]
  if (!shown) return null
  return (
    <section data-focused="true" tabIndex={-1} aria-label="Panel">
      <TabStrip
        panel={shown}
        mainPanels={state.main.panels}
        edge={edge}
        label="Tabs"
        tools={tools}
        details={tabDetails(shown.tabs)}
        focused
        dispatch={dispatch}
        onPressTab={() => {}}
        onActivate={(panelId, tabId) =>
          dispatch({ type: "activateTab", panelId, tabId })
        }
      />
    </section>
  )
}

const three = [note("Ideas.typ"), note("Plan.typ"), note("Work.typ")]

function tab(name: string): HTMLElement {
  return screen.getByRole("tab", { name })
}

function names(): string[] {
  return screen.queryAllByRole("tab").map((one) => one.textContent ?? "")
}

function selected(): string | null {
  return screen.getByRole("tab", { selected: true }).textContent
}

function openMenu(name: string) {
  fireEvent.contextMenu(tab(name), { clientX: 20, clientY: 20 })
  return screen.findByRole("menu", { name: `${name} tab` })
}

describe("a tab strip from the keyboard", () => {
  it("is one tab stop, on the active tab", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} />)
    await user.tab()
    expect(document.activeElement).toBe(tab("Ideas"))
    await user.tab()
    // The close buttons are not on the way: Delete closes.
    expect(document.activeElement).toBe(document.body)
  })

  it("arrows, Home and End move the focus without changing the active tab", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} />)
    await user.tab()
    await user.keyboard("{ArrowRight}")
    expect(document.activeElement).toBe(tab("Plan"))
    expect(selected()).toBe("Ideas")
    await user.keyboard("{End}")
    expect(document.activeElement).toBe(tab("Work"))
    await user.keyboard("{ArrowRight}")
    expect(document.activeElement).toBe(tab("Ideas"))
    await user.keyboard("{ArrowLeft}")
    expect(document.activeElement).toBe(tab("Work"))
    await user.keyboard("{Home}{ArrowDown}")
    expect(document.activeElement).toBe(tab("Ideas"))

    await user.keyboard("{ArrowRight}{Enter}")
    expect(selected()).toBe("Plan")
  })

  it("comes back to the active tab once the focus leaves", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} />)
    await user.tab()
    await user.keyboard("{ArrowRight}")
    await user.tab()
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(tab("Ideas"))
  })

  it("a side sidebar's strip is vertical and uses the up and down arrows", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} edge="left" />)
    expect(screen.getByRole("tablist").getAttribute("aria-orientation")).toBe(
      "vertical",
    )
    await user.tab()
    await user.keyboard("{ArrowRight}")
    expect(document.activeElement).toBe(tab("Ideas"))
    await user.keyboard("{ArrowDown}")
    expect(document.activeElement).toBe(tab("Plan"))
    await user.keyboard("{Control>}{Shift>}{ArrowUp}{/Shift}{/Control}")
    expect(names()).toEqual(["Plan", "Ideas", "Work"])
  })

  it("Ctrl+Shift with an arrow moves the tab, which keeps the focus", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} />)
    await user.tab()
    await user.keyboard("{Control>}{Shift>}{ArrowRight}{/Shift}{/Control}")
    expect(names()).toEqual(["Plan", "Ideas", "Work"])
    expect(document.activeElement).toBe(tab("Ideas"))
    await user.keyboard(
      "{Control>}{Shift>}{ArrowRight}{ArrowRight}{/Shift}{/Control}",
    )
    expect(names()).toEqual(["Plan", "Work", "Ideas"])
  })

  it("Delete closes the tab and the focus goes to the one that shows", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} />)
    await user.tab()
    await user.keyboard("{Delete}")
    expect(names()).toEqual(["Plan", "Work"])
    expect(document.activeElement?.textContent).toBe(selected())
    await user.keyboard("{Delete}{Delete}")
    expect(names()).toEqual(["New tab"])
    expect(document.activeElement).toBe(tab("New tab"))
    // It is all that is left, so it stays.
    await user.keyboard("{Delete}")
    expect(document.activeElement).toBe(tab("New tab"))
  })
})

describe("a tab's menu", () => {
  it("moves the tab, and cannot move it past the ends", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} />)
    await openMenu("Ideas")
    expect(
      screen
        .getByRole("menuitem", { name: "Move left" })
        .getAttribute("aria-disabled"),
    ).toBe("true")
    await user.click(screen.getByRole("menuitem", { name: "Move right" }))
    expect(names()).toEqual(["Plan", "Ideas", "Work"])
    expect(screen.queryByRole("menu")).toBeNull()
  })

  it("opens with Shift+F10 and gives the focus back", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} />)
    await user.tab()
    await user.keyboard("{Shift>}{F10}{/Shift}")
    const menu = await screen.findByRole("menu", { name: "Ideas tab" })
    await expect.poll(() => menu.contains(document.activeElement)).toBe(true)
    await user.keyboard("{Escape}")
    await expect.poll(() => document.activeElement).toBe(tab("Ideas"))
  })

  it("closes the tab, and the focus goes to the one that shows", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={three} />)
    await openMenu("Ideas")
    await user.click(screen.getByRole("menuitem", { name: "Close" }))
    expect(names()).toEqual(["Plan", "Work"])
    await expect
      .poll(() => document.activeElement?.textContent)
      .toBe(selected())
  })

  it("moves up and down in the ribbon, and never closes a permanent tool", async () => {
    render(
      <Harness
        tabs={[permanentToolTab("files"), permanentToolTab("search")]}
        edge="left"
      />,
    )
    await openMenu("Files")
    expect(
      screen
        .getAllByRole("menuitem")
        .map((item) => item.firstChild?.textContent),
    ).toEqual(["Move up", "Move down"])
  })
})

function middle(name: string) {
  fireEvent(tab(name), new MouseEvent("auxclick", { bubbles: true, button: 1 }))
}

describe("closing with the pointer", () => {
  it("a middle click closes a tab, but not a permanent tool", () => {
    render(<Harness tabs={[permanentToolTab("files"), ...three]} />)
    middle("Plan")
    middle("Files")
    expect(names()).toEqual(["Files", "Ideas", "Work"])
  })

  it("a permanent tool has no close button; an extra one does", () => {
    render(
      <Harness tabs={[permanentToolTab("files"), newExtraToolTab("search")]} />,
    )
    expect(screen.queryByRole("button", { name: "Close Files" })).toBeNull()
    expect(screen.getByRole("button", { name: "Close Search" })).toBeTruthy()
  })
})

it("a strip whose tabs fit has no buttons but theirs", () => {
  render(<Harness tabs={three} />)
  expect(screen.getAllByRole("button").map((button) => button.title)).toEqual([
    "Close Ideas",
    "Close Plan",
    "Close Work",
  ])
})

describe("telling tabs apart", () => {
  it("files with one name also show their folder", () => {
    render(<Harness tabs={[note("Work/Ideas.typ"), note("Home/Ideas.typ")]} />)
    expect(tab("Ideas Work")).toBeTruthy()
    expect(tab("Ideas Home")).toBeTruthy()
  })

  it("an extra tool shows what it is set to, as its description", () => {
    const search = newExtraToolTab("search", {
      type: "tool",
      toolId: "search",
      permanent: false,
      query: "milestone",
    })
    render(<Harness tabs={[search]} edge="left" />)
    expect(tab("Search").textContent).toBe("Search milestone")
    expect(screen.getByRole("tab", { description: /milestone/ })).toBeTruthy()
  })

  it("a tooltip gives the whole path", async () => {
    const user = userEvent.setup()
    render(<Harness tabs={[note("Work/Projects/Ideas.typ")]} />)
    await user.hover(tab("Ideas"))
    const tip = await screen.findByRole("tooltip", undefined, { timeout: 2000 })
    expect(tip.textContent).toContain("Work/Projects/Ideas.typ")
  })

  it("beside a web page, which would cover a tooltip, the browser shows it", () => {
    render(
      <Harness
        tabs={[
          {
            id: "web:1",
            content: { type: "web-page", url: "https://typst.app/docs" },
          },
        ]}
      />,
    )
    expect(tab("typst.app").title).toBe("typst.app\nhttps://typst.app/docs")
  })
})

describe("what a tab says of the content", () => {
  it("the active tab controls it, and the marker says whether it has the app's focus", () => {
    render(<Harness tabs={three} />)
    expect(tab("Ideas").id).toBe("panel-tab-strip")
    expect(tab("Ideas").getAttribute("aria-controls")).toBe(
      "panel-content-strip",
    )
    expect(tab("Plan").hasAttribute("aria-controls")).toBe(false)
    expect(document.querySelector('[data-tab-marker="focused"]')).toBeTruthy()
  })
})
