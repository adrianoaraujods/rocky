import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it } from "vitest"

import { FileFrame } from "./file-frame.tsx"
import { OpenPages, OpenPagesContext } from "./open-pages.ts"
import { BUILT_IN_PLUGINS } from "./plugins.ts"
import { framePort } from "./test-frame.ts"

afterEach(cleanup)

const PLAN = "Plan.excalidraw"
const plugin = BUILT_IN_PLUGINS.find(({ id }) => id === "excalidraw")!
const drawing = (...elements: string[]) =>
  JSON.stringify({ type: "excalidraw", elements })

const section = (name: string) => screen.getByRole("region", { name })

const frameOf = (name: string) =>
  waitFor(() => {
    const found = section(name).querySelector("iframe")
    if (!found) throw new Error("no page yet")
    return found
  })

const waits = (name: string) =>
  section(name).querySelector("[inert] iframe") !== null

/** The page in the tab `name`, connected, with the file as it reads it. */
async function pageOf(name: string) {
  const element = await frameOf(name)
  const say = (data: object, ports: MessagePort[] = []) =>
    act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { rocky: 1, ...data },
          source: element.contentWindow,
          ports,
        }),
      )
    })
  const { port, heard, call } = framePort()
  await say({ event: "ready" }, [port])
  await waitFor(() => expect(heard).toHaveBeenCalled())
  let last = 0
  async function ask(method: string, params: object) {
    const id = ++last
    await act(async () => call({ rocky: 1, id, method, params }))
    const answer = await waitFor(() => {
      const found = heard.mock.calls
        .map(([message]) => message as { id?: number; error?: unknown })
        .find((message) => message.id === id)
      if (!found) throw new Error("no answer yet")
      return found
    })
    return answer
  }
  await ask("vault.read", { path: PLAN })
  await say({ event: "drawing.flushable" })
  /** Saves `text`, and says so; what it saves on a flush. */
  const save = async (text: string) => {
    const answer = await ask("vault.write", { path: PLAN, text })
    await say(
      answer.error === undefined
        ? { event: "drawing.saves", unsaved: false }
        : { event: "drawing.saves", unsaved: true, error: "disk full" },
    )
    return answer.error === undefined
  }
  return {
    element,
    edited: () => say({ event: "drawing.saves", unsaved: true }),
    save,
    say,
    /** Resolves as the app asks the page to save what it has. */
    askedToSave: () =>
      new Promise<{ requestId?: string }>((resolve) => {
        element.contentWindow!.postMessage = (message: {
          event?: string
          requestId?: string
        }) => {
          if (message.event === "drawing.flush") resolve(message)
        }
      }),
  }
}

/** A drawing in two tabs, each with a page that answers as Excalidraw's does. */
async function openTwo() {
  const file = { text: drawing(), failing: false }
  const client = {
    readPluginFile: async () => null,
    readFile: async () => new TextEncoder().encode(file.text),
    async writeFile(_path: string, text: string) {
      if (file.failing) throw new Error("disk full")
      file.text = text
    },
    writeFileBytes: async () => {},
  }
  const pages = new OpenPages()
  const frame = (tabId: string) => (
    <section aria-label={tabId}>
      <FileFrame
        tabId={tabId}
        path={PLAN}
        plugin={plugin}
        client={client}
        theme="light"
        pageFiles={async () => ({ "index.html": "<p>the page</p>" })}
        register={() => {}}
      />
    </section>
  )
  render(
    <OpenPagesContext value={pages}>
      {frame("one")}
      {frame("two")}
    </OpenPagesContext>,
  )
  return file
}

it("has one page of a file take edits at a time, and the other show them", async () => {
  const file = await openTwo()
  const one = await pageOf("one")
  const two = await pageOf("two")

  await one.edited()
  expect(waits("two")).toBe(true)
  expect(waits("one")).toBe(false)

  await one.save(drawing("a line"))
  await waitFor(() => expect(waits("two")).toBe(false))
  // It was opened anew, and so knows the line as it saves an edit of its own.
  const again = await frameOf("two")
  expect(again).not.toBe(two.element)
  expect(await frameOf("one")).toBe(one.element)

  const next = await pageOf("two")
  await next.edited()
  expect(waits("one")).toBe(true)
  expect(await next.save(drawing("a line", "a box"))).toBe(true)
  await waitFor(() => expect(waits("one")).toBe(false))
  expect(file.text).toBe(drawing("a line", "a box"))
})

it("saves the edits of one as the other is pressed", async () => {
  await openTwo()
  const one = await pageOf("one")
  await pageOf("two")
  const asked = one.askedToSave()
  await one.edited()

  fireEvent.click(
    section("two").querySelector<HTMLElement>("button[data-waits]")!,
  )

  const { requestId } = await asked
  await one.save(drawing("a line"))
  await one.say({ event: "drawing.flushed", requestId })
  await waitFor(() => expect(waits("two")).toBe(false))
})

it("says what the other waits for when it cannot be saved", async () => {
  const file = await openTwo()
  const one = await pageOf("one")
  await pageOf("two")
  file.failing = true
  await one.edited()
  await one.save(drawing("a line"))
  const asked = one.askedToSave()

  fireEvent.click(
    section("two").querySelector<HTMLElement>("button[data-waits]")!,
  )

  const { requestId } = await asked
  await one.say({ event: "drawing.flushed", requestId, error: "disk full" })
  await waitFor(() =>
    expect(section("two").textContent).toContain("in another tab"),
  )
  expect(waits("two")).toBe(true)

  file.failing = false
  await one.save(drawing("a line"))
  await waitFor(() => expect(waits("two")).toBe(false))
  expect(section("two").textContent).not.toContain("in another tab")
})
