import type { Client, Property } from "@rocky/client"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import { FileFrame, type OpenFrame } from "./file-frame.tsx"
import { BUILT_IN_PLUGINS } from "./plugins.ts"

afterEach(cleanup)

// jsdom does not tell where letters are.
vi.mock("./formula-picture.ts", () => ({
  formulaPicture: async (source: string) => ({ source, language: "latex" }),
}))

const PLAN = "Plan.excalidraw"
const plugin = BUILT_IN_PLUGINS.find(({ id }) => id === "excalidraw")!

/** A drawing open in its page, with the panel of its properties. */
async function openPanel(properties: Record<string, unknown>) {
  const vault = {
    text: JSON.stringify({ properties, type: "excalidraw", elements: [] }),
    broken: false,
  }
  const client = {
    readPluginFile: async () => null,
    readFile: async () => new TextEncoder().encode(vault.text),
    async writeFile(_path: string, text: string) {
      if (vault.broken) throw new Error("disk full")
      vault.text = text
    },
    writeFileBytes: async () => {},
    async readProperties(text: string) {
      const read = JSON.parse(text).properties as Record<string, string>
      return {
        properties: Object.entries(read).map(([key, value]) => ({
          key,
          value,
        })),
        title: null,
        header: null,
        error: null,
      }
    },
    writeProperties: async (text: string, all: Property[]) =>
      JSON.stringify({
        ...JSON.parse(text),
        properties: Object.fromEntries(all.map((one) => [one.key, one.value])),
      }),
  } satisfies Partial<Client>
  const frames: (OpenFrame | undefined)[] = []
  const register = (_: string, frame?: OpenFrame) => void frames.push(frame)
  render(
    <FileFrame
      tabId="tab"
      path={PLAN}
      plugin={plugin}
      client={client}
      propertiesHost={client}
      theme="light"
      pageFiles={async () => ({ "index.html": "<p>the page</p>" })}
      register={register}
    />,
  )
  const frame = await screen.findByTitle<HTMLIFrameElement>(/Excalidraw/)
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { rocky: 1, event: "properties.open" },
        source: frame.contentWindow,
      }),
    )
  })
  const saved = () => JSON.parse(vault.text).properties
  /** The page says something, as Excalidraw's does. */
  const say = (data: object) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { rocky: 1, ...data },
          source: frame.contentWindow,
        }),
      )
    })
  return {
    page: frame,
    say,
    vault,
    saved,
    frame: () => frames.findLast(Boolean) as OpenFrame,
  }
}

const edit = async (name: string, value: string) => {
  const field = await screen.findByRole("textbox", { name })
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}
const close = () =>
  fireEvent.click(screen.getByRole("button", { name: "Close properties" }))
const panel = () => screen.queryByRole("dialog")

it("saves an edit that failed along with the next one", async () => {
  const { vault, saved } = await openPanel({ status: "draft", stage: "1" })
  vault.broken = true
  await edit("status", "done")
  expect((await screen.findByRole("alert")).textContent).toContain("disk full")
  vault.broken = false
  await edit("stage", "2")
  await waitFor(() => expect(saved()).toEqual({ status: "done", stage: "2" }))
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
})

it("stays open when the edit made as it closes cannot be saved", async () => {
  const { vault, saved, frame } = await openPanel({ status: "draft" })
  vault.broken = true
  await edit("status", "done")
  close()
  expect((await screen.findByRole("alert")).textContent).toContain("disk full")
  expect(panel()).toBeTruthy()
  // Its tab cannot close without saving it either.
  expect(frame().unsaved()).toBe(true)
  await act(() => expect(frame().flush()).rejects.toThrow("disk full"))

  // Closed once more, with the failure shown, it is given up.
  close()
  await waitFor(() => expect(panel()).toBeNull())
  expect(frame().unsaved()).toBe(false)
  expect(saved()).toEqual({ status: "draft" })
})

it("has a tab that closes try an edit again", async () => {
  const { vault, saved, frame } = await openPanel({ status: "draft" })
  vault.broken = true
  await edit("status", "done")
  await screen.findByRole("alert")
  vault.broken = false
  await act(() => frame().flush())
  expect(saved()).toEqual({ status: "done" })
})

it("enters what is typed in a field as its tab closes", async () => {
  const { saved, frame } = await openPanel({ status: "draft" })
  const field = await screen.findByRole("textbox", { name: "status" })
  act(() => field.focus())
  fireEvent.change(field, { target: { value: "done" } })
  act(() => frame().enterField?.())
  expect(frame().unsaved()).toBe(true)
  await act(() => frame().flush())
  expect(saved()).toEqual({ status: "done" })
})

it("keeps a formula that could not be put in the drawing, to try again", async () => {
  const { page, say } = await openPanel({})
  close()
  say({ event: "formula.open", element: "f1", source: "x" })
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "LaTeX",
  })
  expect(field.value).toBe("x")
  fireEvent.change(field, { target: { value: "y" } })
  const save = screen.getByRole("button", { name: "Save" })
  fireEvent.click(save)
  expect(await screen.findByText(/still opening/)).toBeTruthy()

  say({ event: "formula.ready" })
  const post = vi.spyOn(page.contentWindow!, "postMessage")
  const asked = () =>
    post.mock.calls
      .map(([data]) => data as Record<string, unknown>)
      .findLast(({ event }) => event === "formula.place")
  fireEvent.click(save)
  await waitFor(() => expect(asked()).toBeTruthy())
  expect(asked()).toMatchObject({ element: "f1", picture: { source: "y" } })
  const { requestId } = asked()!
  say({ event: "formula.placed", requestId, error: "It is gone." })
  expect(await screen.findByText("It is gone.")).toBeTruthy()
  expect(field.value).toBe("y")

  post.mockClear()
  fireEvent.click(save)
  await waitFor(() => expect(asked()).toBeTruthy())
  say({ event: "formula.placed", requestId: asked()!.requestId })
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull())
})

it("has the page offer images of the vault only where there is one", async () => {
  await openPanel({})
  const frame = screen.getByTitle<HTMLIFrameElement>(/Excalidraw/)
  const sent = vi.spyOn(frame.contentWindow!, "postMessage")
  const ready = () =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { rocky: 1, event: "files.ready" },
          source: frame.contentWindow,
        }),
      )
    })
  ready()
  expect(sent).not.toHaveBeenCalledWith({ rocky: 1, event: "files.vault" }, "*")
})
