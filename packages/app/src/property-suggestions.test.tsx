import type { Client, Property, PropertyUse, VaultRef } from "@rocky/client"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, expect, it } from "vitest"

import { PropertiesPanel } from "./properties-panel.tsx"
import { PropertyUsesProvider } from "./property-suggestions.tsx"

afterEach(cleanup)

const use = (key: string, ...values: string[]): PropertyUse => ({
  key,
  notes: 1,
  values: values.map((value) => ({ value, notes: 1 })),
})

const VAULT: VaultRef = { kind: "browser", name: "Test" }

/** A note in a vault with `uses`, and what its properties were saved as. */
function open(
  initial: Property[],
  uses: PropertyUse[] | Promise<PropertyUse[]>,
) {
  const saved: Property[][] = []
  let known = uses
  const client = {
    listProperties: async () => known,
  } as unknown as Client
  function Note({ revision }: { revision: number }) {
    const [properties, setProperties] = useState(initial)
    return (
      <PropertyUsesProvider client={client} vault={VAULT} revision={revision}>
        <PropertiesPanel
          onMove={() => {}}
          read={{ properties, title: null, header: null, error: null }}
          readOnly={false}
          onChange={(next) => {
            saved.push(next)
            setProperties(next)
          }}
        />
      </PropertyUsesProvider>
    )
  }
  const { rerender } = render(<Note revision={0} />)
  return {
    saved,
    change(next: PropertyUse[]) {
      known = next
      rerender(<Note revision={1} />)
    },
  }
}

const field = (name: string) =>
  screen.getByRole<HTMLInputElement>("combobox", { name })
const offered = () =>
  screen.queryAllByRole("option").map((option) => option.textContent)
const offers = (...items: string[]) =>
  waitFor(() => expect(offered()).toEqual(items))

it("suggests keys: those that start with what is typed, then those with it in them", async () => {
  const user = userEvent.setup()
  open(
    [{ key: "status", value: "a" }],
    [use("Mood"), use("status"), use("room"), use("Roof"), use("tags")],
  )
  await user.click(field("New property name"))
  await offers(
    "Mood",
    "room",
    "Roof",
    "tags",
    // Reserved, which no note has.
    "title",
    "aliases",
    "icon",
    "cssclasses",
    "parents",
  )
  await user.keyboard("ro")
  await offers("room", "Roof")
  await user.keyboard("{Backspace}{Backspace}oo")
  await offers("Mood", "room", "Roof")

  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}")
  expect(field("New property name").value).toBe("Roof")
  await offers()
})

it("suggests the reserved keys until the notes are read", async () => {
  const user = userEvent.setup()
  let read: ((uses: PropertyUse[]) => void) | undefined
  const uses = new Promise<PropertyUse[]>((resolve) => {
    read = resolve
  })
  open([{ key: "title", value: "a" }], uses)
  await user.tab()
  await user.click(field("New property name"))
  const reserved = ["aliases", "tags", "icon", "cssclasses", "parents"]
  await offers(...reserved)
  await act(async () => read?.([use("mood")]))
  await offers("mood", ...reserved)
  expect(document.activeElement).toBe(field("New property name"))
})

it("suggests a key's values from when its field has the focus, and as others are saved", async () => {
  const user = userEvent.setup()
  const { saved, change } = open(
    [{ key: "status", value: "draft" }],
    [
      use("status", "done", "draft", "[[Rome]]", "2026-12-30"),
      use("mood", "x"),
    ],
  )
  // Past its icon.
  await user.tab()
  await user.tab()
  expect(document.activeElement).toBe(field("status"))
  await offers("done")
  change([use("status", "done", "draft", "late")])
  await offers("done", "late")

  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")
  expect(saved).toEqual([[{ key: "status", value: "late" }]])
  await offers()
})

