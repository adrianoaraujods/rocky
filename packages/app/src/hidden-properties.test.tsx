import type {
  Client,
  Property,
  PropertyHiding,
  PropertyTypes,
  VaultRef,
} from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, expect, it } from "vitest"

import { PropertiesPanel } from "./properties-panel.tsx"
import { PropertyTypesProvider } from "./property-types.tsx"

const VAULT: VaultRef = { kind: "browser", name: "Vault" }

afterEach(cleanup)

type Hidden = Record<string, PropertyHiding>

/** A note open in a vault that hides `hidden`. */
async function show(
  before: Property[],
  hidden: Hidden = {},
  options: { readOnly?: boolean; writeError?: string } = {},
) {
  const vault = { hidden: { ...hidden }, saved: before, problem: "" }
  const moves: [string, string | undefined][] = []
  const client = {
    propertyTypes: async () =>
      Object.entries(vault.hidden).map(
        ([key, one]): PropertyTypes => ({ key, notes: 0, hidden: one }),
      ),
    async setPropertyHidden(key: string, one: PropertyHiding | null) {
      if (vault.problem) throw new Error(vault.problem)
      const { [key]: _, ...rest } = vault.hidden
      vault.hidden = one ? { ...rest, [key]: one } : rest
    },
  } as Partial<Client> as Client
  function Note({ writeError }: { writeError?: string }) {
    const [properties, setProperties] = useState(before)
    return (
      <PropertiesPanel
        onMove={(key, to) => moves.push([key, to])}
        read={{ properties, title: null, header: null, error: null }}
        readOnly={options.readOnly ?? false}
        writeError={writeError}
        onChange={(next) => {
          vault.saved = next
          setProperties(next)
        }}
      />
    )
  }
  const page = (writeError?: string) => (
    <PropertyTypesProvider client={client} vault={VAULT} revision={0}>
      <Note writeError={writeError} />
      <button type="button">Elsewhere</button>
    </PropertyTypesProvider>
  )
  const { rerender } = render(page())
  if (Object.keys(hidden).length > 0) await line()
  return { vault, moves, fail: (why?: string) => rerender(page(why)) }
}

const line = () => screen.findByRole("button", { name: /^\d+ hidden$/ })
const noLine = () =>
  expect(screen.queryByRole("button", { name: /hidden$/ })).toBeNull()
const options = (name: string) =>
  screen.getByRole("button", { name: `Options for ${name}` })
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
/** The properties that show. */
const keys = () =>
  [...document.querySelectorAll<HTMLElement>("[data-property]")]
    .filter((row) => !row.hidden)
    .map((row) => row.dataset.property)

