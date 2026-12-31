/**
 * `https://` links in a note's rendered frames (issue #101): the host may
 * take them (a Rocky web page tab), and Ctrl, Cmd or Shift asks for the
 * system browser. A link nobody takes keeps the browser's default.
 */
import { EditorView } from "@codemirror/view"
import type { CompileResult, Engine } from "@rocky/engine"
import { afterEach, describe, expect, it } from "vitest"

import { livePreview, type RockyLinks, rockyLinks } from "./index.ts"
import { webLinkOf } from "./links.ts"

const SVG = `<svg viewBox="0 0 400 40">
  <a id="web" href="https://example.com/docs?q=1#top"><text>docs</text></a>
  <a id="mail" href="mailto:me@example.com"><text>mail</text></a>
  <a id="file" href="file:///etc/passwd"><text>file</text></a>
  <a id="chip" href="Ideas"><text>Ideas</text></a>
</svg>`

function engine(): Engine {
  return {
    compile: ({ text }) =>
      Promise.resolve<CompileResult>({
        frames: [
          {
            from: 0,
            to: text.length,
            hash: 1,
            svg: SVG,
            width: 400,
            height: 40,
            xOffset: 0,
            yOffset: 0,
            textTop: 4,
          },
        ],
        defs: null,
        diagnostics: [],
      }),
    highlight: () => Promise.resolve([]),
    prose: () => Promise.resolve([]),
    complete: () => Promise.resolve(null),
    hover: () => Promise.resolve(null),
    configure: () => Promise.resolve(),
    invalidate: () => Promise.resolve([]),
    dispose() {},
  }
}

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.remove()
    view.destroy()
  }
})

async function mount(links: Partial<RockyLinks>) {
  const parent = document.createElement("div")
  document.body.append(parent)
  const view = new EditorView({
    doc: "A link.",
    parent,
    extensions: [
      livePreview({ engine: engine(), path: "Note.typ", mode: "live" }),
      rockyLinks({
        resolve: async () => "resolved",
        follow: () => {},
        ...links,
      }),
    ],
  })
  views.push(view)
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 20))
  return view
}

function click(view: EditorView, id: string, init: MouseEventInit = {}) {
  const link = view.contentDOM.querySelector(`#${id}`)
  if (!link) throw new Error(`no link ${id}`)
  const event = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  link.dispatchEvent(event)
  return event
}

describe("web links in frames", () => {
  it("hands an https link to the host, and the browser does not follow it", async () => {
    const taken: [string, boolean][] = []
    const view = await mount({
      openWeb: (url, system) => {
        taken.push([url, system])
        return true
      },
    })

    const event = click(view, "web")

    expect(taken).toEqual([["https://example.com/docs?q=1#top", false]])
    expect(event.defaultPrevented).toBe(true)
  })

  it("asks for the system browser on Ctrl, Cmd or Shift", async () => {
    const taken: boolean[] = []
    const view = await mount({
      openWeb: (_, system) => {
        taken.push(system)
        return true
      },
    })

    click(view, "web", { ctrlKey: true })
    click(view, "web", { metaKey: true })
    click(view, "web", { shiftKey: true })

    expect(taken).toEqual([true, true, true])
  })

  it("leaves the link to the browser when the host does not take it", async () => {
    const view = await mount({ openWeb: () => false })
    expect(click(view, "web").defaultPrevented).toBe(false)

    const without = await mount({})
    expect(click(without, "web").defaultPrevented).toBe(false)
  })

  it("passes on neither mail, files nor vault links", async () => {
    const taken: string[] = []
    const followed: string[] = []
    const view = await mount({
      openWeb: (url) => {
        taken.push(url)
        return true
      },
      follow: (target) => followed.push(target),
    })

    click(view, "mail")
    click(view, "file")
    click(view, "chip")

    expect(taken).toEqual([])
    expect(followed).toEqual(["Ideas"])
  })
})

describe("webLinkOf", () => {
  it("reads the address of an http(s) anchor under the event's target", () => {
    const host = document.createElement("div")
    host.innerHTML = `<a href="http://example.com"><b>x</b></a><a href="Ideas">y</a>`
    const inner = host.querySelector("b")!
    const chip = host.querySelectorAll("a")[1]

    expect(webLinkOf({ target: inner } as unknown as Event)).toBe(
      "http://example.com/",
    )
    expect(webLinkOf({ target: chip } as unknown as Event)).toBeNull()
    expect(webLinkOf({ target: null } as unknown as Event)).toBeNull()
  })
})
