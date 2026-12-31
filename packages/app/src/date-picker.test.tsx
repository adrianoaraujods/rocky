import type { Client, NoteProperties, Property } from "@rocky/client"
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
import { afterEach, describe, expect, it, vi } from "vitest"

import { PropertiesPanel } from "./properties-panel.tsx"
import { PropertyTypesProvider } from "./property-types.tsx"

const systemZone = process.env.TZ
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  if (systemZone === undefined) delete process.env.TZ
  else process.env.TZ = systemZone
})

const save = vi.fn<(properties: Property[]) => void>()
afterEach(() => save.mockReset())

/** A note that takes each edit at once, as the editor does. */
function Note({
  initial,
  readOnly = false,
  onTyped,
}: {
  initial: Property[]
  readOnly?: boolean
  onTyped?: (enter: (() => void) | undefined) => void
}) {
  const [properties, setProperties] = useState(initial)
  const read: NoteProperties = {
    properties,
    title: null,
    header: null,
    error: null,
  }
  return (
    <PropertiesPanel
      onMove={() => {}}
      read={read}
      readOnly={readOnly}
      onTyped={onTyped}
      onChange={(next) => {
        save(next)
        setProperties(next)
      }}
    />
  )
}

/** A note without properties, in a vault where `due` holds dates. */
async function openEmpty() {
  const client: Partial<Client> = {
    propertyTypes: async () => [{ key: "due", notes: 2, used: "date" }],
  }
  render(
    <PropertyTypesProvider
      client={client as Client}
      vault={{ kind: "browser", name: "Vault" }}
      revision={0}
    >
      <Note initial={[]} />
    </PropertyTypesProvider>,
  )
  await userEvent.type(field("New property name"), "due")
  await waitFor(() => expect(pickerOf("due")).not.toBeNull())
}

const field = (name: string) =>
  screen.getByLabelText<HTMLInputElement>(name, { exact: true })
const pickerOf = (name: string) =>
  screen.queryByRole("button", { name: `Pick a date for ${name}` })

async function openPicker(name: string): Promise<HTMLElement> {
  const button = pickerOf(name)
  if (!button) throw new Error(`${name} has no calendar`)
  await userEvent.click(button)
  return screen.findByRole("dialog", { name: `Pick a date for ${name}` })
}
async function openTime(): Promise<HTMLInputElement> {
  const calendar = await openPicker("due")
  return within(calendar).getByRole("textbox", { name: "Time" })
}
const dayIn = (calendar: HTMLElement, day: string) => {
  const cell = calendar.querySelector<HTMLElement>(`[data-day="${day}"]`)
  if (!cell) throw new Error(`${day} is not shown`)
  return within(cell).getByRole("button")
}
const due = (value: Property["value"]) => [{ key: "due", value }]

