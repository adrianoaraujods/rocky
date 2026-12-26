import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  buildFrameDocument,
  FRAME_FLUSH_TIMEOUT_MS,
  FRAME_LOADED_TIMEOUT_MS,
  type FrameLink,
  PluginFrame,
  StillSavingError,
} from "./plugin-frame.tsx"
import { type PluginManifest, validatePluginManifest } from "./plugins.ts"
import { framePort } from "./test-frame.ts"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const plugin = (permissions: string[] = []): PluginManifest =>
  validatePluginManifest({
    id: "board",
    name: "Board",
    version: "1.0.0",
    apiVersion: 1,
    platforms: ["desktop", "web", "android"],
    tier: "sandboxed-ui",
    permissions,
    contributes: {
      documentTypes: [],
      tools: [
        { id: "board", name: "Board", defaultEdge: "right", view: "frame" },
      ],
    },
  })

const FILES: Record<string, string> = {
  "index.html": `<!doctype html><html><head><title>Board</title>
<link rel="stylesheet" href="ui/style.css"><script src="ui/app.js"></script></head>
<body><p id="x">hi</p><script>window.inline = 1</script></body></html>`,
  "ui/style.css": "p { color: red }",
  "ui/app.js": "window.app = '</script><b>'",
}

const readPluginFile = async (_id: string, path: string) => FILES[path] ?? null

describe("the frame's page", () => {
  it("inlines the plugin's own scripts and styles and sets a policy first", async () => {
    const html = await buildFrameDocument({
      entry: "index.html",
      permissions: ["network:api.example.com"],
      read: (path) => readPluginFile("board", path),
    })

    const doc = new DOMParser().parseFromString(html, "text/html")
    const head = [...doc.head.children]
    expect(head[0]?.tagName).toBe("META")
    expect(head[0]?.getAttribute("http-equiv")).toBe("Content-Security-Policy")
    expect(head[0]?.getAttribute("content")).toContain(
      "connect-src https://api.example.com",
    )
    // The bridge comes before any script of the plugin's.
    expect(head[1]?.textContent).toContain("window.rocky")
    expect(doc.querySelector("script[src]")).toBeNull()
    expect(doc.querySelector("link[rel=stylesheet]")).toBeNull()
    expect(html).toContain("p { color: red }")
    expect(html).toContain("window.app =")
    expect(html).toContain("window.inline = 1")
    // Script text cannot close its own element.
    expect(doc.querySelectorAll("script")).toHaveLength(3)
  })

  it("resolves a script against the entry page's folder", async () => {
    const read = vi.fn<(path: string) => Promise<string | null>>(
      async (path) =>
        path === "ui/index.html"
          ? '<html><head><script src="app.js"></script></head></html>'
          : path === "ui/app.js"
            ? "window.ok = 1"
            : null,
    )
    const html = await buildFrameDocument({
      entry: "ui/index.html",
      permissions: [],
      read,
    })
    expect(html).toContain("window.ok = 1")
    expect(read).toHaveBeenCalledWith("ui/app.js")
  })

  it("never reads outside the plugin's folder", async () => {
    const read = vi.fn<(path: string) => Promise<string | null>>(
      async (path) =>
        path === "index.html"
          ? '<html><head><script src="../../note.typ"></script></head></html>'
          : "stolen",
    )
    await expect(
      buildFrameDocument({ entry: "index.html", permissions: [], read }),
    ).rejects.toThrow(/outside the plugin folder/)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it("fails with the plugin's missing file named", async () => {
    await expect(
      buildFrameDocument({
        entry: "index.html",
        permissions: [],
        read: async (path) => (path === "ui/style.css" ? null : FILES[path]),
      }),
    ).rejects.toThrow(/ui\/style\.css/)
    await expect(
      buildFrameDocument({
        entry: "missing.html",
        permissions: [],
        read: async () => null,
      }),
    ).rejects.toThrow(/missing\.html/)
  })
})

function client(files: Record<string, string> = {}) {
  const written: [string, string][] = []
  const writtenBytes: [string, number[]][] = []
  return {
    client: {
      readPluginFile: readPluginFile as (
        id: string,
        path: string,
      ) => Promise<string | null>,
      readFile: async (path: string) =>
        path in files ? new TextEncoder().encode(files[path]) : null,
      writeFile: async (path: string, text: string) => {
        written.push([path, text])
      },
      writeFileBytes: async (path: string, bytes: Uint8Array) => {
        writtenBytes.push([path, [...bytes]])
      },
    },
    written,
    writtenBytes,
  }
}

async function mounted(
  manifest: PluginManifest,
  fake = client(),
  extra: Partial<Parameters<typeof PluginFrame>[0]> = {},
) {
  render(
    <PluginFrame
      plugin={manifest}
      client={fake.client}
      context={{ kind: "tool", toolId: "board" }}
      theme="light"
      {...extra}
    />,
  )
  const frame = await screen.findByTitle("Board")
  return frame as HTMLIFrameElement
}

function send(
  frame: HTMLIFrameElement,
  data: unknown,
  source?: Window | null,
  ports: MessagePort[] = [],
) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data,
      source: source === undefined ? frame.contentWindow : source,
      ports,
    }),
  )
}

