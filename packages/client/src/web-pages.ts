/**
 * Web pages (issue #101): the desktop shell shows each one in a child
 * webview laid over the main webview, where the web page tab's content area
 * is (`apps/tauri/src-tauri/src/web_page.rs`; keep the two in step). Only the
 * desktop shell provides it (`@rocky/client/web-pages`); no transport for the
 * web, a server vault or Android does.
 */
import { Channel, invoke as tauriInvoke } from "@tauri-apps/api/core"

/**
 * A rectangle in the window's own pixels, from its top left: the app's CSS
 * pixels times its zoom.
 */
export type WebPageBounds = {
  x: number
  y: number
  width: number
  height: number
}

/** What a page tells the app as the user browses. */
export type WebPageEvent =
  | {
      type: "navigated"
      url: string
      canGoBack: boolean
      canGoForward: boolean
    }
  | { type: "title"; title: string }
  | { type: "loading"; loading: boolean }
  /** The page asked for a new window (`target="_blank"`, `window.open`). */
  | { type: "new-window"; url: string }

export type WebPageOptions = {
  /** An `http:` or `https:` address; the shell refuses any other. */
  url: string
  bounds: WebPageBounds
  /** False while the tab is behind another tab or a dialog. */
  visible: boolean
  onEvent(event: WebPageEvent): void
}

/** Opens web pages in child webviews. */
export interface WebPageHost {
  open(options: WebPageOptions): Promise<WebPageSession>
}

/** One page's webview. */
export interface WebPageSession {
  setBounds(bounds: WebPageBounds): Promise<void>
  setVisible(visible: boolean): Promise<void>
  navigate(url: string): Promise<void>
  back(): Promise<void>
  forward(): Promise<void>
  reload(): Promise<void>
  /** Destroys the webview. Safe to call again. */
  close(): Promise<void>
}

/** Calls a shell command; Tauri's `invoke` by default. */
export type Invoke = <T>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>

/** What a page's events arrive on: Tauri's `Channel`. */
export type WebPageEventChannel = {
  onmessage: (message: WebPageEvent) => void
}

export function createTauriWebPages(
  invoke: Invoke = tauriInvoke,
  createChannel: () => WebPageEventChannel = () => new Channel<WebPageEvent>(),
): WebPageHost {
  const call = async <T>(
    command: string,
    args: Record<string, unknown>,
  ): Promise<T> => {
    try {
      return await invoke<T>(command, args)
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error))
    }
  }
  return {
    async open({ url, bounds, visible, onEvent }) {
      const events = createChannel()
      // Set before the call: the page's first events can beat its reply.
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      events.onmessage = onEvent
      const id = await call<number>("web_page_open", {
        url,
        ...bounds,
        visible,
        events,
      })
      return {
        setBounds: (next) => call("web_page_set_bounds", { id, ...next }),
        setVisible: (next) =>
          call("web_page_set_visible", { id, visible: next }),
        navigate: (next) => call("web_page_navigate", { id, url: next }),
        back: () => call("web_page_back", { id }),
        forward: () => call("web_page_forward", { id }),
        reload: () => call("web_page_reload", { id }),
        close: () => call("web_page_close", { id }),
      }
    },
  }
}