describe("the calendar of a property", () => {
  it("is offered for a date, whatever the property, and nothing else", () => {
    const values: Property[] = [
      { key: "day", value: "2026-12-24" },
      { key: "moment", value: "2026-12-24T14:30" },
      { key: "impossible", value: "2026-02-30" },
      { key: "zoned", value: "2026-12-24T14:30Z" },
      { key: "list", value: ["2026-12-24"] },
      { key: "tags", value: "2026-12-24" },
      { key: "empty", value: null },
    ]
    render(<Note initial={values} />)
    const offered = values.filter(({ key }) => pickerOf(key))
    expect(offered.map(({ key }) => key)).toEqual(["day", "moment"])
    expect(field("day").value).toBe("2026-12-24")
    expect(field("moment").value).toBe("2026-12-24T14:30")
  })

  it("is not offered in read mode", () => {
    render(<Note initial={due("2026-12-24")} readOnly />)
    expect(field("due").value).toBe("2026-12-24")
    expect(pickerOf("due")).toBeNull()
  })

  it("comes once a date is entered", async () => {
    const user = userEvent.setup()
    render(<Note initial={due("2026-02-3")} />)
    await user.type(field("due"), "0")
    expect(pickerOf("due")).toBeNull()
    await user.clear(field("due"))
    await user.type(field("due"), "2026-03-02")
    await user.keyboard("{Enter}")
    expect(pickerOf("due")).not.toBeNull()
    expect(save).toHaveBeenCalledExactlyOnceWith(due("2026-03-02"))
  })

  it.each([
    ["2026-12-24", "2026-12-08"],
    ["2026-12-24T14:30", "2026-12-08T14:30"],
    ["2026-12-24T14:30:15", "2026-12-08T14:30:15"],
  ])("picking a day in %s keeps the time as it was", async (before, after) => {
    render(<Note initial={due(before)} />)
    const calendar = await openPicker("due")
    await userEvent.click(dayIn(calendar, "2026-12-08"))
    expect(save).toHaveBeenCalledExactlyOnceWith(due(after))
    expect(field("due").value).toBe(after)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(document.activeElement).toBe(pickerOf("due"))
  })

  it("adds, changes and takes away the time", async () => {
    const user = userEvent.setup()
    render(<Note initial={due("2026-12-24")} />)
    await user.type(await openTime(), "1430{Enter}")
    expect(save).toHaveBeenLastCalledWith(due("2026-12-24T14:30"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    const second = await openTime()
    expect(second.value).toBe("14:30")
    await user.clear(second)
    await user.keyboard("{Enter}")
    expect(save).toHaveBeenLastCalledWith(due("2026-12-24"))
    expect(save).toHaveBeenCalledTimes(2)
  })

  it("says that a time is none, and leaves the one there was", async () => {
    const user = userEvent.setup()
    render(<Note initial={due("2026-12-24T14:30")} />)
    const calendar = await openPicker("due")
    const time = within(calendar).getByRole("textbox", { name: "Time" })
    await user.clear(time)
    await user.type(time, "25:00{Enter}")
    expect(within(calendar).getByRole("alert").textContent).toContain("14:30")
    expect(time.getAttribute("aria-invalid")).toBe("true")
    expect(field("due").value).toBe("2026-12-24T14:30")
    await user.click(dayIn(calendar, "2026-12-08"))
    expect(save).toHaveBeenCalledExactlyOnceWith(due("2026-12-08T14:30"))
  })

  it("drops a time not entered on Escape", async () => {
    const user = userEvent.setup()
    render(<Note initial={due("2026-12-24")} />)
    const calendar = await openPicker("due")
    await user.type(
      within(calendar).getByRole("textbox", { name: "Time" }),
      "14:30{Escape}",
    )
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(field("due").value).toBe("2026-12-24")
    expect(save).not.toHaveBeenCalled()
  })

  it("stays open to say that what was typed is no time", async () => {
    const user = userEvent.setup()
    render(<Note initial={due("2026-12-24")} />)
    const time = await openTime()
    await user.type(time, "2 pm")
    await user.click(field("New property name"))
    expect(screen.getByRole("alert").textContent).toContain("14:30")
    expect(time.value).toBe("2 pm")
    await user.clear(time)
    await user.click(field("New property name"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(save).not.toHaveBeenCalled()
  })

  it("leaves nothing behind that would hide a newer date", async () => {
    const user = userEvent.setup()
    const note = (value: string) => (
      <PropertiesPanel
        onMove={() => {}}
        read={{
          properties: due(value),
          title: null,
          header: null,
          error: null,
        }}
        readOnly={false}
        onChange={save}
      />
    )
    const { rerender } = render(note("2026-12-24"))
    await user.type(await openTime(), "25{Backspace}{Backspace}")
    await user.click(field("New property name"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    rerender(note("2027-01-01"))
    expect(field("due").value).toBe("2027-01-01")
    await user.click(field("due"))
    await user.tab()
    expect(save).not.toHaveBeenCalled()
  })

  it("asks for the day of a time, and Escape puts a new value back", async () => {
    const user = userEvent.setup()
    await openEmpty()
    const calendar = await openPicker("due")
    const time = within(calendar).getByRole("textbox", { name: "Time" })
    await user.type(time, "09:05{Enter}")
    expect(within(calendar).getByRole("alert").textContent).toContain("day")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    await user.type(field("New property value"), "2026-12-24")
    const again = await openPicker("due")
    await user.type(
      within(again).getByRole("textbox", { name: "Time" }),
      "14:30{Escape}",
    )
    expect(field("New property value").value).toBe("2026-12-24")
  })

  it("gives a typed time to what closes the tab", async () => {
    const user = userEvent.setup()
    let enter: (() => void) | undefined
    render(
      <Note
        initial={due("2026-12-24")}
        onTyped={(next) => {
          enter = next
        }}
      />,
    )
    const calendar = await openPicker("due")
    await user.type(
      within(calendar).getByRole("textbox", { name: "Time" }),
      "14:30",
    )
    expect(save).not.toHaveBeenCalled()
    enter?.()
    expect(save).toHaveBeenCalledExactlyOnceWith(due("2026-12-24T14:30"))
  })

  it("clears the date and leaves the property empty", async () => {
    render(<Note initial={due("2026-12-24T14:30")} />)
    const calendar = await openPicker("due")
    await userEvent.click(
      within(calendar).getByRole("button", { name: "Clear" }),
    )
    expect(save).toHaveBeenCalledExactlyOnceWith(due(null))
    expect(field("due").value).toBe("")
    expect(pickerOf("due")).toBeNull()
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(document.activeElement).toBe(field("due"))
  })

  it("is worked with the keyboard", async () => {
    const user = userEvent.setup()
    render(<Note initial={due("2026-12-24")} />)
    pickerOf("due")?.focus()
    await user.keyboard("{Enter}")
    const calendar = await screen.findByRole("dialog")
    await waitFor(() =>
      expect(document.activeElement).toBe(dayIn(calendar, "2026-12-24")),
    )
    await user.keyboard("{ArrowRight}{ArrowDown}")
    expect(document.activeElement).toBe(dayIn(calendar, "2027-01-01"))
    await user.keyboard("{Enter}")
    expect(save).toHaveBeenCalledExactlyOnceWith(due("2027-01-01"))
  })

  it("fills the value of a new property, with the time typed first", async () => {
    const user = userEvent.setup()
    await openEmpty()
    const calendar = await openPicker("due")
    await user.type(
      within(calendar).getByRole("textbox", { name: "Time" }),
      "9:05",
    )
    const [first] = calendar.querySelectorAll<HTMLElement>(
      "[data-day]:not([data-outside])",
    )
    const day = first?.dataset.day ?? ""
    await user.click(dayIn(calendar, day))
    expect(field("New property value").value).toBe(`${day}T09:05`)
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Add property" }))
    expect(save).toHaveBeenCalledExactlyOnceWith(due(`${day}T09:05`))
  })

  it("is offered for a new value only while the key or the value is a date", async () => {
    const user = userEvent.setup()
    await openEmpty()
    await user.type(field("New property value"), "soon")
    expect(pickerOf("due")).toBeNull()
    await user.clear(field("New property value"))
    expect(pickerOf("due")).not.toBeNull()
    await user.clear(field("New property name"))
    expect(pickerOf("the new property")).toBeNull()
    await user.type(field("New property value"), "2026-12-24")
    expect(pickerOf("the new property")).not.toBeNull()
    await user.type(field("New property name"), "tags")
    expect(pickerOf("tags")).toBeNull()
  })
})

// On both sides of UTC, as far as they go. In São Paulo midnight did not exist
// on 2018-11-04, nor in Apia the whole of 2011-12-30.
describe.each([
  ["UTC", 0],
  ["Pacific/Pago_Pago", -11],
  ["America/Sao_Paulo", -3],
  ["America/St_Johns", -2.5],
  ["Africa/Cairo", 3],
  ["Asia/Kolkata", 5.5],
  ["Pacific/Apia", 13],
  ["Pacific/Kiritimati", 14],
])("with the system in %s", (zone, hours) => {
  const noon = Date.UTC(2026, 6, 1, 12) - hours * 3_600_000
  it.each([
    ["2026-12-31", "2026-12-01"],
    ["2026-01-01", "2026-01-31"],
    ["2018-11-04", "2018-11-05"],
    ["2018-11-05T23:59", "2018-11-04T23:59"],
    ["2011-12-30", "2011-12-31"],
    ["2011-12-31T00:00", "2011-12-30T00:00"],
    ["0026-03-01", "0026-03-02"],
  ])("no day shifts from %s to %s", async (before, after) => {
    process.env.TZ = zone
    // The zone is the system's, not only a name: Node reads it as it is set.
    expect(new Date(2026, 6, 1, 12).getTime()).toBe(noon)
    render(<Note initial={due(before)} />)
    const calendar = await openPicker("due")
    const selected = calendar.querySelectorAll<HTMLElement>("[data-selected]")
    expect([...selected].map((cell) => cell.dataset.day)).toEqual([
      before.slice(0, 10),
    ])
    const target = dayIn(calendar, after.slice(0, 10))
    expect(target.textContent).toBe(String(Number(after.slice(8, 10))))
    fireEvent.click(target)
    expect(save).toHaveBeenCalledExactlyOnceWith(due(after))
  })

  it("today is the day it is there", async () => {
    process.env.TZ = zone
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 0, 30) })
    render(<Note initial={due("2026-12-08")} />)
    const calendar = await openPicker("due")
    const now = calendar.querySelector<HTMLElement>("[data-today]")
    expect(now?.dataset.day).toBe("2026-12-24")
  })
})
