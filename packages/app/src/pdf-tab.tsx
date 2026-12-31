import "./pdf-tab.css"

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  MoveHorizontalIcon,
  PlusIcon,
} from "lucide-react"
import {
  type CSSProperties,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import type { OpenedPluginFile } from "./layout.ts"
import {
  layOutPages,
  mostShown,
  PAGE_GAP,
  type PageSize,
  pagesNear,
  type PdfColumn,
  placeAt,
  pointOf,
} from "./pdf-column.ts"
import {
  loadWithPdfjs,
  type PdfDocument,
  type PdfLoader,
} from "./pdf-document.ts"
import { PdfPageView } from "./pdf-page.tsx"
import {
  PdfPlacesContext,
  type PdfPoint,
  type PdfScale,
  type ShownPdf,
} from "./pdf-places.ts"
import { CarriedViewContext } from "./windows/carried-views.ts"
import { messageOf, TabError, TabLoading } from "./tab-state.tsx"
import { TabToolbar, ToolbarButton, ToolbarSeparator } from "./tab-toolbar.tsx"

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const
const MIN_ZOOM = ZOOM_STEPS[0]
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1]

/** The next zoom step above or below `zoom`. */
function stepZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) {
    return ZOOM_STEPS.find((step) => step > zoom + 0.001) ?? MAX_ZOOM
  }
  return ZOOM_STEPS.toReversed().find((step) => step < zoom - 0.001) ?? MIN_ZOOM
}

function clampPage(page: number, pageCount: number): number {
  return Math.min(Math.max(Math.round(page), 1), pageCount)
}

function zoomFor(
  scale: PdfScale,
  pageWidth: number | undefined,
  areaWidth: number | undefined,
): number {
  if (typeof scale === "number") return scale
  if (!pageWidth || !areaWidth) return 1
  const fit = Math.min(
    Math.max((areaWidth - PAGE_GAP * 2) / pageWidth, MIN_ZOOM),
    MAX_ZOOM,
  )
  return scale === "width" ? fit : Math.min(fit, 1)
}

type Opened = {
  document: PdfDocument
  /** Each page's size at zoom 1. */
  sizes: readonly PageSize[]
}

type Loaded = {
  path: string
  /** Which try at opening the file this came from. */
  attempt: number
  opened?: Opened
  error?: string
}

/** US Letter, for a document none of whose pages can be read. */
const SOME_SIZE: PageSize = { width: 612, height: 792 }

/**
 * The size of every page, so that the scrollbar is right from the start. A
 * page that cannot be read, which says so where it is, gets another's size.
 */
async function sizesOf(document: PdfDocument): Promise<PageSize[]> {
  const read = await Promise.all(
    Array.from({ length: document.pageCount }, (_, index) =>
      document.getPage(index + 1).then(
        (page) => page.size,
        () => undefined,
      ),
    ),
  )
  const some = read.find((size) => size !== undefined) ?? SOME_SIZE
  return read.map((size) => size ?? some)
}

type PageRange = { first: number; last: number }

const sameRange = (a: PageRange | undefined, b: PageRange | undefined) =>
  a?.first === b?.first && a?.last === b?.last

/** The pages of `column` that the user's selection goes over. */
function selectedPages(column: HTMLElement | null): PageRange | undefined {
  const selection = window.getSelection()
  if (!column || !selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!range.intersectsNode(column)) return
  const pageOf = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement
    const page = element?.closest<HTMLElement>("[data-pdf-page]")
    return page && column.contains(page)
      ? Number(page.dataset.pdfPage)
      : undefined
  }
  const start = pageOf(range.startContainer)
  const end = pageOf(range.endContainer)
  const first = start ?? end
  const last = end ?? start
  return first !== undefined && last !== undefined ? { first, last } : undefined
}

/**
 * A PDF from the vault: its pages in one scrolling column, with zoom and
 * selectable text (issues #93, #147). Only the pages near the view are drawn.
 * The bytes come through the same client on every platform; pdf.js parses and
 * draws them in a Web Worker (`load`).
 */
