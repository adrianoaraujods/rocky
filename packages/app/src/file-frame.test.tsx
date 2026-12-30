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
import { framePort } from "./test-frame.ts"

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
  const field = await screen.findByRole("combobox", { name })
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
  const field = await screen.findByRole("combobox", { name: "status" })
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

/** A page of a plugin's that holds edits, over a file another program changes. */
async function openEdited() {
  const vault = { text: "one", unreadable: false }
  const client = {
    readPluginFile: async () => null,
    async readFile() {
      if (vault.unreadable) throw new Error("no answer")
      return new TextEncoder().encode(vault.text)
    },
    async writeFile(_path: string, text: string) {
      vault.text = text
    },
    writeFileBytes: async () => {},
  }
  const board = (revision: number) => (
    <FileFrame
      tabId="tab"
      path="Costs.csv"
      revision={revision}
      plugin={BUILT_IN_PLUGINS.find(({ id }) => id === "spreadsheet")!}
      client={client}
      theme="light"
      pageFiles={async () => ({ "index.html": "<p>the page</p>" })}
      register={() => {}}
    />
  )
  const { rerender } = render(board(0))
  const page = await screen.findByTitle<HTMLIFrameElement>(/Spreadsheet/)
  const { port, heard, call } = framePort()
  const say = (data: object, ports: MessagePort[] = []) =>
    act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { rocky: 1, ...data },
          source: page.contentWindow,
          ports,
        }),
      )
    })
  await say({ event: "ready" }, [port])
  let calls = 0
  /** The page's `method`, and what it failed with. */
  const ask = async (method: string, params: object) => {
    const id = `call-${++calls}`
    await act(async () =>
      call({ rocky: 1, id, method, params: { path: "Costs.csv", ...params } }),
    )
    return waitFor(() => {
      const answer = heard.mock.calls
        .map(([one]) => one as { id?: string; error?: { message: string } })
        .find((one) => one.id === id)
      if (!answer) throw new Error("no answer yet")
      return answer.error?.message
    })
  }
  await ask("vault.read", {})
  await say({ event: "drawing.flushable" })
  await say({ event: "drawing.saves", unsaved: true })
  /** The page saves, as it does a little after an edit and when it is asked. */
  const save = async () => {
    const error = await ask("vault.write", { text: "mine" })
    await say({ event: "drawing.saves", unsaved: error !== undefined, error })
    return error
  }
  const post = vi
    .spyOn(page.contentWindow!, "postMessage")
    .mockImplementation((data: { event?: string; requestId?: string }) => {
      if (data.event !== "drawing.flush") return
      void save().then((error) =>
        say({ event: "drawing.flushed", requestId: data.requestId, error }),
      )
    })
  const changed = async () => {
    vault.text = "theirs"
    await act(async () => rerender(board(1)))
  }
  return { vault, page, post, say, save, changed }
}

it("keeps edits when another program changes the file, to save over it", async () => {
  const { vault, page, post, save, changed } = await openEdited()
  await changed()
  // The user may be typing: the page is left alone until it saves by itself.
  expect(post).not.toHaveBeenCalledWith(
    expect.objectContaining({ event: "drawing.flush" }),
    "*",
  )
  await save()
  expect((await screen.findByRole("alert")).textContent).toContain(
    "The file was changed outside this tab. Your edits are still in this tab.",
  )
  expect(page.isConnected).toBe(true)
  expect(vault.text).toBe("theirs")

  const over = await screen.findByRole("button", { name: "Save over it" })
  vault.unreadable = true
  fireEvent.click(over)
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("no answer"),
  )
  vault.unreadable = false
  fireEvent.click(over)
  await waitFor(() => expect(vault.text).toBe("mine"))
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(page.isConnected).toBe(true)
})

it("shows the file as another program left it once the edits are discarded", async () => {
  const { vault, page, save, changed } = await openEdited()
  await changed()
  await save()
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }))
  await waitFor(() => expect(page.isConnected).toBe(false))
  expect(vault.text).toBe("theirs")
})

it("shows such a file once the edits are undone", async () => {
  const { page, say, save, changed } = await openEdited()
  await changed()
  await save()
  await screen.findByRole("alert")
  expect(page.isConnected).toBe(true)
  await say({ event: "drawing.saves", unsaved: false })
  await waitFor(() => expect(page.isConnected).toBe(false))
  expect(screen.queryByRole("alert")).toBeNull()
})
