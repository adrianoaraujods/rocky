import type {
  Client,
  Property,
  PropertyType,
  PropertyTypes,
  VaultRef,
} from "@rocky/client"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, expect, it } from "vitest"

import { PropertiesPanel } from "./properties-panel.tsx"
import { PropertyTypesProvider } from "./property-types.tsx"

const VAULT: VaultRef = { kind: "browser", name: "Vault" }

afterEach(cleanup)

/** Notes open side by side in a vault that says `known` of its keys. */
async function show(notes: Property[][], known: PropertyTypes[] = []) {
  const saved = [...notes]
  let types = known
  let problem: string | undefined
  const client = {
    propertyTypes: async () => types,
    async setPropertyType(key: string, type: PropertyType | null) {
      if (problem) throw new Error(problem)
      const old = types.find((one) => one.key === key) ?? { key, notes: 1 }
      const { chosen: _, ...rest } = old
      types = [
        ...types.filter((one) => one !== old),
        type ? { ...rest, chosen: type } : rest,
      ]
    },
  } as Partial<Client> as Client
  function Note({ at }: { at: number }) {
    const [properties, setProperties] = useState(notes[at] ?? [])
    return (
      <PropertiesPanel
        onMove={() => {}}
        read={{ properties, title: null, header: null, error: null }}
        readOnly={false}
        onChange={(next) => {
          saved[at] = next
          setProperties(next)
        }}
      />
    )
  }
  render(
    <PropertyTypesProvider client={client} vault={VAULT} revision={0}>
      {notes.map((_note, at) => (
        // oxlint-disable-next-line react/no-array-index-key
        <Note key={at} at={at} />
      ))}
    </PropertyTypesProvider>,
  )
  await waitFor(() => expect(screen.getAllByRole("region")).toBeTruthy())
  return {
    saved,
    fail: (why?: string) => {
      problem = why
    },
  }
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
const options = (name: string) =>
  screen.getByRole("button", { name: `Options for ${name}` })
const calendar = (name: string) =>
  screen.queryByRole("button", { name: `Pick a date for ${name}` })
const types = () => screen.getAllByRole("menuitemradio")
const checked = () =>
  types()
    .filter((item) => item.getAttribute("aria-checked") === "true")
    .map((item) => item.textContent)

async function choose(key: string, type: string) {
  const user = userEvent.setup()
  await user.click(options(key))
  await user.click(await screen.findByRole("menuitemradio", { name: type }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
}

it("offers the types with the one in effect, by click and by right click", async () => {
  const user = userEvent.setup()
  await show(
    [
      [
        { key: "people", value: "Ana" },
        { key: "tags", value: ["a"] },
      ],
    ],
    [{ key: "people", notes: 3, used: "list" }],
  )
  await screen.findByLabelText("List")
  await user.click(options("people"))
  expect(types().map((item) => item.textContent)).toEqual([
    "Automatic (List)",
    "Checkbox",
    "Date",
    "Date & time",
    "List",
    "Number",
    "Text",
  ])
  expect(checked()).toEqual(["Automatic (List)"])
  await user.keyboard("{Escape}")
  await waitFor(() => expect(document.activeElement).toBe(options("people")))

  fireEvent.contextMenu(options("tags"))
  expect(checked()).toEqual(["Automatic (Reserved)"])
  for (const item of types().slice(1))
    expect(item.getAttribute("aria-disabled")).toBe("true")
})

it("changes the field in every open note and writes in none", async () => {
  const notes: Property[][] = [
    [{ key: "due", value: "2026-12-30" }],
    [{ key: "due", value: "soon" }],
  ]
  const { saved } = await show(notes, [{ key: "due", notes: 2, used: "text" }])
  await waitFor(() => expect(calendar("due")).toBeNull())
  const [first] = screen.getAllByRole("region")
  if (!first) throw new Error("no panel")
  const user = userEvent.setup()
  await user.click(
    within(first).getByRole("button", { name: "Options for due" }),
  )
  await user.click(await screen.findByRole("menuitemradio", { name: "Date" }))

  await waitFor(() => expect(screen.getAllByLabelText("Date")).toHaveLength(2))
  // Only the date has the calendar; the other says why it has none.
  expect(calendar("due")).toBeTruthy()
  const other = screen.getAllByLabelText<HTMLInputElement>("due")[1]
  const why = other?.getAttribute("aria-describedby") ?? ""
  expect(document.getElementById(why)?.textContent).toBe(
    "This property is a date, but this note has “soon” in it.",
  )
  expect(saved).toEqual(notes)
})

it("keeps a date in a text property text when it is edited", async () => {
  const user = userEvent.setup()
  const { saved } = await show([
    [
      { key: "code", value: "2026-12-30" },
      { key: "n", value: 5 },
    ],
  ])
  expect(calendar("code")).toBeTruthy()
  await choose("code", "Text")
  await choose("n", "Text")
  await waitFor(() => expect(calendar("code")).toBeNull())
  await user.clear(field("code"))
  await user.type(field("code"), "2026-12-31{Enter}")
  expect(calendar("code")).toBeNull()
  await user.type(field("n"), "0{Enter}")
  expect(saved[0]).toEqual([
    { key: "code", value: "2026-12-31" },
    { key: "n", value: "50" },
  ])
})

it("edits what does not fit as text, and takes what does", async () => {
  const user = userEvent.setup()
  const { saved } = await show(
    [
      [
        { key: "done", value: "maybe" },
        { key: "people", value: "Rome, Italy" },
        { key: "rating", value: ["a", "b"] },
      ],
    ],
    [
      { key: "done", notes: 4, used: "checkbox" },
      { key: "people", notes: 4, used: "list" },
      { key: "rating", notes: 4, used: "number" },
    ],
  )
  await waitFor(() =>
    expect(field("done").getAttribute("aria-describedby")).toBeTruthy(),
  )
  await user.type(field("people"), ", Ana{Enter}")
  await user.type(field("rating"), ", c{Enter}")
  expect(saved[0]?.slice(1)).toEqual([
    { key: "people", value: ["Rome, Italy", "Ana"] },
    { key: "rating", value: ["a", "b", "c"] },
  ])
  await user.clear(field("rating"))
  await user.type(field("rating"), "7{Enter}")
  await user.clear(field("done"))
  await user.type(field("done"), "true{Enter}")
  expect(saved[0]?.[0]).toEqual({ key: "done", value: true })
  expect(saved[0]?.[2]).toEqual({ key: "rating", value: 7 })
  await user.click(screen.getByRole("checkbox", { name: "done" }))
  expect(saved[0]?.[0]).toEqual({ key: "done", value: false })
})

it("gives a new property with a known key its field at once", async () => {
  const user = userEvent.setup()
  const { saved } = await show(
    [[]],
    [
      { key: "done", notes: 1, used: "checkbox" },
      { key: "due", notes: 0, obsidian: "date" },
      { key: "people", notes: 2, used: "list" },
      { key: "code", notes: 2, used: "text" },
    ],
  )
  const name = field("New property name")
  const value = () => field("New property value")
  expect(calendar("the new property")).toBeNull()
  await user.type(name, "due")
  expect(calendar("due")).toBeTruthy()
  await user.clear(name)
  await user.type(name, "done")
  expect(value().type).toBe("checkbox")
  await user.click(value())
  await user.click(screen.getByRole("button", { name: "Add property" }))
  await user.type(name, "people")
  await user.type(value(), "Ana, Bo{Enter}")
  await user.type(name, "code")
  await user.type(value(), "5{Enter}")
  expect(saved[0]).toEqual([
    { key: "done", value: true },
    { key: "people", value: ["Ana", "Bo"] },
    { key: "code", value: "5" },
  ])
})

it("leaves out the time of a date that was chosen to have none", async () => {
  const user = userEvent.setup()
  await show([
    [
      { key: "due", value: "2026-12-30" },
      { key: "at", value: "2026-12-30T14:30" },
    ],
  ])
  await choose("due", "Date")
  await choose("at", "Date")
  await waitFor(() => expect(calendar("at")).toBeNull())
  await user.click(calendar("due") ?? options("due"))
  await screen.findByRole("dialog")
  expect(screen.queryByLabelText("Time")).toBeNull()
})

it("says why a type could not be kept, until one is", async () => {
  const { fail } = await show([[{ key: "due", value: "soon" }]])
  fail("disk full")
  await choose("due", "Number")
  expect((await screen.findByRole("alert")).textContent).toContain("disk full")
  expect(screen.getByLabelText("Text")).toBeTruthy()
  fail()
  await choose("due", "Number")
  await screen.findByLabelText("Number")
  expect(screen.queryByRole("alert")).toBeNull()
})

it("removes the property from this note only", async () => {
  const user = userEvent.setup()
  const { saved } = await show([
    [
      { key: "a", value: "1" },
      { key: "b", value: "2" },
    ],
    [{ key: "a", value: "1" }],
  ])
  const [first] = screen.getAllByRole("button", { name: "Options for a" })
  if (first) await user.click(first)
  await user.click(await screen.findByRole("menuitem", { name: "Remove" }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  expect(saved).toEqual([
    [{ key: "b", value: "2" }],
    [{ key: "a", value: "1" }],
  ])
  expect(document.activeElement).toBe(field("b"))
})
