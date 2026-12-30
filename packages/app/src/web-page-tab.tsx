import type {
  WebPageBounds,
  WebPageEvent,
  WebPageHost,
  WebPageSession,
} from "@rocky/client"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  LoaderCircleIcon,
  RotateCwIcon,
} from "lucide-react"
import {
  type FormEvent,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"

import { AppZoomContext } from "./app-zoom.tsx"
import type { LayoutAction } from "./layout.ts"
import { AfterDelay, messageOf, TabNotice } from "./tab-state.tsx"
import { TabToolbar, ToolbarButton } from "./tab-toolbar.tsx"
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
  dispatch: (action: LayoutAction) => void
  /** The page asked for a new window; the app opens a tab for it. */
  onNewWindow: (url: string) => void
  /** Opens an address in the system browser; the button is absent without it. */
  openExternal?: (url: string) => Promise<void> | void
}

/**
 * What the app draws over panels: a native view must not cover these. Nor may
 * it show, and take keys, while the app is out of use.
 */
const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [data-covers-web-pages], [data-shell][inert]'

function overlayOpen(): boolean {
  return document.querySelector(OVERLAYS) !== null
}

/** Where `element` is in the window, which the app's zoom does not scale. */
function measure(element: HTMLElement, zoom: number): WebPageBounds {
  const { x, y, width, height } = element.getBoundingClientRect()
  return {
    x: x * zoom,
    y: y * zoom,
    width: width * zoom,
    height: height * zoom,
  }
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

export function WebPageTab({
  tabId,
  url,
  host,
  active,
  dispatch,
  onNewWindow,
  openExternal,
}: WebPageTabProps) {
  const area = useRef<HTMLElement>(null)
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
  const appZoom = useContext(AppZoomContext)?.zoom ?? 1
  const zoom = useRef(appZoom)
  const [address, setAddress] = useState(url)
  const [navigation, setNavigation] = useState({
    canGoBack: false,
    canGoForward: false,
    loading: false,
  })
  const [problem, setProblem] = useState<string>()
  // Whether the shell could not open the page, which can be tried again.
  const [failed, setFailed] = useState(false)
  // The latest of these, readable from the page's events.
  const callbacks = useRef({ dispatch, onNewWindow })
  useEffect(() => {
    callbacks.current = { dispatch, onNewWindow }
  }, [dispatch, onNewWindow])
  useEffect(() => {
    latest.current = url
    wanted.current = active
    zoom.current = appZoom
  }, [url, active, appZoom])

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

  const handle = useCallback(
    (event: WebPageEvent) => {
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
    },
    [tabId],
  )

  // The page opens once there is an address, and navigates when it changes.
  const show = useCallback(
    (target: string) => {
      if (!target) return
      const live = session.current
      if (live) {
        if (loaded.current !== target) {
          loaded.current = target
          setProblem(undefined)
          live.navigate(target).catch((error) => setProblem(messageOf(error)))
        }
        return
      }
      const element = area.current
      if (opening.current || !element) return
      opening.current = true
      const life = generation.current
      const bounds = measure(element, zoom.current)
      const visible =
        wanted.current &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        !overlayOpen()
      loaded.current = target
      setProblem(undefined)
      setFailed(false)
      host
        .open({
          url: target,
          bounds,
          visible,
          onEvent: (event) => handle(event),
        })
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
              opened
                .navigate(latest.current)
                .catch((e) => setProblem(messageOf(e)))
            }
          },
          (error) => {
            if (generation.current !== life) return
            opening.current = false
            loaded.current = ""
            setProblem(`The page could not be opened: ${messageOf(error)}`)
            setFailed(true)
          },
        )
    },
    [host, handle],
  )
  useEffect(() => show(url), [show, url])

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
        const bounds = measure(element, zoom.current)
        const visible =
          active && bounds.width > 0 && bounds.height > 0 && !overlayOpen()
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
  }, [active])

  function go(event: FormEvent) {
    event.preventDefault()
    const next = webAddress(address)
    if (!next) {
      setFailed(false)
      setProblem(
        `"${address.trim()}" is not a web address. Type one such as example.com or https://example.com.`,
      )
      return
    }
    setProblem(undefined)
    setAddress(next)
    // The same address again, after it could not be opened, is another try.
    if (failed && next === url) show(url)
    dispatch({ type: "webPageChanged", tabId, url: next })
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form onSubmit={go} className="shrink-0">
        <TabToolbar ownHistory>
          <ToolbarButton
            label="Back"
            icon={ArrowLeftIcon}
            disabled={!navigation.canGoBack}
            onClick={() => void session.current?.back()}
          />
          <ToolbarButton
            label="Forward"
            icon={ArrowRightIcon}
            className="@max-3xs:hidden"
            disabled={!navigation.canGoForward}
            onClick={() => void session.current?.forward()}
          />
          <ToolbarButton
            label="Reload"
            icon={RotateCwIcon}
            disabled={!url}
            onClick={() => void session.current?.reload()}
          />
          <div className="relative min-w-0 flex-1">
            <input
              ref={bar}
              type="text"
              aria-label="Address"
              placeholder="Type an address"
              spellCheck={false}
              autoComplete="off"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-7 w-full rounded-md border pr-7 pl-2 text-sm text-ellipsis outline-none focus-visible:ring-2"
            />
            {navigation.loading && (
              <AfterDelay>
                <output className="text-muted-foreground pointer-events-none absolute inset-y-0 right-2 flex items-center">
                  <LoaderCircleIcon
                    aria-hidden
                    className="size-4 animate-spin motion-reduce:animate-none"
                  />
                  <span className="sr-only">Loading…</span>
                </output>
              </AfterDelay>
            )}
          </div>
          {openExternal && (
            <ToolbarButton
              label="Open in system browser"
              icon={ExternalLinkIcon}
              disabled={!url}
              onClick={() => void openExternal(url)}
            />
          )}
        </TabToolbar>
      </form>
      {problem && (
        <TabNotice onRetry={failed ? () => show(url) : undefined}>
          {problem}
        </TabNotice>
      )}
      <section
        ref={area}
        aria-label="Web page"
        className="relative min-h-0 flex-1"
      >
        {!url && (
          <p className="text-muted-foreground flex size-full items-center justify-center p-4 text-center text-sm">
            Type an address in the bar above.
          </p>
        )}
      </section>
    </div>
  )
}