async function pick(key: string, item: string) {
  const user = userEvent.setup()
  await user.click(options(key))
  await user.click(await screen.findByRole("menuitem", { name: item }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
}
const items = () =>
  screen.getAllByRole("menuitem").map((item) => item.textContent)

const NOTE: Property[] = [
  { key: "a", value: "1" },
  { key: "b", value: "2" },
  { key: "c", value: "3" },
]

it("hides a property from its menu, and shows it again from the line", async () => {
  const user = userEvent.setup()
  const { vault } = await show(NOTE)
  noLine()
  await pick("b", "Hide property")
  await waitFor(() => expect(keys()).toEqual(["a", "c"]))
  expect((await line()).textContent).toBe("1 hidden")
  await waitFor(() => expect(document.activeElement).toBe(options("c")))

  // The line works with the keyboard, and keeps its focus.
  const button = await line()
  button.focus()
  await user.keyboard("{Enter}")
  expect(keys()).toEqual(["a", "b", "c"])
  expect(button.getAttribute("aria-expanded")).toBe("true")
  expect(document.activeElement).toBe(button)
  await user.click(options("b"))
  expect(items()).toEqual(["Show property", "Remove"])
  await user.click(screen.getByRole("menuitem", { name: "Show property" }))
  await waitFor(noLine)
  expect(keys()).toEqual(["a", "b", "c"])
  expect(vault.hidden).toEqual({})
  expect(vault.saved).toBe(NOTE)
})

it("shows only the line when all are hidden, also in read mode", async () => {
  const hidden: Hidden = { a: "always", b: "always", c: "always" }
  await show(NOTE, hidden)
  expect(keys()).toEqual([])
  expect(screen.queryByRole("combobox")).toBeNull()
  await userEvent.click(await line())
  expect(keys()).toEqual(["a", "b", "c"])
  expect(field("New property name")).toBeTruthy()
  cleanup()

  await show(NOTE, hidden, { readOnly: true })
  expect(keys()).toEqual([])
  await userEvent.click(await line())
  expect(keys()).toEqual(["a", "b", "c"])
})

it("gives the focus to the line when the last property is hidden", async () => {
  await show([{ key: "a", value: "1" }])
  await pick("a", "Hide property")
  const button = await line()
  await waitFor(() => expect(document.activeElement).toBe(button))
  expect(keys()).toEqual([])
})

it("hides a property only while it is empty", async () => {
  const empty: Property[] = [
    { key: "none", value: null },
    { key: "text", value: "" },
    { key: "list", value: [] },
    { key: "no", value: false },
    { key: "zero", value: 0 },
    { key: "full", value: "x" },
  ]
  const all = Object.fromEntries(
    empty.map(({ key }) => [key, "empty" as const]),
  )
  const { vault } = await show(empty, all)
  expect(keys()).toEqual(["no", "zero", "full"])
  await userEvent.click(options("full"))
  expect(items()).toEqual(["Hide property", "Show empty property", "Remove"])
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Show empty property" }),
  )
  await waitFor(() => expect(vault.hidden.full).toBeUndefined())
})

it("keeps a property that is being edited until it is left", async () => {
  const user = userEvent.setup()
  await show(
    [
      { key: "a", value: "1" },
      { key: "b", value: null },
    ],
    { a: "empty", b: "empty" },
  )
  await user.clear(field("a"))
  await user.keyboard("{Enter}")
  expect(keys()).toEqual(["a"])
  // Its menu is not leaving it.
  await user.click(options("a"))
  await user.keyboard("{Escape}")
  await waitFor(() => expect(document.activeElement).toBe(options("a")))
  expect(keys()).toEqual(["a"])
  // It stays under a press elsewhere, which would else miss what it is on.
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" })
  await user.pointer({ keys: "[MouseLeft>]", target: elsewhere })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(keys()).toEqual(["a"])
  await user.pointer("[/MouseLeft]")
  await waitFor(() => expect(keys()).toEqual([]))
  expect((await line()).textContent).toBe("2 hidden")
})

it("keeps a new property until it has been left", async () => {
  const user = userEvent.setup()
  await show(NOTE, { a: "always", due: "empty" })
  await user.type(field("New property name"), "due{Enter}")
  expect(keys()).toEqual(["b", "c", "due"])
  await user.click(field("due"))
  await user.click(screen.getByRole("button", { name: "Elsewhere" }))
  await waitFor(() => expect(keys()).toEqual(["b", "c"]))
})

it("shows the hidden property whose name is typed for a new one", async () => {
  const user = userEvent.setup()
  await show(NOTE, { a: "always" })
  await user.type(field("New property name"), "a{Enter}")
  expect(screen.getByRole("alert").textContent).toContain("already has “a”")
  expect(keys()).toEqual(["a", "b", "c"])
})

it("shows a property whose edit could not be saved", async () => {
  const user = userEvent.setup()
  const { fail } = await show(
    [
      { key: "a", value: "1" },
      { key: "b", value: "2" },
    ],
    { a: "empty", b: "always" },
  )
  await user.clear(field("a"))
  await user.tab()
  await user.click(screen.getByRole("button", { name: "Elsewhere" }))
  await waitFor(() => expect(keys()).toEqual([]))
  fail("disk full")
  expect(keys()).toEqual(["a"])
  expect(screen.getByRole("alert").textContent).toContain("disk full")
  fail()
  expect(keys()).toEqual([])
})

it("says why a property could not be hidden", async () => {
  const { vault } = await show(NOTE)
  vault.problem = "disk full"
  await pick("a", "Hide property")
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The property could not be hidden: disk full",
  )
  expect(keys()).toEqual(["a", "b", "c"])
  vault.problem = ""
  await pick("a", "Hide property")
  await waitFor(() => expect(keys()).toEqual(["b", "c"]))
  expect(screen.queryByRole("alert")).toBeNull()
})

it("moves a property past the hidden ones", async () => {
  const user = userEvent.setup()
  const { moves } = await show(
    [...NOTE, { key: "d", value: "4" }, { key: "e", value: "5" }],
    { b: "always", d: "always" },
  )
  options("a").focus()
  await user.keyboard("{Alt>}{ArrowDown}{/Alt}")
  options("e").focus()
  await user.keyboard("{Alt>}{ArrowUp}{/Alt}")
  expect(moves).toEqual([
    ["a", "d"],
    ["e", "c"],
  ])
})
