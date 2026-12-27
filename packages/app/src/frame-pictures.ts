import type { FramePageFiles } from "./plugin-frame.tsx"
import { buildFrameDocument } from "./plugin-frame.tsx"
import { FRAME_PROTOCOL } from "./frame-api.ts"

/** A picture as SVG, for a light page and for a dark one. */
export type FramePicture = { light: string; dark: string }

/**
 * Draws a text, or says that there is nothing in it to draw. One that is no
 * longer `wanted` when its turn comes is not drawn, and fails.
 */
export type DrawPicture = (
  text: string,
  wanted?: () => boolean,
) => Promise<FramePicture | "empty">

/** How long the page that draws is kept for another picture. */
const IDLE_MS = 30_000
/** A page that does not answer by now is given up. */
const TIMEOUT_MS = 30_000
/** Pictures kept, so that a preview drawn again shows them at once. */
const KEPT = 40

type Request = {
  text: string
  /** Whether each of those who asked for it still wants it. */
  wanted: (() => boolean)[]
  resolve: (picture: FramePicture | "empty") => void
  reject: (cause: Error) => void
}

/**
 * Draws texts as pictures in a page of its own: a sandboxed frame out of sight
 * (ADR-0029), opened for the first text and removed once none has been asked
 * for in a while. The page says `picture.exports` when it is ready, and answers
 * each `picture.export`. Nothing it runs reaches the app or the network.
 */
export function framePictures(
  pageFiles: () => Promise<FramePageFiles>,
): DrawPicture {
  const kept = new Map<
    string,
    { picture: Promise<FramePicture | "empty">; request: Request }
  >()
  // One is drawn at a time, so that a slow one is known, and fails alone.
  const queue: Request[] = []
  let drawing: { id: string; request: Request } | undefined
  let next = 0
  let frame: HTMLIFrameElement | undefined
  let serving = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const close = () => {
    clearTimeout(timer)
    window.removeEventListener("message", onMessage)
    frame?.remove()
    frame = undefined
    serving = false
  }

  const giveUp = (cause: Error) => {
    const failed = drawing?.request ?? queue.shift()
    drawing = undefined
    close()
    failed?.reject(cause)
    draw()
  }

  const forget = (request: Request) => {
    if (kept.get(request.text)?.request === request) kept.delete(request.text)
  }

  /** Lets go of those that nobody waits for: a note scrolled past them. */
  const dropUnwanted = () => {
    for (const request of queue.splice(0))
      if (request.wanted.some((wanted) => wanted())) queue.push(request)
      else {
        // At once: whoever asks from now on is not to be given this failure.
        forget(request)
        request.reject(new Error("The picture is no longer wanted."))
      }
  }

  /** Has the next one drawn, in a page that is opened when there is none. */
  function draw() {
    if (drawing) return
    clearTimeout(timer)
    dropUnwanted()
    if (queue.length === 0) {
      timer = setTimeout(close, IDLE_MS)
      return
    }
    timer = setTimeout(
      () => giveUp(new Error("The page that draws it did not answer.")),
      TIMEOUT_MS,
    )
    if (!frame) void open().catch(giveUp)
    const request = serving ? queue.shift() : undefined
    if (!request) return
    drawing = { id: String(++next), request }
    frame?.contentWindow?.postMessage(
      {
        rocky: FRAME_PROTOCOL,
        event: "picture.export",
        requestId: drawing.id,
        text: request.text,
      },
      "*",
    )
  }

  function onMessage({ source, data }: MessageEvent) {
    if (!frame || source !== frame.contentWindow) return
    if (data?.rocky !== FRAME_PROTOCOL) return
    if (data.event === "ready")
      frame.contentWindow?.postMessage(
        {
          rocky: FRAME_PROTOCOL,
          event: "init",
          context: { kind: "export" },
          theme: "light",
        },
        "*",
      )
    else if (data.event === "picture.exports") {
      serving = true
      draw()
    } else if (
      data.event === "picture.exported" &&
      drawing?.id === data.requestId
    ) {
      const request = drawing?.request
      drawing = undefined
      const { light, dark, empty, error } = data
      if (empty === true) request?.resolve("empty")
      else if (typeof light === "string" && typeof dark === "string")
        request?.resolve({ light, dark })
      else request?.reject(new Error(String(error)))
      draw()
    }
  }

  async function open() {
    const element = document.createElement("iframe")
    frame = element
    element.setAttribute("sandbox", "allow-scripts")
    element.referrerPolicy = "no-referrer"
    element.setAttribute("aria-hidden", "true")
    element.tabIndex = -1
    element.style.cssText =
      "position:fixed;inset:0 auto auto 0;width:800px;height:600px;border:0;visibility:hidden"
    window.addEventListener("message", onMessage)
    const files = await pageFiles()
    const html = await buildFrameDocument({
      entry: "index.html",
      permissions: [],
      read: async (path) => files[path] ?? null,
      builtIn: true,
    })
    if (frame !== element) return
    element.srcdoc = html
    document.body.append(element)
  }

  return (text, wanted = () => true) => {
    const known = kept.get(text)
    if (known) {
      known.request.wanted.push(wanted)
      return known.picture
    }
    const request: Request = {
      text,
      wanted: [wanted],
      resolve: () => {},
      reject: () => {},
    }
    const picture = new Promise<FramePicture | "empty">((resolve, reject) => {
      Object.assign(request, { resolve, reject })
    })
    kept.set(text, { picture, request })
    // A failure may pass.
    picture.catch(() => forget(request))
    queue.push(request)
    draw()
    if (kept.size > KEPT) kept.delete(kept.keys().next().value ?? "")
    return picture
  }
}