export function PdfTab({
  file,
  readFile,
  revision = 0,
  load = loadWithPdfjs,
}: {
  file: OpenedPluginFile
  readFile: (path: string) => Promise<Uint8Array | null>
  /** Changes when the file did: it is read again, and shown once it is there. */
  revision?: number
  load?: PdfLoader
}) {
  const places = useContext(PdfPlacesContext)
  const tabId = useContext(CarriedViewContext)?.tabId
  const [loaded, setLoaded] = useState<Loaded>()
  const [scale, setScale] = useState<PdfScale>(
    () => places?.keptAt(file.path)?.scale ?? "shrink",
  )
  // The page area's size, followed as its panel is resized.
  const [area, setArea] = useState<PageSize>()
  // Counts the tries at opening the file; a new one reads it again.
  const [attempt, setAttempt] = useState(0)
  const [pageBox, setPageBox] = useState<string>()
  /** The page the toolbar shows, and those near enough to be drawn. */
  const [shown, setShown] = useState<PageRange & { page: number }>()
  /** Pages with selected text keep it while they are out of sight. */
  const [selected, setSelected] = useState<PageRange>()
  const scroller = useRef<HTMLDivElement>(null)
  const pagesHost = useRef<HTMLDivElement>(null)
  /** How far the column is scrolled, as last seen or set. */
  const scrolled = useRef({ top: 0, left: 0 })
  /** The column as last placed in the view, and the view's width then. */
  const placed = useRef<{ path: string; column: PdfColumn; width: number }>(
    undefined,
  )
  /** The point of the view that the next zoom keeps still; its top if unset. */
  const still = useRef<{ x: number; y: number }>(undefined)
  /**
   * The page last gone to, and where that scrolled. It is the current one until
   * the user scrolls, even if one before it takes more of the view.
   */
  const wentTo = useRef<{ point: PdfPoint; top: number }>(undefined)
  /** Called as the place in the document changes. */
  const followers = useRef(new Set<() => void>())

  useEffect(() => {
    let current = true
    void (async () => {
      try {
        const bytes = await readFile(file.path)
        if (!bytes) {
          if (current) {
            setLoaded({
              path: file.path,
              attempt,
              error: `${file.name} is no longer in the vault.`,
            })
          }
          return
        }
        const document = await load(bytes)
        if (!current) {
          void document.destroy()
          return
        }
        const sizes = await sizesOf(document)
        if (!current) {
          void document.destroy()
          return
        }
        setLoaded({ path: file.path, attempt, opened: { document, sizes } })
      } catch (cause) {
        if (current) {
          setLoaded({ path: file.path, attempt, error: messageOf(cause) })
        }
      }
    })()
    return () => {
      current = false
    }
    // A new revision means the file changed, so it is read again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [file.path, file.name, readFile, load, attempt, revision])

  const latest = loaded?.opened?.document
  useEffect(() => () => void latest?.destroy(), [latest])

  // A result for the previously-open file must not flash while this one loads.
  const displayed =
    loaded?.path === file.path && loaded.attempt === attempt
      ? loaded
      : undefined
  const document = displayed?.opened?.document
  const sizes = displayed?.opened?.sizes
  const pageCount = document?.pageCount ?? 0
  const widest = useMemo(
    () => sizes?.reduce((most, { width }) => Math.max(most, width), 0),
    [sizes],
  )
  const zoom = zoomFor(scale, widest, area?.width)
  const column = useMemo(
    () => (sizes?.length && area ? layOutPages(sizes, zoom) : undefined),
    [sizes, zoom, area],
  )
  const page = shown?.page ?? 1

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || !document) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element
      setArea((now) =>
        now?.width === width && now.height === height ? now : { width, height },
      )
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // A hidden tab has no width; the pages keep the size they had, and
        // are scrolled back to where they were once it shows.
        if (element.clientWidth === 0) return
        const { top, left } = scrolled.current
        if (Math.abs(element.scrollTop - top) >= 1) element.scrollTop = top
        if (Math.abs(element.scrollLeft - left) >= 1) element.scrollLeft = left
        measure()
      })
    })
    observer.observe(element)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [document])

  /** Takes the scroll position over, but for what the browser rounded off. */
  function readScroll(element: HTMLElement) {
    const { top, left } = scrolled.current
    const { scrollTop, scrollLeft } = element
    scrolled.current = {
      top: Math.abs(scrollTop - top) < 1 ? top : scrollTop,
      left: Math.abs(scrollLeft - left) < 1 ? left : scrollLeft,
    }
  }

  function scrollTo(element: HTMLElement, top: number, left: number) {
    element.scrollTop = top
    element.scrollLeft = left
    scrolled.current = { top, left }
    // Past either end, the browser stops there.
    readScroll(element)
  }

  /** Shows what is in the view now, and remembers where that is. */
  function showPages(element: HTMLElement) {
    if (!placed.current) return
    const { column: now, width } = placed.current
    const { top, left } = scrolled.current
    const current =
      wentTo.current?.point.page ?? mostShown(now, top, element.clientHeight)
    const near = pagesNear(now, top, element.clientHeight)
    const next = {
      page: current,
      first: Math.min(near.first, current),
      last: Math.max(near.last, current),
    }
    setShown((was) =>
      was?.page === next.page && sameRange(was, next) ? was : next,
    )
    places?.keep(file.path, {
      place: placeAt(now, { x: left + width / 2, y: top }, width),
      scale,
    })
    for (const changed of followers.current) changed()
  }

  // Each time the pages change size, by a zoom, a resize or a new version of
  // the file, one point stays where it was in the view.
  const place = useEffectEvent(() => {
    const element = scroller.current
    if (!element || !column || !area) return
    const { width } = area
    const was = placed.current?.path === file.path ? placed.current : undefined
    const kept = was ? undefined : places?.keptAt(file.path)?.place
    const point = still.current
    still.current = undefined
    placed.current = { path: file.path, column, width }
    const { top, left } = scrolled.current
    const at = was
      ? placeAt(
          was.column,
          { x: left + (point?.x ?? was.width / 2), y: top + (point?.y ?? 0) },
          was.width,
        )
      : (kept ?? { page: 1, part: 0, past: -PAGE_GAP, across: 0 })
    const to = pointOf(column, at, width)
    wentTo.current = undefined
    scrollTo(element, to.y - (point?.y ?? 0), to.x - (point?.x ?? width / 2))
    showPages(element)
  })
  // What changes here is what can move the pages.
  // oxlint-disable-next-line react/exhaustive-effect-dependencies
  useLayoutEffect(() => place(), [column, area, scale])

  function goToPage(wanted: number) {
    goTo({ page: wanted, part: 0 })
  }

  const goTo = useEffectEvent((point: PdfPoint) => {
    setPageBox(undefined)
    const element = scroller.current
    if (!element || !placed.current) return
    const { column: now, width } = placed.current
    const next = clampPage(point.page, now.pages.length)
    const { y } = pointOf(
      now,
      { page: next, part: point.part, past: -PAGE_GAP, across: 0 },
      width,
    )
    readScroll(element)
    scrollTo(element, y, scrolled.current.left)
    wentTo.current = {
      point: point.page === next ? point : { ...point, page: next },
      top: scrolled.current.top,
    }
    showPages(element)
  })

  // Takes the user to a page from elsewhere, once there are pages.
  const ready = column !== undefined
  useLayoutEffect(() => {
    if (ready)
      return places?.register(
        file.path,
        (wanted) => goTo({ page: wanted, part: 0 }),
        tabId,
      )
  }, [ready, places, file.path, tabId])

  const position = useEffectEvent(() => {
    const element = scroller.current
    if (!element || !placed.current) return
    const { column: now } = placed.current
    const went = wentTo.current?.point
    if (went) return { ...went, wentTo: went }
    const { top } = scrolled.current
    const current = mostShown(now, top, element.clientHeight)
    const { top: pageTop, height } = now.pages[current - 1]
    // As much below the top as `goTo` leaves, and what the browser rounds off.
    const part = (top + PAGE_GAP + 1 - pageTop) / height
    return { page: current, part: Math.min(Math.max(part, 0), 1) }
  })

  // The Outline tool lists and marks what this tab has open.
  const failure = displayed?.error
  useLayoutEffect(() => {
    if (!places || (!document && failure === undefined)) return
    let outline: ReturnType<PdfDocument["getOutline"]> | undefined
    const pdf: ShownPdf = {
      outline: () =>
        (outline ??= document
          ? document.getOutline()
          : Promise.reject(new Error(failure))),
      position: () => position(),
      follow(changed) {
        const { current } = followers
        current.add(changed)
        return () => current.delete(changed)
      },
      goTo: (point) => goTo(point),
    }
    return places.show(file.path, pdf, tabId)
  }, [places, file.path, document, failure, tabId])

  function onScroll() {
    const element = scroller.current
    // One that is hidden is scrolled to its start, which says nothing.
    if (!element || element.clientHeight === 0) return
    readScroll(element)
    const went = wentTo.current
    if (went && Math.abs(scrolled.current.top - went.top) >= 1)
      wentTo.current = undefined
    showPages(element)
  }

  /** The zoom asked for last; several can come before a render. */
  const wantedZoom = useRef(zoom)
  useEffect(() => {
    wantedZoom.current = zoom
  }, [zoom])

  /** Keeps `point` of the view where it is, its middle by default. */
  function changeScale(next: PdfScale, point?: { x: number; y: number }) {
    const element = scroller.current
    if (!element || next === scale) return
    readScroll(element)
    still.current = point ?? {
      x: element.clientWidth / 2,
      y: element.clientHeight / 2,
    }
    if (typeof next === "number") wantedZoom.current = next
    setScale(next)
  }

  // Ctrl + wheel, a trackpad pinch too. It is a native listener that is not
  // passive, to stop the browser zooming the whole window.
  const onWheel = useEffectEvent((event: WheelEvent) => {
    const element = scroller.current
    if (!event.ctrlKey || !element) return
    event.preventDefault()
    const view = element.getBoundingClientRect()
    changeScale(stepZoom(wantedZoom.current, event.deltaY < 0 ? 1 : -1), {
      x: event.clientX - view.left,
      y: event.clientY - view.top,
    })
  })
  useEffect(() => {
    const element = scroller.current
    if (!element || !document) return
    const listen = (event: WheelEvent) => onWheel(event)
    element.addEventListener("wheel", listen, { passive: false })
    return () => element.removeEventListener("wheel", listen)
  }, [document])

  useEffect(() => {
    const read = () => {
      const next = selectedPages(pagesHost.current)
      setSelected((was) => (sameRange(was, next) ? was : next))
    }
    window.document.addEventListener("selectionchange", read)
    return () => window.document.removeEventListener("selectionchange", read)
  }, [])

  const isNear = (number: number) =>
    shown !== undefined && number >= shown.first && number <= shown.last
  const numbers = (column?.pages ?? []).flatMap((_, index) => {
    const number = index + 1
    const holdsSelection =
      selected && number >= selected.first && number <= selected.last
    return isNear(number) || holdsSelection ? [number] : []
  })

  if (displayed?.error !== undefined) {
    return (
      <TabError
        title={`${file.name} could not be opened`}
        detail={displayed.error}
        onRetry={() => setAttempt((count) => count + 1)}
      />
    )
  }

  return (
    <div className="flex size-full min-h-0 flex-col">
      <TabToolbar>
        <ToolbarButton
          label="Previous page"
          icon={ChevronLeftIcon}
          disabled={!document || page <= 1}
          onClick={() => goToPage(page - 1)}
        />
        <input
          type="number"
          aria-label="Page"
          min={1}
          max={Math.max(pageCount, 1)}
          disabled={!document}
          value={pageBox ?? String(page)}
          onChange={(event) => setPageBox(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") goToPage(Number(pageBox ?? page) || page)
            if (event.key === "Escape") setPageBox(undefined)
          }}
          onBlur={() => {
            if (pageBox !== undefined) goToPage(Number(pageBox) || page)
          }}
          className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-7 w-12 shrink-0 rounded-md border px-1 text-center tabular-nums outline-none focus-visible:ring-2 @max-3xs:hidden"
        />
        <span className="text-muted-foreground shrink-0 tabular-nums @max-xs:hidden">
          {document ? `of ${pageCount}` : ""}
        </span>
        <ToolbarButton
          label="Next page"
          icon={ChevronRightIcon}
          disabled={!document || page >= pageCount}
          onClick={() => goToPage(page + 1)}
        />
        <ToolbarSeparator />
        <ToolbarButton
          label="Zoom out"
          icon={MinusIcon}
          disabled={!document || zoom <= MIN_ZOOM}
          onClick={() => changeScale(stepZoom(zoom, -1))}
        />
        <span className="w-12 shrink-0 text-center tabular-nums @max-xs:hidden">
          {Math.round(zoom * 100)}%
        </span>
        <ToolbarButton
          label="Zoom in"
          icon={PlusIcon}
          disabled={!document || zoom >= MAX_ZOOM}
          onClick={() => changeScale(stepZoom(zoom, 1))}
        />
        <ToolbarButton
          label="Fit width"
          icon={MoveHorizontalIcon}
          pressed={scale === "width"}
          disabled={!document}
          onClick={() => changeScale("width")}
        />
      </TabToolbar>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scroller}
          role="document"
          aria-label={file.name}
          // A scrolling area takes focus so the keyboard can scroll it.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          onScroll={onScroll}
          className="bg-muted/40 focus-visible:ring-ring/50 min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset"
        >
          {document && (
            <div
              ref={pagesHost}
              data-pdf-pages
              className="relative h-(--pdf-height) min-w-(--pdf-width)"
              style={
                {
                  "--pdf-width": `${column?.width ?? 0}px`,
                  "--pdf-height": `${column?.height ?? 0}px`,
                } as CSSProperties
              }
            >
              {numbers.map((number) => {
                const at = column?.pages[number - 1]
                return (
                  at && (
                    <PdfPageView
                      key={number}
                      document={document}
                      number={number}
                      zoom={zoom}
                      top={at.top}
                      width={at.width}
                      height={at.height}
                      drawn={isNear(number)}
                    />
                  )
                )
              })}
            </div>
          )}
        </div>
        {!document && <TabLoading />}
      </div>
    </div>
  )
}
