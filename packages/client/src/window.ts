/**
 * The app's own window, for a shell that lets the app draw its frame
 * (ADR-0033), the title bar and the buttons that minimise, maximise and close
 * it, and zoom it. Only the desktop shell has one
 * (`apps/tauri/src-tauri/src/window_settings.rs`; keep the two in step).
 */
import { invoke as tauriInvoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"

import type { Invoke } from "./web-pages.ts"
import type { TauriEvents } from "./windows.ts"

/**
 * Who draws the window's frame. `hidden`: no title bar, the app's buttons are
 * at the end of its top row. `rocky`: a title bar the app draws. `native`: the
 * desktop's own.
 */
export type WindowFrame = "hidden" | "rocky" | "native"

export interface WindowHost {
  /** The frame the window has. */
  readonly frame: WindowFrame
  /** The frame the next start gives it: this device's choice. */
  readonly nextFrame: WindowFrame
  /** Saves the frame the next start uses. */
  chooseFrame(frame: WindowFrame): Promise<void>
  /** The scale of the whole app: this device's choice. 1 is its own size. */
  readonly zoom: number
  /** Gives the app another scale, from 0.5 to 3, and saves it. */
  setZoom(zoom: number): Promise<void>
  /** Reports the scale another of the app's windows gave it. */
  watchZoom(onChange: (zoom: number) => void): () => void
  /** Quits the app and starts it again. */
  restart(): Promise<void>
  minimize(): Promise<void>
  toggleMaximize(): Promise<void>
  /** Closes it at once: `watchClose` is not asked. */
  close(): Promise<void>
  /**
   * Has `onAsk` decide about closing the window when anything else asks for
   * it: the desktop's own button or shortcut, or its menu. It stays open until
   * `close`.
   */
  watchClose(onAsk: () => void): () => void
  /** Reports whether the window is maximised, now and as it changes. */
  watchMaximized(onChange: (maximized: boolean) => void): () => void
}

/** What is used of Tauri's window. */
export type TauriWindow = {
  minimize(): Promise<void>
  toggleMaximize(): Promise<void>
  destroy(): Promise<void>
  onCloseRequested(
    handler: (event: { preventDefault(): void }) => void,
  ): Promise<() => void>
  isMaximized(): Promise<boolean>
  onResized(handler: () => void): Promise<() => void>
}

export async function createTauriWindow(
  invoke: Invoke = tauriInvoke,
  window: TauriWindow = getCurrentWindow(),
  events: Pick<TauriEvents, "listen"> = { listen },
): Promise<WindowHost> {
  const state = await invoke<{
    frame: WindowFrame
    nextFrame: WindowFrame
    zoom: number
  }>("window_state")
  let { nextFrame, zoom } = state
  return {
    frame: state.frame,
    get nextFrame() {
      return nextFrame
    },
    async chooseFrame(frame) {
      await invoke("choose_window_frame", { frame })
      nextFrame = frame
    },
    get zoom() {
      return zoom
    },
    async setZoom(chosen) {
      await invoke("set_zoom", { zoom: chosen })
      zoom = chosen
    },
    watchZoom(onChange) {
      const listening = events.listen("zoom-changed", ({ payload }) => {
        zoom = payload as number
        onChange(zoom)
      })
      return () => void listening.then((stop) => stop())
    },
    restart: () => invoke("plugin:process|restart"),
    minimize: () => window.minimize(),
    toggleMaximize: () => window.toggleMaximize(),
    close: () => window.destroy(),
    watchClose(onAsk) {
      const listening = window.onCloseRequested((event) => {
        event.preventDefault()
        onAsk()
      })
      return () => void listening.then((stop) => stop())
    },
    watchMaximized(onChange) {
      let watching = true
      const look = () =>
        void window
          .isMaximized()
          .then((maximized) => watching && onChange(maximized))
      look()
      const listening = window.onResized(look)
      return () => {
        watching = false
        void listening.then((stop) => stop())
      }
    },
  }
}