it("keeps what was typed on Enter without a choice, and Tab takes the choice", async () => {
  const user = userEvent.setup()
  const { saved } = open(
    [{ key: "status", value: "a" }],
    [use("status", "done", "undone")],
  )
  await user.clear(field("status"))
  await user.type(field("status"), "DO")
  await offers("done", "undone")
  // Under the pointer is not chosen.
  await user.hover(screen.getByRole("option", { name: "done" }))
  await user.keyboard("{Enter}")
  expect(saved).toEqual([[{ key: "status", value: "DO" }]])
  await offers()

  await user.keyboard("{Backspace}")
  await offers("done", "undone")
  await user.keyboard("{ArrowDown}{Tab}")
  expect(saved.slice(1)).toEqual([[{ key: "status", value: "done" }]])
  expect(document.activeElement).not.toBe(field("status"))
  await offers()
})

it("puts the suggestions away with the first Escape, and what was typed with the next", async () => {
  const user = userEvent.setup()
  const { saved } = open(
    [{ key: "status", value: "a" }],
    [use("status", "abc", "b")],
  )
  await user.type(field("status"), "b")
  await offers("abc")
  await user.keyboard("{Escape}")
  await offers()
  expect(field("status").value).toBe("ab")
  await user.keyboard("{Escape}")
  expect(field("status").value).toBe("a")
  await offers()
  expect(saved).toEqual([])
})

it("completes each item of a list by itself, without those it has", async () => {
  const user = userEvent.setup()
  const { saved } = open(
    [{ key: "places", value: ["Oslo", "Bern"] }],
    [use("places", "Oslo", "Rome, Italy", "New York", "Bern", "Bergen")],
  )
  const places = field("places")
  await user.click(places)
  await offers("Rome, Italy", "New York", "Bergen")
  await user.keyboard("{ArrowDown}{Enter}")
  expect(places.value).toBe("Oslo, Bern, Rome, Italy")
  const list = ["Oslo", "Bern", "Rome, Italy"]
  expect(saved.at(-1)).toEqual([{ key: "places", value: list }])

  // An item with others after it.
  await user.type(places, "o, New ", {
    initialSelectionStart: 4,
    initialSelectionEnd: 4,
  })
  await offers("New York")
  await user.keyboard("{ArrowDown}{Enter}")
  expect(places.value).toBe("Osloo, New York, Bern, Rome, Italy")
  expect(places.selectionStart).toBe("Osloo, New York".length)
  await user.keyboard(",")
  await offers("Oslo", "Bergen")
  await user.keyboard("{ArrowDown}{Enter}")
  expect(saved.at(-1)).toEqual([
    {
      key: "places",
      value: ["Osloo", "New York", "Oslo", "Bern", "Rome, Italy"],
    },
  ])
})

it("suggests the values of a new property's key, with the items of a reserved list", async () => {
  const user = userEvent.setup()
  const { saved } = open([], [use("tags", "work", "home"), use("rating", "5")])
  await user.type(field("New property name"), "tags")
  await user.click(field("New property value"))
  await offers("work", "home")
  await user.keyboard("{ArrowDown}{Enter}, h")
  await offers("home")
  await user.keyboard("{ArrowDown}{Enter}{Enter}")
  expect(saved).toEqual([[{ key: "tags", value: ["work", "home"] }]])

  await user.type(field("New property name"), "rating{Tab}")
  await offers("5")
  await user.keyboard("{ArrowDown}{Enter}{Enter}")
  expect(saved.at(-1)?.at(-1)).toEqual({ key: "rating", value: 5 })
  // The app moves the focus on, which opens nothing.
  expect(document.activeElement).toBe(field("New property name"))
  expect(offered()).toEqual([])
})

it("leaves links, dates and `parents` to what they are chosen with", async () => {
  const user = userEvent.setup()
  open(
    [
      { key: "up", value: "[[Rome]]" },
      { key: "due", value: "2026-12-30" },
      { key: "parents", value: ["Work"] },
    ],
    [use("up", "x"), use("due", "soon"), use("parents", "Home")],
  )
  for (const name of ["up", "due"]) {
    await user.click(field(name))
    await act(async () => {})
    expect(offered()).toEqual([])
  }
  expect(screen.getByRole("textbox", { name: "parents" })).toBeTruthy()
})
