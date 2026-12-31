import type { NoteProperties, Property } from "@rocky/client"
import {
  act,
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
import { withMoves } from "./property-moves.ts"
import type { PropertyLinks } from "./property-links.ts"

afterEach(cleanup)

const noteWith = (properties: Property[]): NoteProperties => ({
  properties,
  title: null,
  header: null,
  error: null,
})

/** A note that takes each edit at once, as the editor does. */
function Note({
  initial,
  onSave,
  links,
}: {
  links?: PropertyLinks
  initial: Property[]
  /** Saves the properties; a string is why it could not. */
  onSave?: (properties: Property[]) => string | undefined
}) {
  const [properties, setProperties] = useState(initial)
  const [error, setError] = useState<string>()
  return (
    <PropertiesPanel
      onMove={(key, before) =>
        setProperties(withMoves(properties, [{ key, before }]))
      }
      read={noteWith(properties)}
      readOnly={false}
      writeError={error}
      links={links}
      onChange={(next) => {
        const problem = onSave?.(next)
        setError(problem)
        if (!problem) setProperties(next)
      }}
    />
  )
}

const field = (name: string) =>
  screen.getByLabelText<HTMLInputElement>(name, { exact: true })

const panelWith = (inText: boolean, writeError?: string) => (
  <PropertiesPanel
    onMove={() => {}}
    read={noteWith([{ key: "status", value: "draft" }])}
    readOnly={false}
    inText={inText}
    writeError={writeError}
    onChange={() => {}}
  />
)

const grips = () => screen.queryAllByRole("button", { name: /^Move / })
const still = (props: { read: NoteProperties; readOnly: boolean }) => (
  <PropertiesPanel {...props} onMove={() => {}} onChange={() => {}} />
)

describe("the properties panel", () => {
  it("beside the header's text, only tells of an edit that failed", () => {
    const { rerender } = render(panelWith(true))
    expect(screen.queryByRole("region", { name: "Properties" })).toBeNull()

    rerender(panelWith(true, "disk full"))
    expect(screen.getByRole("alert").textContent).toContain("disk full")
    expect(screen.queryByRole("combobox")).toBeNull()

    // What is typed and has no name to be added under waits for the panel.
    rerender(panelWith(false))
    fireEvent.change(field("New property value"), { target: { value: "5" } })
    rerender(panelWith(true))
    rerender(panelWith(false))
    expect(field("New property value").value).toBe("5")
  })

  it.each<[string, Property]>([
    ["Text", { key: "status", value: "draft" }],
    ["Text", { key: "status", value: null }],
    ["Text", { key: "status", value: "" }],
    // Quoted in the YAML, so it is text.
    ["Text", { key: "code", value: "5" }],
    ["Text", { key: "done", value: "true" }],
    ["Text", { key: "due", value: "2026-02-30" }],
    ["Text", { key: "about", value: "See [[Ideas]] first" }],
    ["Number", { key: "rating", value: 0 }],
    ["Checkbox", { key: "done", value: false }],
    ["Date", { key: "due", value: "2026-12-30" }],
    ["Date & time", { key: "due", value: "2026-12-30T14:30" }],
    ["Link", { key: "up", value: "[[Ideas|My ideas]]" }],
    ["Link", { key: "site", value: "https://example.com/a" }],
    ["List", { key: "people", value: ["Ana", "[[Bo]]"] }],
    ["List", { key: "people", value: [] }],
    ["Nested values", { key: "size", value: { width: 5 } }],
    ["Nested values", { key: "up", value: [["Ideas"]] }],
    ["Title", { key: "title", value: 5 }],
    ["Aliases", { key: "aliases", value: "Tips" }],
    ["Icon", { key: "icon", value: "book" }],
    ["CSS classes", { key: "cssclasses", value: null }],
    ["Tags", { key: "tags", value: ["work"] }],
  ])("shows the icon “%s” for %j", (name, property) => {
    render(<Note initial={[property]} />)
    const icon = screen.getByLabelText(name)
    expect(icon.closest("[title]")?.getAttribute("title")).toBe(name)
    expect(icon.closest("dt")?.textContent).toBe(property.key)
  })

  it("changes the icon once a value of another type is saved", async () => {
    const user = userEvent.setup()
    render(<Note initial={[{ key: "due", value: "soon" }]} />)
    await user.clear(field("due"))
    await user.type(field("due"), "2026-12-30")
    expect(screen.getByLabelText("Text")).toBeTruthy()
    await user.keyboard("{Enter}")
    expect(screen.getByLabelText("Date")).toBeTruthy()
  })

  it("moves a property with Alt+Up and Alt+Down on its icon, which keeps the focus", async () => {
    const user = userEvent.setup()
    const { container } = render(
      <Note
        initial={["a", "b", "c"].map((key) => ({ key, value: "draft" }))}
      />,
    )
    const order = () =>
      [...container.querySelectorAll("dt")].map((name) => name.textContent)
    const grip = screen.getByRole("button", { name: "Move a" })
    act(() => grip.focus())
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}")
    expect(order()).toEqual(["b", "a", "c"])
    expect(document.activeElement).toBe(grip)
    await user.keyboard("{Alt>}{ArrowDown}{ArrowDown}{/Alt}")
    expect(order()).toEqual(["b", "c", "a"])
    expect(document.activeElement).toBe(grip)
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}{ArrowUp}")
    expect(order()).toEqual(["b", "a", "c"])
  })

  it("moves nothing in read mode, or when the header could not be read", () => {
    const read = noteWith([
      { key: "a", value: 1 },
      { key: "b", value: 2 },
    ])
    const { rerender } = render(still({ read, readOnly: false }))
    expect(grips()).toHaveLength(2)
    rerender(still({ read, readOnly: true }))
    expect(grips()).toHaveLength(0)
    const error = { message: "bad", from: 0, to: 1 }
    rerender(still({ read: { ...read, error }, readOnly: false }))
    expect(grips()).toHaveLength(0)
  })

  it("saves on Enter without taking focus from the field", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    render(
      <Note initial={[{ key: "tags", value: ["work"] }]} onSave={onSave} />,
    )

    const tags = field("tags")
    await user.type(tags, ",garden{Enter}")

    expect(onSave).toHaveBeenCalledExactlyOnceWith([
      { key: "tags", value: ["work", "garden"] },
    ])
    expect(document.activeElement).toBe(tags)
    expect(tags.value).toBe("work, garden")
    // Leaving the field has nothing more to save.
    await user.tab()
    expect(onSave).toHaveBeenCalledOnce()
  })

  it("puts the saved value back on Escape", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    render(<Note initial={[{ key: "status", value: "a" }]} onSave={onSave} />)

    await user.type(field("status"), "bc{Escape}")
    expect(field("status").value).toBe("a")
    await user.tab()
    expect(onSave).not.toHaveBeenCalled()
  })

  it("keeps numbers and true or false as what they were", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    render(
      <Note
        initial={[
          { key: "rating", value: 4 },
          { key: "done", value: false },
        ]}
        onSave={onSave}
      />,
    )

    await user.clear(field("rating"))
    await user.type(field("rating"), "5{Enter}")
    await user.clear(field("done"))
    await user.type(field("done"), "true{Enter}")
    expect(onSave).toHaveBeenLastCalledWith([
      { key: "rating", value: 5 },
      { key: "done", value: true },
    ])
  })

  it("shows a failed save at its field, with the text kept to try again", async () => {
    const user = userEvent.setup()
    let problem: string | undefined = "disk full"
    render(
      <Note
        initial={[
          { key: "title", value: "One" },
          { key: "status", value: "a" },
        ]}
        onSave={() => problem}
      />,
    )

    await user.type(field("status"), "b{Enter}")

    const alert = screen.getByRole("alert")
    expect(alert.textContent).toContain("disk full")
    expect(field("status").getAttribute("aria-describedby")).toBe(alert.id)
    expect(field("status").getAttribute("aria-invalid")).toBe("true")
    expect(field("title").getAttribute("aria-invalid")).toBeNull()
    expect(field("status").value).toBe("ab")

    problem = undefined
    await user.keyboard("{Enter}")
    expect(screen.queryByRole("alert")).toBeNull()
    expect(field("status").value).toBe("ab")
  })

  it("refuses a name the note already has, and says so at the name", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    render(<Note initial={[{ key: "status", value: "a" }]} onSave={onSave} />)

    await user.type(field("New property name"), "status")
    await user.type(field("New property value"), "b{Enter}")

    expect(onSave).not.toHaveBeenCalled()
    const alert = screen.getByRole("alert")
    expect(alert.textContent).toContain("already has “status”")
    expect(field("New property name").getAttribute("aria-describedby")).toBe(
      alert.id,
    )
    expect(field("New property value").value).toBe("b")
    await user.type(field("New property name"), "2")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("adds properties one after another, and gives back one that failed", async () => {
    const user = userEvent.setup()
    let problem: string | undefined
    render(<Note initial={[]} onSave={() => problem} />)

    await user.type(field("New property name"), "rating")
    await user.type(field("New property value"), "5{Enter}")
    expect(field("rating").value).toBe("5")
    expect(document.activeElement).toBe(field("New property name"))

    problem = "disk full"
    await user.keyboard("status")
    await user.type(field("New property value"), "draft{Enter}")
    expect(field("New property name").value).toBe("status")
    expect(field("New property value").value).toBe("draft")
    expect(screen.getAllByRole("alert")).toHaveLength(1)
  })

  it("moves focus to the next field when a property is removed", async () => {
    const user = userEvent.setup()
    render(
      <Note
        initial={[
          { key: "a", value: "1" },
          { key: "b", value: "2" },
        ]}
      />,
    )

    await user.click(screen.getByRole("button", { name: "Remove a" }))
    expect(document.activeElement).toBe(field("b"))
    await user.click(screen.getByRole("button", { name: "Remove b" }))
    expect(document.activeElement).toBe(field("New property name"))
  })

  it("cannot be edited while the header has an error", () => {
    render(
      <PropertiesPanel
        onMove={() => {}}
        read={{
          ...noteWith([{ key: "a", value: "1" }]),
          error: { message: "unclosed bracket", from: 0, to: 1 },
        }}
        readOnly={false}
        onChange={() => {}}
      />,
    )
    const panel = screen.getByRole("region", { name: "Properties" })
    expect(within(panel).getByRole("alert").textContent).toContain(
      "unclosed bracket",
    )
    expect(field("a").readOnly).toBe(true)
    expect(within(panel).queryByRole("button")).toBeNull()
  })

  it("keeps a title of digits as text", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    render(<Note initial={[]} onSave={onSave} />)
    await user.type(field("New property name"), "title")
    await user.type(field("New property value"), "2024{Enter}")
    expect(onSave).toHaveBeenLastCalledWith([{ key: "title", value: "2024" }])
  })

  it("without a source view, takes a property of the wrong kind", async () => {
    const user = userEvent.setup()
    const onChange = vi.fn<(properties: Property[], key: string) => void>()
    render(
      <PropertiesPanel
        onMove={() => {}}
        read={{
          ...noteWith([{ key: "title", value: 2024 }]),
          error: { message: "`title` must be text", from: 0, to: 1 },
        }}
        readOnly={false}
        source={false}
        onChange={onChange}
      />,
    )
    await user.type(field("title"), "b{Enter}")
    expect(onChange).toHaveBeenCalledWith(
      [{ key: "title", value: "2024b" }],
      "title",
    )
  })

  it("keeps the items of a list that an edit leaves alone", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    render(
      <Note
        initial={[{ key: "places", value: ["Rome, Italy", 7, "[[A, B]]"] }]}
        onSave={onSave}
      />,
    )

    await user.type(field("places"), ", new{Enter}")

    expect(onSave).toHaveBeenCalledExactlyOnceWith([
      { key: "places", value: ["Rome, Italy", 7, "[[A, B]]", "new"] },
    ])
  })

  it("puts the picked link where the brackets were typed, and saves it", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    type Request = Parameters<NonNullable<PropertyLinks["pick"]>>[1]
    let asked: { property: string; request: Request } | undefined
    const links: PropertyLinks = {
      resolve: async () => "resolved",
      follow: () => {},
      openWeb: () => false,
      pick: (property, request) => (asked = { property, request }),
      watch: () => () => {},
    }
    render(
      <Note
        initial={[{ key: "parents", value: ["Work"] }]}
        onSave={onSave}
        links={links}
      />,
    )

    const parents = field("parents")
    await user.type(parents, ", [[[[")
    expect(asked?.property).toBe("parents")
    // The picker takes the focus, which saves nothing.
    act(() => parents.blur())
    expect(onSave).not.toHaveBeenCalled()

    act(() => {
      asked?.request.insert("Rome, Italy")
      asked?.request.closed()
    })
    expect(onSave).toHaveBeenCalledExactlyOnceWith([
      { key: "parents", value: ["Work", "Rome, Italy"] },
    ])
    expect(document.activeElement).toBe(parents)
    expect(parents.value).toBe("Work, Rome, Italy")
    const shown = screen.getAllByRole("link").map((link) => link.textContent)
    expect(shown).toEqual(["Work", "Rome, Italy"])
  })

  it("keeps a single parent with a comma in its name whole", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    render(
      <Note
        initial={[{ key: "parents", value: "Rome, Italy" }]}
        onSave={onSave}
      />,
    )
    await user.type(field("parents"), ", Work{Enter}")
    expect(onSave).toHaveBeenCalledExactlyOnceWith([
      { key: "parents", value: ["Rome, Italy", "Work"] },
    ])
  })

  it("writes a parent picked before the property had its name as a plain name", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    const links: PropertyLinks = {
      resolve: async () => "resolved",
      follow: () => {},
      openWeb: () => false,
      pick: (_property, { insert, closed }) =>
        setTimeout(() => {
          act(() => {
            insert("[[Rome, Italy#Map]]")
            closed()
          })
        }),
      watch: () => () => {},
    }
    render(<Note initial={[]} onSave={onSave} links={links} />)
    await user.type(field("New property value"), "[[[[")
    await waitFor(() =>
      expect(field("New property value").value).toBe("[[Rome, Italy#Map]]"),
    )
    await user.type(field("New property name"), "parents{Enter}")
    expect(onSave).toHaveBeenCalledExactlyOnceWith([
      { key: "parents", value: ["Rome, Italy"] },
    ])
  })

  it("keeps apart items that spell another item together", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(properties: Property[]) => undefined>()
    render(
      <Note
        initial={[{ key: "places", value: ["Rome", "Italy", "Rome, Italy"] }]}
        onSave={onSave}
      />,
    )
    await user.type(field("places"), ", new{Enter}")
    expect(onSave).toHaveBeenCalledExactlyOnceWith([
      { key: "places", value: ["Rome", "Italy", "Rome, Italy", "new"] },
    ])
  })
})
