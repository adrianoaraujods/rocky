import type {
  WebPageBounds,
  WebPageEvent,
  WebPageHost,
  WebPageSession,
} from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  RotateCwIcon,
} from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"

import type { LayoutAction } from "./layout.ts"
import { webAddress } from "./web-address.ts"

/**
 * A web page tab (issue #101). The page itself is a native child webview the
 * shell lays over this area (`WebPageHost`); this component draws the bar and
 * keeps the webview where the area is, shown only while the user can see the
 * area. A native view is always on top of the page's DOM, so it also steps
 * aside for what the app draws over it: a dialog, a menu, a dragged tab.
 */
export type WebPageTabProps = {
  tabId: string
  /** The address the tab shows; "" until one is typed. */
  url: string
  host: WebPageHost
  /** Whether the tab is the one showing in its panel. */
  active: boolean
  /** True while the app draws over panels (a dragged tab). */
  suspended: boolean
  dispatch: (action: LayoutAction) => void
  /** The page asked for a new window; the app opens a tab for it. */
  onNewWindow: (url: string) => void
  /** Opens an address in the system browser; the button is absent without it. */
  openExternal?: (url: string) => Promise<void> | void
}

/** What the app draws over panels: a native view must not cover these. */
const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [data-covers-web-pages]'

function overlayOpen(): boolean {
  return document.querySelector(OVERLAYS) !== null
}

function measure(element: HTMLElement): WebPageBounds {
  const box = element.getBoundingClientRect()
  return { x: box.x, y: box.y, width: box.width, height: box.height }
}

