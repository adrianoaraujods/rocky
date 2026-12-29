import type { LinkResolution, VaultDelta } from "@rocky/client"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import { MarkdownTab } from "./markdown-tab.tsx"

afterEach(cleanup)

// jsdom lays nothing out; CodeMirror asks where a line's text is.
Range.prototype.getClientRects = () => document.body.getClientRects()

const NOTE = "![[Embedded]]\n\n[[Other]]\n"

/** Shows a note with an embed above a link; the embed loads on `load`. */
async function openNote() {
  const files = new Map([
    ["Home.md", NOTE],
    ["Embedded.md", "Embedded text"],
    ["Other.md", "Other text"],
  ])
  let load: (() => void) | undefined
  const loading = new Promise<void>((done) => (load = done))
  const reads: string[] = []
  let changed: ((delta: VaultDelta) => void) | undefined
  const onFollowLink = vi.fn<() => void>()
  render(
    <MarkdownTab
      client={{
        readFile: async (path) => {
          reads.push(path)
          if (path === "Embedded.md") await loading
          return new TextEncoder().encode(files.get(path) ?? "")
        },
        writeFile: async () => {},
        readProperties: async () => ({
          properties: [],
          title: null,
          error: null,
          header: null,
        }),
        writeProperties: async (before) => before,
        resolveLink: async (_from, target): Promise<LinkResolution> =>
          files.has(`${target}.md`)
            ? { status: "resolved", path: `${target}.md`, heading: null }
            : { status: "missing", heading: null },
        resolveParent: async () => ({ status: "missing" }),
        watchVault: (listener) => {
          changed = listener
          return () => {}
        },
      }}
      file={{ path: "Home.md", name: "Home.md" }}
      onFollowLink={onFollowLink}
    />,
  )
  const link = await screen.findByRole("link", { name: "Other" })
  return {
    files,
    reads,
    link,
    onFollowLink,
    load: () => act(async () => load?.()),
    change: (delta: Partial<VaultDelta>) =>
      act(async () =>
        changed?.({ added: [], removed: [], changed: [], ...delta }),
      ),
  }
}

const embedded = () => document.querySelector(".rocky-embedded-note")

it("an embed that loads while a link is pressed waits for the click", async () => {
  const { link, load, onFollowLink } = await openNote()
  fireEvent.pointerDown(link, { button: 0, buttons: 1 })

  await load()
  expect(embedded()).toBeNull()

  fireEvent.pointerUp(link)
  fireEvent.click(link)
  expect(onFollowLink).toHaveBeenCalledOnce()
  expect(embedded()?.textContent).toContain("Embedded text")
})

it("a change on disk does not replace a link that is being pressed", async () => {
  const { link, load, change } = await openNote()
  await load()
  fireEvent.pointerDown(link, { button: 0, buttons: 1 })

  await change({ changed: ["Embedded.md"] })
  expect(link.isConnected).toBe(true)

  fireEvent.pointerUp(link)
  fireEvent.click(link)
  expect(link.isConnected).toBe(false)
})

it("only changes that concern the note have it drawn again", async () => {
  const { files, reads, link, load, change } = await openNote()
  await load()
  const before = reads.length

  await change({
    added: ["build/a.js"],
    removed: ["build/b.js"],
    changed: ["Code.ts", "Other.md"],
  })
  expect(link.isConnected).toBe(true)
  expect(reads).toHaveLength(before)

  files.delete("Other.md")
  await change({ removed: ["Other.md"] })
  await waitFor(() =>
    expect(
      screen
        .getByRole("link", { name: "Other" })
        .getAttribute("data-link-state"),
    ).toBe("missing"),
  )
})
