import type { Client } from "@rocky/client"
import { useEffect, useRef, useState } from "react"

import {
  FRAME_PROTOCOL,
  FrameCallError,
  type FrameHost,
  frameCsp,
  handleFrameCall,
  parseFrameRequest,
} from "./frame-api.ts"
import type { PluginManifest } from "./plugins.ts"
import { messageOf, TabError, TabLoading } from "./tab-state.tsx"
import type { Theme } from "./theme.ts"

/** What a frame was opened for. */
export type FrameContext =
  | { kind: "tool"; toolId: string }
  /** `readOnly`: the page only shows the file. */
  | { kind: "file"; path: string; readOnly?: boolean }

/**
 * The script every frame gets before the plugin's own: `window.rocky`, the
 * plugin's side of the message API (`frame-api.ts`). Plain script text, since
 * it runs inside the frame, not in the app.
 */
const BRIDGE = `(() => {
  const pending = new Map()
  const handlers = { init: [], theme: [] }
  const last = {}
  let next = 0
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++next
      pending.set(id, { resolve, reject })
      parent.postMessage({ rocky: ${FRAME_PROTOCOL}, id, method, params }, "*")
    })
  addEventListener("message", (event) => {
    const message = event.data
    if (event.source !== parent || !message || message.rocky !== ${FRAME_PROTOCOL}) return
    if (message.event) {
      last[message.event] = message
      for (const handler of handlers[message.event] || []) handler(message)
      return
    }
    const waiting = pending.get(message.id)
    if (!waiting) return
    pending.delete(message.id)
    if (message.error) {
      const error = new Error(message.error.message)
      error.code = message.error.code
      waiting.reject(error)
    } else waiting.resolve(message.result)
  })
  window.rocky = {
    protocol: ${FRAME_PROTOCOL},
    call,
    vault: {
      read: (path) => call("vault.read", { path }),
      readBytes: (path) => call("vault.readBytes", { path }),
      write: (path, text) => call("vault.write", { path, text }),
      writeBytes: (path, bytes) => call("vault.writeBytes", { path, bytes }),
    },
    clipboard: { writeText: (text) => call("clipboard.writeText", { text }) },
    shell: { openExternal: (url) => call("shell.openExternal", { url }) },
    // "init" ({ context, theme }) and "theme" ({ theme }); a handler added
    // late still hears the last message of its kind.
    on(event, handler) {
      if (!handlers[event]) return
      handlers[event].push(handler)
      if (last[event]) handler(last[event])
    },
  }
  parent.postMessage({ rocky: ${FRAME_PROTOCOL}, event: "ready" }, "*")
})()`

/** The folder of `entry` ("" at the plugin's root). */
function folderOf(path: string): string {
  const slash = path.lastIndexOf("/")
  return slash < 0 ? "" : path.slice(0, slash + 1)
}