function same(a: WebPageBounds | undefined, b: WebPageBounds): boolean {
  return (
    a !== undefined &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  )
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function WebPageTab({
  tabId,
  url,
  host,
  active,
  suspended,
  dispatch,
  onNewWindow,
  openExternal,
}: WebPageTabProps) {
  const area = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLInputElement>(null)
  const session = useRef<WebPageSession | undefined>(undefined)
  // Counts the tab's lives: a webview opened for an earlier one is closed.
  const generation = useRef(0)
  const opening = useRef(false)
  // The address the webview shows, as far as the app knows.
  const loaded = useRef("")
  const latest = useRef(url)
  // What the shell was last told, so only changes cross the bridge.
  const sent = useRef<{ bounds?: WebPageBounds; visible?: boolean }>({})
  // Whether the webview should show, read by the open call and the loop.
  const wanted = useRef(false)
  const [address, setAddress] = useState(url)
  const [navigation, setNavigation] = useState({
    canGoBack: false,
    canGoForward: false,
    loading: false,
  })
  const [problem, setProblem] = useState<string>()
  // The latest of these, readable from the page's events.
  const callbacks = useRef({ dispatch, onNewWindow })
  useEffect(() => {
    callbacks.current = { dispatch, onNewWindow }
  }, [dispatch, onNewWindow])
  useEffect(() => {
    latest.current = url
    wanted.current = active && !suspended
  }, [url, active, suspended])

  // The tab's life: its webview is closed with it.
  useEffect(() => {
    const life = ++generation.current
    return () => {
      generation.current = life + 1
      opening.current = false
      const live = session.current
      session.current = undefined
      loaded.current = ""
      sent.current = {}
      void live?.close().catch(() => {})
    }
  }, [])

  // The page opens once there is an address, and navigates when it changes.
  useEffect(() => {
    if (!url) return
    const live = session.current
    if (live) {
      if (loaded.current !== url) {
        loaded.current = url
        setProblem(undefined)
        live.navigate(url).catch((error) => setProblem(message(error)))
      }
      return
    }
    const element = area.current
    if (opening.current || !element) return
    opening.current = true
    const life = generation.current
    const bounds = measure(element)
    const visible =
      wanted.current &&
      bounds.width > 0 &&
      bounds.height > 0 &&
      !overlayOpen()
    loaded.current = url
    setProblem(undefined)
    host
      .open({ url, bounds, visible, onEvent: (event) => handle(event) })
      .then(
        (opened) => {
          if (generation.current !== life) {
            void opened.close().catch(() => {})
            return
          }
          opening.current = false
          session.current = opened
          sent.current = { bounds, visible }
          // The address changed while the page was opening.
          if (latest.current !== loaded.current) {
            loaded.current = latest.current
            opened.navigate(latest.current).catch((e) => setProblem(message(e)))
          }
        },
        (error) => {
          if (generation.current !== life) return
          opening.current = false
          loaded.current = ""
          setProblem(message(error))
        },
      )
    // `handle` reads refs and stable setters only.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [url, host])

  function handle(event: WebPageEvent) {
    switch (event.type) {
      case "navigated":
        loaded.current = event.url
        setNavigation((current) => ({
          ...current,
          canGoBack: event.canGoBack,
          canGoForward: event.canGoForward,
        }))
        if (document.activeElement !== bar.current) setAddress(event.url)
        callbacks.current.dispatch({
          type: "webPageChanged",
          tabId,
          url: event.url,
        })
        break
      case "title":
        callbacks.current.dispatch({
          type: "webPageChanged",
          tabId,
          title: event.title,
        })
        break
      case "loading":
        setNavigation((current) => ({ ...current, loading: event.loading }))
        break
      case "new-window":
        callbacks.current.onNewWindow(event.url)
        break
    }
  }

  // The tab's address moved on (a page navigated, or the layout set it).
  useEffect(() => {
    if (document.activeElement !== bar.current) setAddress(url)
  }, [url])

  // The webview follows the area: its place and whether it shows. Position
  // can change without a resize (a sidebar expanding beside it), so the area
  // is measured every frame and only a change crosses the bridge.
  useEffect(() => {
    let frame = 0
    const follow = () => {
      const live = session.current
      const element = area.current
      if (live && element) {
        const bounds = measure(element)
        const visible =
          active &&
          !suspended &&
          bounds.width > 0 &&
          bounds.height > 0 &&
          !overlayOpen()
        if (visible && !same(sent.current.bounds, bounds)) {
          sent.current.bounds = bounds
          live.setBounds(bounds).catch(() => {})
        }
        if (sent.current.visible !== visible) {
          sent.current.visible = visible
          live.setVisible(visible).catch(() => {})
        }
      }
      frame = requestAnimationFrame(follow)
    }
    frame = requestAnimationFrame(follow)
    return () => cancelAnimationFrame(frame)
  }, [active, suspended])

  function go(event: FormEvent) {
    event.preventDefault()
    const next = webAddress(address)
    if (!next) {
      setProblem(`"${address.trim()}" is not a web address (http or https).`)
      return
    }
    setProblem(undefined)
    setAddress(next)
    dispatch({ type: "webPageChanged", tabId, url: next })
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        onSubmit={go}
        className="flex shrink-0 items-center gap-1 border-b p-1"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Back"
          title="Back"
          disabled={!navigation.canGoBack}
          onClick={() => void session.current?.back()}
        >
          <ArrowLeftIcon aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Forward"
          title="Forward"
          disabled={!navigation.canGoForward}
          onClick={() => void session.current?.forward()}
        >
          <ArrowRightIcon aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Reload"
          title="Reload"
          disabled={!url}
          onClick={() => void session.current?.reload()}
        >
          <RotateCwIcon aria-hidden />
        </Button>
        <input
          ref={bar}
          type="text"
          aria-label="Address"
          placeholder="Type an address"
          spellCheck={false}
          autoComplete="off"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          className="border-input bg-background focus-visible:ring-ring/50 min-w-0 flex-1 rounded-md border px-2 py-0.5 text-sm outline-none focus-visible:ring-2"
        />
        {navigation.loading && (
          <span className="text-muted-foreground text-xs">Loading…</span>
        )}
        {openExternal && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Open in system browser"
            title="Open in system browser"
            disabled={!url}
            onClick={() => void openExternal(url)}
          >
            <ExternalLinkIcon aria-hidden />
          </Button>
        )}
      </form>
      {problem && (
        <p role="alert" className="text-destructive shrink-0 px-2 py-1 text-sm">
          {problem}
        </p>
      )}
      <div
        ref={area}
        role="region"
        aria-label="Web page"
        className="relative min-h-0 flex-1"
      >
        {!url && (
          <p className="text-muted-foreground p-4 text-sm">
            Type an address in the bar above.
          </p>
        )}
      </div>
    </div>
  )
}