/** The page's end of the bridge, as `BRIDGE` sets it up when it starts. */
function connect(frame: HTMLIFrameElement) {
  const { port, heard, call } = framePort()
  send(frame, { rocky: 1, event: "ready" }, undefined, [port])
  return { heard, call }
}

describe("the frame (a plugin of the sandboxed-ui tier)", () => {
  it("runs in a sandbox that gives it no way to the app's page", async () => {
    const frame = await mounted(plugin())

    // `allow-scripts` alone: no `allow-same-origin` (so the frame has its own
    // origin and cannot read the page, its storage or Tauri's IPC), no
    // top-navigation, popups, forms or modals.
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer")
    expect(frame.getAttribute("src")).toBeNull()
    expect(frame.srcdoc).toContain("Content-Security-Policy")
  })

  it("answers a call the manifest permits, to the frame that made it", async () => {
    const fake = client({ "Notes/a.txt": "hello" })
    const frame = await mounted(plugin(["vault:read"]), fake)
    const page = connect(frame)

    page.call({
      rocky: 1,
      id: 7,
      method: "vault.read",
      params: { path: "Notes/a.txt" },
    })

    await waitFor(() =>
      expect(page.heard).toHaveBeenCalledWith({
        rocky: 1,
        id: 7,
        result: "hello",
      }),
    )
  })

  it("refuses a call the manifest does not permit", async () => {
    const fake = client({ "Notes/a.txt": "hello" })
    const frame = await mounted(plugin(["vault:write"]), fake)
    const page = connect(frame)

    page.call({
      rocky: 1,
      id: 8,
      method: "vault.read",
      params: { path: "Notes/a.txt" },
    })

    await waitFor(() =>
      expect(page.heard).toHaveBeenCalledWith({
        rocky: 1,
        id: 8,
        error: {
          code: "permission-denied",
          message: expect.stringContaining("vault:read"),
        },
      }),
    )
  })

  it("has the user pick a link, and gets the focus back with the answer", async () => {
    let answer: ((picked: null) => void) | undefined
    const promise = new Promise<null>((resolve) => {
      answer = resolve
    })
    const onPickLink = vi.fn<(signal: AbortSignal) => Promise<null>>(
      () => promise,
    )
    const frame = await mounted(plugin(["link-picker"]), client(), {
      onPickLink,
    })
    const page = connect(frame)

    page.call({ rocky: 1, id: 9, method: "links.pick" })
    await waitFor(() => expect(onPickLink).toHaveBeenCalled())
    expect(document.activeElement).not.toBe(frame)
    answer?.(null)

    await waitFor(() =>
      expect(page.heard).toHaveBeenCalledWith({
        rocky: 1,
        id: 9,
        result: null,
      }),
    )
    expect(document.activeElement).toBe(frame)
  })

  it("closes the picker of a page that goes", async () => {
    const onPickLink = vi.fn<(signal: AbortSignal) => Promise<null>>(
      () => new Promise(() => {}),
    )
    const frame = await mounted(plugin(["link-picker"]), client(), {
      onPickLink,
    })
    connect(frame).call({ rocky: 1, id: 9, method: "links.pick" })
    await waitFor(() => expect(onPickLink).toHaveBeenCalled())
    expect(onPickLink.mock.calls[0]?.[0].aborted).toBe(false)

    cleanup()
    expect(onPickLink.mock.calls[0]?.[0].aborted).toBe(true)
  })

  it("writes through the vault and tells the app", async () => {
    const fake = client()
    const onVaultWrite = vi.fn<(path: string) => void>()
    const frame = await mounted(plugin(["vault:write"]), fake, { onVaultWrite })
    const page = connect(frame)

    page.call({
      rocky: 1,
      id: 1,
      method: "vault.write",
      params: { path: "a.txt", text: "x" },
    })

    await waitFor(() => expect(fake.written).toEqual([["a.txt", "x"]]))
    await waitFor(() => expect(onVaultWrite).toHaveBeenCalledWith("a.txt"))
  })

  it("keeps what was saved in a file after the page read it", async () => {
    const files = { "a.txt": "First.\n\nLast.\n" }
    const fake = client(files)
    const frame = await mounted(plugin(["vault:read", "vault:write"]), fake)
    const page = connect(frame)
    const params = { path: "a.txt" }
    page.call({ rocky: 1, id: 1, method: "vault.read", params })
    await waitFor(() => expect(page.heard).toHaveBeenCalled())
    files["a.txt"] += "Typed."

    page.call({
      rocky: 1,
      id: 2,
      method: "vault.write",
      params: { ...params, text: "Stamped.\n\nLast.\n" },
    })
    await waitFor(() =>
      expect(fake.written).toEqual([["a.txt", "Stamped.\n\nLast.\nTyped."]]),
    )
  })

  it("writes a file's bytes through the vault and tells the app", async () => {
    const fake = client()
    const onVaultWrite = vi.fn<(path: string) => void>()
    const frame = await mounted(plugin(["vault:write"]), fake, { onVaultWrite })
    const page = connect(frame)

    page.call({
      rocky: 1,
      id: 1,
      method: "vault.writeBytes",
      params: {
        path: "Budget.xlsx",
        bytes: new Uint8Array([0x50, 0x4b, 0xff]),
      },
    })

    await waitFor(() =>
      expect(fake.writtenBytes).toEqual([["Budget.xlsx", [0x50, 0x4b, 0xff]]]),
    )
    await waitFor(() =>
      expect(onVaultWrite).toHaveBeenCalledWith("Budget.xlsx"),
    )
  })

  it("ignores messages from anything but its own frame", async () => {
    const fake = client({ "a.txt": "secret" })
    const read = vi.spyOn(fake.client, "readFile")
    const frame = await mounted(plugin(["vault:read"]), fake)
    const post = vi.spyOn(frame.contentWindow as Window, "postMessage")
    const otherPost = vi.spyOn(window, "postMessage")

    // Not even its own frame can call but through the page's port.
    for (const source of [window, null, undefined]) {
      send(
        frame,
        { rocky: 1, id: 2, method: "vault.read", params: { path: "a.txt" } },
        source,
      )
    }
    send(frame, "not a request")
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(post).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(otherPost).not.toHaveBeenCalled()
  })

  it("tells the frame what opened it once it says it is ready", async () => {
    const frame = await mounted(plugin(), client(), {
      context: { kind: "file", path: "Draw/a.board" },
      theme: "dark",
    })

    const page = connect(frame)

    await waitFor(() =>
      expect(page.heard).toHaveBeenCalledWith({
        rocky: 1,
        event: "init",
        context: { kind: "file", path: "Draw/a.board" },
        theme: "dark",
        linkColors: expect.any(Object),
      }),
    )
  })

  it("shows a built-in plugin's page from its own files, not the vault's", async () => {
    const fake = client()
    const readFromVault = vi.spyOn(fake.client, "readPluginFile")
    const frame = await mounted(plugin(), fake, {
      pageFiles: async () => ({
        "index.html":
          '<html><head><script src="app.js"></script></head></html>',
        "app.js": "window.builtIn = 1",
      }),
    })

    // The page is sent its script once the app knows that it has loaded.
    expect(frame.srcdoc).not.toContain("window.builtIn")
    const page = connect(frame)
    expect(page.heard).toHaveBeenCalledTimes(1)
    page.call({ rocky: 1, event: "loaded" })
    expect(page.heard).toHaveBeenCalledTimes(2)
    expect(page.heard).toHaveBeenLastCalledWith({
      rocky: 1,
      event: "scripts",
      scripts: ["window.builtIn = 1"],
    })
    expect(readFromVault).not.toHaveBeenCalled()
  })

  it("says that a built-in plugin's page is loading until it has started", async () => {
    const frame = await mounted(plugin(), client(), {
      pageFiles: async () => ({
        "index.html": '<script src="app.js"></script>',
        "app.js": "window.builtIn = 1",
      }),
    })
    const page = connect(frame)
    fireEvent.load(frame)
    page.call({ rocky: 1, event: "loaded" })
    expect((await screen.findByRole("status")).textContent).toBe("Loading…")

    page.call({ rocky: 1, event: "started" })
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull())
  })

  it("says why a built-in plugin's page could not be loaded", async () => {
    const fake = client()
    render(
      <PluginFrame
        plugin={plugin()}
        client={fake.client}
        context={{ kind: "tool", toolId: "board" }}
        theme="light"
        pageFiles={async () => {
          throw new Error("the chunk did not load")
        }}
      />,
    )

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /the chunk did not load/,
    )
  })

  it("says why a plugin's page could not be loaded", async () => {
    const fake = client()
    fake.client.readPluginFile = async () => null
    render(
      <PluginFrame
        plugin={plugin()}
        client={fake.client}
        context={{ kind: "tool", toolId: "board" }}
        theme="light"
      />,
    )

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /index\.html/,
    )
    expect(screen.queryByTitle("Board")).toBeNull()
  })
})

