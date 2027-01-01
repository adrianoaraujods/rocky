/**
 * The app's windows, for a shell that can have more than one on a vault
 * (ADR-0046): `main`, and those opened beside it, each with an app page of its
 * own. The pages talk with messages, which reach each window in the order they
 * were sent. Only the desktop shell has them
 * (`apps/tauri/src-tauri/src/windows.rs`; keep the two in step).
 */
import { invoke as tauriInvoke } from "@tauri-apps/api/core"
import { emit, listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"

import type { Invoke } from "./web-pages.ts"

/** Where a window is, in the desktop's own pixels. */
export interface WindowPlace {
  width: number
  height: number
  /** Missing where the desktop does not tell, as on Wayland. */
  x?: number
  y?: number
  maximized: boolean
}

/** A place on the desktop, as a page counts it. */
export interface PointedAt {
  /** The other window that is there, if one is. */
  window?: string
  /** From the corner of that window's page, or else of the desktop. */
  x: number
  y: number
}

export interface WindowsHost {
  /** This window's name. */
  readonly name: string
  /**
   * Whether what is dragged out of a window has to be dragged by the desktop,
   * with `dragTab`: on Wayland, where no window knows where another is. Else
   * the page goes on with it, and `pointedAt` tells what is there.
   */
  readonly dragsByDesktop: boolean
  /** Opens the window `name`, which only the main one may. */
  open(name: string, place?: WindowPlace): Promise<void>
  /** Closes the window `name` at once: it is not asked. For the main one. */
  closeWindow(name: string): Promise<void>
  /** The other windows that listen. */
  others(): Promise<string[]>
  /** Sends `message`, plain data, to the window `to`, or to all the others. */
  tell(message: unknown, to?: string): void
  /**
   * Sends `message` to the window `to`, and resolves to what its listener
   * gives; undefined when it closes first, or is not there. Rejects with what
   * that throws.
   */
  ask(message: unknown, to: string): Promise<unknown>
  /**
   * Has `onMessage` get what the others send, and what they sent before there
   * was one. There is one at a time.
   */
  listen(onMessage: (message: unknown, from: string) => unknown): () => void
  /** Reports each window that closed, by name. */
  watchClosed(onClosed: (name: string) => void): () => void
  /** Brings this window before the others, as far as the desktop lets it. */
  focus(): Promise<void>
  /** What is at `x`, `y` of this page, outside of it. */
  pointedAt(x: number, y: number): Promise<PointedAt>
  /**
   * Has the desktop go on with the drag of a tab called `title`. The pages it
   * is over get the drag events of the DOM. Resolves as it ends: `taken` by a
   * page, or dropped `outside` of them, or cancelled, which is the same.
   */
  dragTab(title: string): Promise<"taken" | "outside">
  /** Reports where this window is, now and as it moves or gets another size. */
  watchPlace(onPlace: (place: WindowPlace) => void): () => void
}

/** What is used of Tauri's events. */
export type TauriEvents = {
  emit(event: string, payload: unknown): Promise<void>
  listen(
    event: string,
    handler: (event: { payload: unknown }) => void,
  ): Promise<() => void>
}

/** What is used of Tauri's window. */
export type TauriPlacedWindow = {
  readonly label: string
  onMoved(handler: () => void): Promise<() => void>
  onResized(handler: () => void): Promise<() => void>
}

/** What the pages send each other, as the payload of `MESSAGE`. */
type Envelope = { from: string; to?: string } & (
  | { message: unknown; ask?: number }
  | { answers: number; answer?: unknown; error?: string }
)

const MESSAGE = "window-message"
const CLOSED = "window-closed"

/** How long a window rests before where it is counts. */
const PLACE_DELAY_MS = 300

export async function createTauriWindows(
  invoke: Invoke = tauriInvoke,
  window: TauriPlacedWindow = getCurrentWindow(),
  events: TauriEvents = { emit, listen },
): Promise<WindowsHost> {
  const name = window.label
  const closed = new Set<(name: string) => void>()
  const asked = new Map<
    number,
    { to: string; settle: (answer: unknown, error?: string) => void }
  >()
  let asks = 0
  let onMessage: ((message: unknown, from: string) => unknown) | undefined
  let waiting: (() => void)[] = []

  // One after another: calls to the shell may overtake each other.
  let sending: Promise<unknown> = Promise.resolve()
  function send(envelope: Envelope): Promise<void> {
    const sent = sending.then(() => events.emit(MESSAGE, envelope))
    sending = sent.catch(() => {})
    return sent
  }

  async function hear(message: unknown, from: string, ask?: number) {
    const told = async () => onMessage?.(message, from)
    if (ask === undefined) {
      try {
        await told()
      } catch (cause) {
        console.warn(`A window's message failed: ${String(cause)}`)
      }
      return
    }
    const reply = { from: name, to: from, answers: ask }
    try {
      await send({ ...reply, answer: await told() })
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause)
      await send({ ...reply, error }).catch(() => {})
    }
  }

  await Promise.all([
    events.listen(MESSAGE, ({ payload }) => {
      const envelope = payload as Envelope
      const { from, to } = envelope
      if (from === name || (to !== undefined && to !== name)) return
      if ("answers" in envelope) {
        asked.get(envelope.answers)?.settle(envelope.answer, envelope.error)
        return
      }
      const { message, ask } = envelope
      if (onMessage) void hear(message, from, ask)
      else waiting.push(() => void hear(message, from, ask))
    }),
    events.listen(CLOSED, ({ payload }) => {
      const gone = payload as string
      for (const { to, settle } of asked.values())
        if (to === gone) settle(undefined)
      for (const listener of closed) listener(gone)
    }),
  ])
  await invoke("window_listens")
  const dragsByDesktop = await invoke<boolean>("drags_by_desktop")

  const others = () => invoke<string[]>("other_windows")
  return {
    name,
    dragsByDesktop,
    open: (other, place) => invoke("open_window", { name: other, place }),
    closeWindow: (other) => invoke("close_window", { name: other }),
    others,
    tell(message, to) {
      send({ from: name, to, message }).catch((cause: unknown) =>
        console.warn(`The other windows were not told: ${String(cause)}`),
      )
    },
    ask(message, to) {
      const id = ++asks
      const answer = new Promise<unknown>((resolve, reject) => {
        asked.set(id, {
          to,
          settle(given, error) {
            asked.delete(id)
            if (error === undefined) resolve(given)
            else reject(new Error(error))
          },
        })
      })
      // Looked for once it can be told of its end: one gone before is not there.
      const asking = async () => {
        if ((await others()).includes(to))
          await send({ from: name, to, message, ask: id })
        else asked.get(id)?.settle(undefined)
      }
      asking().catch((cause: unknown) =>
        asked.get(id)?.settle(undefined, String(cause)),
      )
      return answer
    },
    listen(listener) {
      onMessage = listener
      const before = waiting
      waiting = []
      for (const deliver of before) deliver()
      return () => {
        if (onMessage === listener) onMessage = undefined
      }
    },
    watchClosed(onClosed) {
      closed.add(onClosed)
      return () => void closed.delete(onClosed)
    },
    focus: () => invoke("show_window"),
    async pointedAt(x, y) {
      type Answer = { window: string | null; x: number; y: number }
      const { window: there, ...point } = await invoke<Answer>("pointed_at", {
        x,
        y,
      })
      return { ...point, window: there ?? undefined }
    },
    dragTab: (title) => invoke("drag_tab", { title }),
    watchPlace(onPlace) {
      let watching = true
      let timer: ReturnType<typeof setTimeout> | undefined
      const look = () =>
        invoke<WindowPlace>("window_place").then(
          (place) => watching && onPlace(place),
          (cause: unknown) =>
            console.warn(`The window's place is unknown: ${String(cause)}`),
        )
      const later = () => {
        clearTimeout(timer)
        timer = setTimeout(() => void look(), PLACE_DELAY_MS)
      }
      void look()
      const listening = [window.onMoved(later), window.onResized(later)]
      return () => {
        watching = false
        clearTimeout(timer)
        for (const one of listening) void one.then((stop) => stop())
      }
    },
  }
}