/** `href` as a path inside the plugin's folder, or undefined when it is not one. */
function localPath(base: string, href: string): string | undefined {
  if (/^([a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(href)) return undefined
  const parts: string[] = []
  for (const part of `${base}${href.split(/[?#]/)[0]}`.split("/")) {
    if (part === "..") {
      if (parts.length === 0) {
        throw new Error(`"${href}" is outside the plugin folder`)
      }
      parts.pop()
    } else if (part !== "." && part !== "") parts.push(part)
  }
  return parts.join("/")
}

/**
 * The page a frame loads: the plugin's entry page with its own scripts and
 * stylesheets inlined (the frame has no origin to load them from), a
 * Content-Security-Policy for its permissions, and the `window.rocky`
 * bridge, both ahead of anything the plugin ships. Fails when the entry page
 * or a file it names is missing, or a path leaves the plugin's folder.
 */
export async function buildFrameDocument(options: {
  entry: string
  permissions: readonly string[]
  /** The text of a file in the plugin's folder, or null. */
  read: (path: string) => Promise<string | null>
}): Promise<string> {
  const { entry, permissions, read } = options
  const base = folderOf(entry)
  const source = await read(entry)
  if (source === null) {
    throw new Error(`The plugin has no ${entry} to show.`)
  }
  const doc = new DOMParser().parseFromString(source, "text/html")
  const readLocal = async (href: string) => {
    const path = localPath(base, href)
    if (path === undefined) return undefined
    const text = await read(path)
    if (text === null) throw new Error(`The plugin has no ${path}.`)
    return text
  }
  for (const script of doc.querySelectorAll("script[src]")) {
    const text = await readLocal(script.getAttribute("src") ?? "")
    if (text === undefined) continue
    script.removeAttribute("src")
    script.textContent = text.replaceAll("</script", "<\\/script")
  }
  for (const link of doc.querySelectorAll('link[rel~="stylesheet"][href]')) {
    const text = await readLocal(link.getAttribute("href") ?? "")
    if (text === undefined) continue
    const style = doc.createElement("style")
    style.textContent = text.replaceAll("</style", "<\\/style")
    link.replaceWith(style)
  }
  const bridge = doc.createElement("script")
  bridge.textContent = BRIDGE
  const policy = doc.createElement("meta")
  policy.setAttribute("http-equiv", "Content-Security-Policy")
  policy.setAttribute("content", frameCsp(permissions))
  doc.head.prepend(policy, bridge)
  return `<!doctype html>${doc.documentElement.outerHTML}`
}

/**
 * How long the host waits for a frame to acknowledge a flush request before
 * going on without it. A frame that hangs, or that has stopped listening, must
 * never keep its tab open for good.
 */
export const FRAME_FLUSH_TIMEOUT_MS = 2000

/**
 * What a frame can promise about the work it still holds. A page that keeps
 * edits behind a debounce announces `drawing.flushable` once it listens for
 * `drawing.flush` requests; the host then asks it to save before the frame is
 * removed and waits for `drawing.flushed` (with `error` when saving failed).
 * A page that never announces is never asked or waited for.
 */
const FLUSHABLE_EVENT = "drawing.flushable"
const FLUSH_EVENT = "drawing.flush"
const FLUSHED_EVENT = "drawing.flushed"

/**
 * A page that shows links of its own to notes or the web announces the one the
 * user pressed. Only a host that passes `onOpenLink` hears of it.
 */
const LINK_EVENT = "link.open"

/** A link pressed in a frame, exactly as the page has it: nothing is checked. */
export type FrameLink = {
  link: string
  /** Held with Ctrl or Cmd. */
  beside: boolean
  /** Held with Shift. */
  system: boolean
  /** Where it was pressed, on the app's page. */
  place: Pick<Element, "getBoundingClientRect">
}

function readFrameLink(
  data: Record<string, unknown>,
  frame: Element,
): FrameLink | undefined {
  const { link, beside, system, x, y } = data
  if (typeof link !== "string") return undefined
  const { left, top } = frame.getBoundingClientRect()
  const at = new DOMRect(left + (Number(x) || 0), top + (Number(y) || 0))
  return {
    link,
    beside: beside === true,
    system: system === true,
    place: { getBoundingClientRect: () => at },
  }
}

/** The files of a built-in plugin's page, by path inside its folder. */
export type FramePageFiles = Readonly<Record<string, string>>

export type PluginFrameProps = {
  plugin: PluginManifest
  client: Pick<
    Client,
    "readFile" | "writeFile" | "writeFileBytes" | "readPluginFile"
  >
  context: FrameContext
  theme: Theme
  /**
   * Where the page comes from when the plugin ships inside Rocky and so has
   * no folder in the vault; without it the page is read from the plugin's
   * folder in the vault (`readPluginFile`).
   */
  pageFiles?: () => Promise<FramePageFiles>
  /** Opens a link outside Rocky; a new browser tab by default. */
  openExternal?: (url: string) => Promise<void> | void
  /** The frame wrote the vault file at `path`. */
  onVaultWrite?: (path: string) => void
  /**
   * Hands over the frame's flush: it asks the page to save what it still
   * holds and resolves once the page says it has, or after
   * `FRAME_FLUSH_TIMEOUT_MS`; it rejects when the page reports a failure. A
   * frame that does not take part resolves at once. Called with `undefined`
   * when the frame goes away. The frame, and the vault bridge its save goes
   * through, stay in place until the caller removes this component.
   */
  registerFlush?: (flush: (() => Promise<void>) | undefined) => void
  /** Opens a link the user pressed in the page, once it is found safe. */
  onOpenLink?: (link: FrameLink) => void
}

/**
 * A `sandboxed-ui` plugin's page in a frame (ADR-0029). The frame has its own
 * origin (`sandbox` without `allow-same-origin`), so it cannot reach the app's
 * page, its storage or Tauri's IPC; its only way out is `postMessage`, and
 * each call is checked against the manifest's permissions.
 */
export function PluginFrame({
  plugin,
  client,
  context,
  theme,
  pageFiles,
  openExternal,
  onVaultWrite,
  registerFlush,
  onOpenLink,
}: PluginFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null)
  // Whether the page announced that it saves on request, and the requests
  // it has not answered yet.
  const flushable = useRef(false)
  const nextFlush = useRef(0)
  const flushing = useRef(
    new Map<string, { settle: (error?: string) => void }>(),
  )
  // The page built for one plugin entry and permission set (`pageKey`); a
  // result for another key is stale and is not shown.
  const [built, setBuilt] = useState<{
    key: string
    html?: string
    error?: string
  }>()
  // Which page the frame has finished loading: a large plugin takes a moment
  // to start, and the app's own loading state covers it until then.
  const [loadedPage, setLoadedPage] = useState<string>()
  // Counts the tries at building the page; a new one builds it again.
  const [attempt, setAttempt] = useState(0)
  // What a message handler reads without being re-created on every render.
  const live = useRef({
    client,
    context,
    theme,
    pageFiles,
    openExternal,
    onVaultWrite,
    registerFlush,
    onOpenLink,
  })
  useEffect(() => {
    live.current = {
      client,
      context,
      theme,
      pageFiles,
      openExternal,
      onVaultWrite,
      registerFlush,
      onOpenLink,
    }
  })

  useEffect(() => {
    const requests = flushing.current
    const flush = () =>
      new Promise<void>((resolve, reject) => {
        const target = frame.current?.contentWindow
        if (!flushable.current || !target) {
          resolve()
          return
        }
        const requestId = `flush-${++nextFlush.current}`
        const timer = setTimeout(() => settle(), FRAME_FLUSH_TIMEOUT_MS)
        function settle(error?: string) {
          clearTimeout(timer)
          requests.delete(requestId)
          if (error === undefined) resolve()
          else reject(new Error(error))
        }
        requests.set(requestId, { settle })
        target.postMessage(
          { rocky: FRAME_PROTOCOL, event: FLUSH_EVENT, requestId },
          "*",
        )
      })
    live.current.registerFlush?.(flush)
    return () => {
      live.current.registerFlush?.(undefined)
      // Nothing is left to answer: whoever waits goes on.
      for (const request of requests.values()) request.settle()
    }
  }, [])

  const { id, entry = "index.html", permissions } = plugin
  const permissionsKey = permissions.join("\0")
  const pageKey = `${id}\0${entry}\0${permissionsKey}\0${attempt}`
  useEffect(() => {
    let current = true
    const source = live.current.pageFiles
    const reader = source
      ? source().then((files) => async (path: string) => files[path] ?? null)
      : Promise.resolve((path: string) =>
          live.current.client.readPluginFile(id, path),
        )
    reader
      .then((read) =>
        buildFrameDocument({
          entry,
          permissions: permissionsKey ? permissionsKey.split("\0") : [],
          read,
        }),
      )
      .then(
        (html) => current && setBuilt({ key: pageKey, html }),
        (cause: unknown) =>
          current &&
          setBuilt({
            key: pageKey,
            error: messageOf(cause),
          }),
      )
    return () => {
      current = false
    }
  }, [id, entry, permissionsKey, pageKey])

  useEffect(() => {
    const host: FrameHost = {
      permissions: permissionsKey ? permissionsKey.split("\0") : [],
      readFile: (path) => live.current.client.readFile(path),
      async writeFile(path, text) {
        await live.current.client.writeFile(path, text)
        live.current.onVaultWrite?.(path)
      },
      async writeFileBytes(path, bytes) {
        await live.current.client.writeFileBytes(path, bytes)
        live.current.onVaultWrite?.(path)
      },
      writeClipboard: (text) => navigator.clipboard.writeText(text),
      async openExternal(url) {
        const open = live.current.openExternal
        if (open) await open(url)
        else window.open(url, "_blank", "noopener,noreferrer")
      },
    }
    const reply = (message: unknown) =>
      frame.current?.contentWindow?.postMessage(message, "*")
    const onMessage = (event: MessageEvent) => {
      // Only the plugin's own frame is heard: the sandboxed frame's origin is
      // opaque, so the window it came from is the one thing to check.
      if (!frame.current || event.source !== frame.current.contentWindow) {
        return
      }
      const data: unknown = event.data
      const announced =
        typeof data === "object" &&
        data !== null &&
        (data as { rocky?: unknown }).rocky === FRAME_PROTOCOL
          ? (data as Record<string, unknown>)
          : undefined
      if (announced?.event === FLUSHABLE_EVENT) {
        flushable.current = true
        return
      }
      if (announced?.event === FLUSHED_EVENT) {
        if (typeof announced.requestId !== "string") return
        flushing.current
          .get(announced.requestId)
          ?.settle(
            announced.error === undefined
              ? undefined
              : typeof announced.error === "string"
                ? announced.error
                : "The page did not say why.",
          )
        return
      }
      if (announced?.event === LINK_EVENT) {
        const link = readFrameLink(announced, frame.current)
        const open = live.current.onOpenLink
        if (!link || !open) return
        // A press in the frame gives the app no focus event of its own, so its
        // panel does not know it is the one in use, where the link opens.
        frame.current.dispatchEvent(
          new FocusEvent("focusin", { bubbles: true }),
        )
        open(link)
        return
      }
      if (announced?.event === "ready") {
        // A new page announces itself again, if it saves on request.
        flushable.current = false
        reply({
          rocky: FRAME_PROTOCOL,
          event: "init",
          context: live.current.context,
          theme: live.current.theme,
        })
        return
      }
      const request = parseFrameRequest(data)
      if (!request) return
      handleFrameCall(request.method, request.params, host).then(
        (result) => reply({ rocky: FRAME_PROTOCOL, id: request.id, result }),
        (cause: unknown) =>
          reply({
            rocky: FRAME_PROTOCOL,
            id: request.id,
            error: {
              code: cause instanceof FrameCallError ? cause.code : "failed",
              message: cause instanceof Error ? cause.message : String(cause),
            },
          }),
      )
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [permissionsKey])

  // The page is told when the theme changes.
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(
      { rocky: FRAME_PROTOCOL, event: "theme", theme },
      "*",
    )
  }, [theme])

  const page = built?.key === pageKey ? built : undefined
  if (page && page.html === undefined) {
    return (
      <TabError
        title={`${plugin.name} could not be shown`}
        detail={page.error ?? ""}
        onRetry={() => {
          setAttempt((count) => count + 1)
        }}
      />
    )
  }
  return (
    <div className="bg-background relative size-full">
      {page && (
        <iframe
          ref={frame}
          title={plugin.name}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={page.html}
          onLoad={() => setLoadedPage(pageKey)}
          className="block size-full border-0 bg-transparent"
        />
      )}
      {loadedPage !== pageKey && <TabLoading />}
    </div>
  )
}