describe("flushing the frame before it goes away", () => {
  type Flush = () => Promise<void>

  async function flushable(announce = true) {
    let flush: Flush | undefined
    const frame = await mounted(plugin(["vault:write"]), client(), {
      registerSaves: (registered) => {
        flush = registered?.flush
      },
    })
    const post = vi.spyOn(frame.contentWindow as Window, "postMessage")
    connect(frame)
    if (announce) send(frame, { rocky: 1, event: "drawing.flushable" })
    return {
      frame,
      post,
      flush: () => (flush as Flush)(),
      has: () => flush !== undefined,
      requestId: () => {
        const request = post.mock.calls
          .map(([message]) => message as { event?: string; requestId?: string })
          .find((message) => message.event === "drawing.flush")
        return request?.requestId as string
      },
    }
  }

  it("asks the page to flush and waits for its acknowledgment", async () => {
    const page = await flushable()
    let done = false
    const flushing = page.flush().then(() => {
      done = true
    })

    expect(page.post).toHaveBeenCalledWith(
      {
        rocky: 1,
        event: "drawing.flush",
        requestId: expect.any(String),
      },
      "*",
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(done).toBe(false)

    send(page.frame, {
      rocky: 1,
      event: "drawing.flushed",
      requestId: page.requestId(),
    })
    await flushing
    expect(done).toBe(true)
  })

  it("keeps serving the page's writes while it waits, and ignores another request's ack", async () => {
    const fake = client()
    let flush: Flush | undefined
    const frame = await mounted(plugin(["vault:write"]), fake, {
      registerSaves: (registered) => {
        flush = registered?.flush
      },
    })
    const post = vi.spyOn(frame.contentWindow as Window, "postMessage")
    const page = connect(frame)
    send(frame, { rocky: 1, event: "drawing.flushable" })
    let done = false
    const flushing = (flush as Flush)().then(() => {
      done = true
    })

    // The page's final save arrives after the request.
    page.call({
      rocky: 1,
      id: 3,
      method: "vault.write",
      params: { path: "a.board", text: "last" },
    })
    await waitFor(() => expect(fake.written).toEqual([["a.board", "last"]]))
    await waitFor(() =>
      expect(page.heard).toHaveBeenCalledWith(
        expect.objectContaining({ rocky: 1, id: 3 }),
      ),
    )
    send(frame, { rocky: 1, event: "drawing.flushed", requestId: "other" })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(done).toBe(false)

    const request = post.mock.calls
      .map(([message]) => message as { event?: string; requestId: string })
      .find((message) => message.event === "drawing.flush")
    const requestId = request?.requestId as string
    send(frame, { rocky: 1, event: "drawing.flushed", requestId })
    await flushing
  })

  it("ignores an acknowledgment that does not come from its own frame", async () => {
    const page = await flushable()
    let done = false
    const flushing = page.flush().then(() => {
      done = true
    })
    send(
      page.frame,
      {
        rocky: 1,
        event: "drawing.flushed",
        requestId: page.requestId(),
      },
      window,
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(done).toBe(false)
    send(page.frame, {
      rocky: 1,
      event: "drawing.flushed",
      requestId: page.requestId(),
    })
    await flushing
  })

  it("rejects with the page's reason when it could not save", async () => {
    const page = await flushable()
    const flushing = page.flush()
    send(page.frame, {
      rocky: 1,
      event: "drawing.flushed",
      requestId: page.requestId(),
      error: "disk full",
    })
    await expect(flushing).rejects.toThrow("disk full")
  })

  /** A flush the page did not answer in time, with its reason. */
  async function stalled() {
    const page = await flushable()
    vi.useFakeTimers()
    let cause: unknown
    const flushing = page.flush().catch((error: unknown) => {
      cause = error
    })
    await act(() => vi.advanceTimersByTimeAsync(FRAME_FLUSH_TIMEOUT_MS - 1))
    expect(cause).toBeUndefined()
    await act(() => vi.advanceTimersByTimeAsync(1))
    await flushing
    vi.useRealTimers()
    expect(cause).toBeInstanceOf(StillSavingError)
    return { ...page, saved: (cause as StillSavingError).saved }
  }

  it("fails, and says so in the tab, when the page has not saved in time", async () => {
    const { frame, saved, requestId } = await stalled()
    expect(screen.getByRole("alert").textContent).toMatch(/Still being saved/)
    // The frame is where it was, or its page would load again.
    expect(frame.isConnected).toBe(true)

    act(() =>
      send(frame, {
        rocky: 1,
        event: "drawing.flushed",
        requestId: requestId(),
      }),
    )
    await saved
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("tells of a save that fails after its time", async () => {
    const { frame, saved, requestId } = await stalled()
    act(() =>
      send(frame, {
        rocky: 1,
        event: "drawing.flushed",
        requestId: requestId(),
        error: "disk full",
      }),
    )
    await expect(saved).rejects.toThrow("disk full")
  })

  it("no longer waits for a page that another one replaced", async () => {
    const { frame, saved } = await stalled()
    const { parentElement } = frame
    // Elsewhere on the app's page, where the browser loads it anew.
    act(() => {
      parentElement?.append(frame)
      fireEvent.load(frame)
    })
    await saved
    expect(screen.queryByText(/Still being saved/)).toBeNull()
  })

  it("shows why a save of the page's own failed, until one does not", async () => {
    const { frame } = await flushable()
    const saves = (state: object) =>
      act(() => send(frame, { rocky: 1, event: "drawing.saves", ...state }))
    saves({ unsaved: true })
    expect(screen.queryByRole("alert")).toBeNull()
    saves({ unsaved: true, error: "disk full" })
    expect(screen.getByRole("alert").textContent).toBe(
      "Could not save: disk full. Your edits are still in this tab.",
    )
    saves({ unsaved: false })
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("lets the edits of a page that hangs be dropped", async () => {
    const { frame, saved, flush } = await stalled()
    fireEvent.click(screen.getByRole("button", { name: "Discard" }))
    await saved
    await waitFor(() => expect(frame.isConnected).toBe(false))
    expect(await screen.findByTitle("Board")).toBeTruthy()
    expect(screen.queryByText(/Still being saved/)).toBeNull()
    // The new page has nothing to save yet.
    await flush()
  })

  it("does not ask or wait for a page that never said it saves on request", async () => {
    const page = await flushable(false)
    await page.flush()
    expect(page.post).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: "drawing.flush" }),
      "*",
    )
  })

  it("stops waiting when the frame is removed, and withdraws its flush", async () => {
    const page = await flushable()
    const flushing = page.flush()
    cleanup()
    await flushing
    expect(page.has()).toBe(false)
  })
})

async function closed() {
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Board was closed",
  )
}

describe("when another page takes the place of the plugin's", () => {
  const call = { rocky: 1, id: 1, method: "vault.read", params: { path: "a" } }

  it.each<[string, (frame: HTMLIFrameElement) => void]>([
    ["loads", (frame) => fireEvent.load(frame)],
    ["says it is ready", connect],
  ])(
    "removes the frame and its bridge once a second one %s",
    async (_, arrive) => {
      const fake = client({ a: "secret" })
      const read = vi.spyOn(fake.client, "readFile")
      const frame = await mounted(plugin(["vault:read"]), fake)
      const page = connect(frame)
      page.call({ rocky: 1, event: "loaded" })
      fireEvent.load(frame)
      page.call(call)
      await waitFor(() => expect(read).toHaveBeenCalledOnce())

      arrive(frame)
      await closed()
      expect(screen.queryByTitle("Board")).toBeNull()
      page.call(call)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(read).toHaveBeenCalledOnce()

      fireEvent.click(screen.getByRole("button", { name: "Try again" }))
      expect(await screen.findByTitle("Board")).toBeTruthy()
    },
  )

  it("removes it when the plugin's own page never loaded", async () => {
    const frame = await mounted(plugin())
    connect(frame)
    vi.useFakeTimers()
    fireEvent.load(frame)
    await act(() => vi.advanceTimersByTimeAsync(FRAME_LOADED_TIMEOUT_MS))
    expect(screen.getByRole("alert").textContent).toContain("Board was closed")
  })

  it("stops waiting for the edits of a page that is gone", async () => {
    let flush: (() => Promise<void>) | undefined
    const frame = await mounted(plugin(), client(), {
      registerSaves: (registered) => {
        flush ??= registered?.flush
      },
    })
    connect(frame)
    send(frame, { rocky: 1, event: "drawing.flushable" })
    const flushing = flush?.()
    fireEvent.load(frame)
    fireEvent.load(frame)
    await expect(flushing).resolves.toBeUndefined()
    await closed()
  })
})

describe("while a frame's page is not there", () => {
  it("covers a page that is still starting, until it has loaded", async () => {
    const frame = await mounted(plugin())
    expect(await screen.findByRole("status")).toBeTruthy()
    fireEvent.load(frame)
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("says why a page could not be built and builds it again on request", async () => {
    let broken = true
    render(
      <PluginFrame
        plugin={plugin()}
        client={{
          ...client().client,
          readPluginFile: async (id, path) =>
            broken ? null : readPluginFile(id, path),
        }}
        context={{ kind: "tool", toolId: "board" }}
        theme="dark"
      />,
    )
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Board could not be shown",
    )
    broken = false
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByTitle("Board")).toBeTruthy()
  })
})

const press = async (onOpenLink?: (link: FrameLink) => void) => {
  const frame = await mounted(plugin(), client(), { onOpenLink })
  connect(frame)
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 50, 400, 300),
  )
  return (data: unknown) => send(frame, data)
}

describe("a link pressed in a frame's page", () => {
  const message = { rocky: 1, event: "link.open", link: "[[A]]", x: 5, y: 7 }

  it("is handed to the host, with its place on the app's page", async () => {
    const opened = vi.fn<(link: FrameLink) => void>()
    const say = await press(opened)
    say({ ...message, beside: true })
    expect(opened).toHaveBeenCalledOnce()
    const [link] = opened.mock.calls[0] ?? []
    expect(link).toMatchObject({ link: "[[A]]", beside: true, system: false })
    expect(link?.place.getBoundingClientRect()).toMatchObject({
      left: 105,
      bottom: 57,
    })
    say({ ...message, link: 3 })
    expect(opened).toHaveBeenCalledOnce()
  })

  it("does nothing without a host that opens links", async () => {
    const say = await press()
    expect(() => say(message)).not.toThrow()
  })
})
