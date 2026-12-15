import { describe, expect, it } from "vitest"

import {
  createTauriWebPages,
  type WebPageEvent,
  type WebPageEventChannel,
} from "./web-pages.ts"

type Call = { command: string; args?: Record<string, unknown> }

function setup(reply: unknown = 7) {
  const calls: Call[] = []
  const channel: WebPageEventChannel = { onmessage: () => {} }
  const host = createTauriWebPages(
    async <T>(command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args })
      return (command === "web_page_open" ? reply : undefined) as T
    },
    () => channel,
  )
  return { host, calls, channel }
}

const bounds = { x: 10, y: 20, width: 300, height: 200 }

describe("the Tauri web page transport (issue #101)", () => {
  it("opens a child webview at a place, and says where its events go", async () => {
    const { host, calls, channel } = setup()
    const events: WebPageEvent[] = []

    await host.open({
      url: "https://example.com/",
      bounds,
      visible: true,
      onEvent: (event) => events.push(event),
    })

    expect(calls).toEqual([
      {
        command: "web_page_open",
        args: {
          url: "https://example.com/",
          x: 10,
          y: 20,
          width: 300,
          height: 200,
          visible: true,
          events: channel,
        },
      },
    ])
    channel.onmessage({ type: "title", title: "Example" })
    expect(events).toEqual([{ type: "title", title: "Example" }])
  })

  it("moves, shows, navigates and closes the webview it opened", async () => {
    const { host, calls } = setup(42)
    const page = await host.open({
      url: "https://example.com/",
      bounds,
      visible: false,
      onEvent: () => {},
    })
    calls.length = 0

    await page.setBounds({ x: 1, y: 2, width: 3, height: 4 })
    await page.setVisible(true)
    await page.navigate("https://example.org/")
    await page.back()
    await page.forward()
    await page.reload()
    await page.close()

    expect(calls).toEqual([
      {
        command: "web_page_set_bounds",
        args: { id: 42, x: 1, y: 2, width: 3, height: 4 },
      },
      { command: "web_page_set_visible", args: { id: 42, visible: true } },
      {
        command: "web_page_navigate",
        args: { id: 42, url: "https://example.org/" },
      },
      { command: "web_page_back", args: { id: 42 } },
      { command: "web_page_forward", args: { id: 42 } },
      { command: "web_page_reload", args: { id: 42 } },
      { command: "web_page_close", args: { id: 42 } },
    ])
  })

  it("rejects with the shell's message when it refuses", async () => {
    const host = createTauriWebPages(
      async () => {
        throw "Only http and https addresses open"
      },
      () => ({ onmessage: () => {} }),
    )

    await expect(
      host.open({ url: "file:///x", bounds, visible: true, onEvent: () => {} }),
    ).rejects.toThrow("Only http and https addresses open")
  })
})
