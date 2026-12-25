import "./pdf-tab.css"

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  MoveHorizontalIcon,
  PlusIcon,
} from "lucide-react"
import { type CSSProperties, useEffect, useRef, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import {
  loadWithPdfjs,
  type PdfDocument,
  type PdfLoader,
} from "./pdf-document.ts"
import { messageOf, TabError, TabLoading } from "./tab-state.tsx"
import { TabToolbar, ToolbarButton, ToolbarSeparator } from "./tab-toolbar.tsx"

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const
const MIN_ZOOM = ZOOM_STEPS[0]
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1]
/** The page area's padding on each side, in CSS pixels (`p-4`). */
const PAGE_MARGIN = 16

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

/**
 * How big the page is drawn: a set zoom; as wide as the panel, whatever its
 * width becomes (`width`); or its own size unless the panel is narrower
 * (`shrink`), as a PDF opens.
 */
type Scale = number | "width" | "shrink"

function zoomFor(
  scale: Scale,
  pageWidth: number | undefined,
  areaWidth: number | undefined,
): number {
  if (typeof scale === "number") return scale
  if (!pageWidth || !areaWidth) return 1
  const fit = Math.min(
    Math.max((areaWidth - PAGE_MARGIN * 2) / pageWidth, MIN_ZOOM),
    MAX_ZOOM,
  )
  return scale === "width" ? fit : Math.min(fit, 1)
}

type Loaded = {
  path: string
  /** Which try at opening the file this came from. */
  attempt: number
  document?: PdfDocument
  error?: string
}

/**
 * A PDF from the vault: one page at a time with paging, zoom and selectable
 * text (issue #93). The bytes come through the same client on every platform;
 * pdf.js parses and draws them in a Web Worker (`load`).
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
  const [loaded, setLoaded] = useState<Loaded>()
  const [page, setPage] = useState(1)
  const [scale, setScale] = useState<Scale>("shrink")
  // The page area's width, followed as its panel is resized.
  const [areaWidth, setAreaWidth] = useState<number>()
  // Counts the tries at opening the file; a new one reads it again.
  const [attempt, setAttempt] = useState(0)
  const [pageBox, setPageBox] = useState<string>()
  const [pageSize, setPageSize] = useState<{ width: number; height: number }>()
  const scroller = useRef<HTMLDivElement>(null)
  const pageHost = useRef<HTMLDivElement>(null)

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
        setLoaded({ path: file.path, attempt, document })
        // A file that changed may have fewer pages.
        setPage((now) => clampPage(now, document.pageCount))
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

  const opened = loaded?.document
  useEffect(() => () => void opened?.destroy(), [opened])

  // A result for the previously-open file must not flash while this one loads.
  const displayed =
    loaded?.path === file.path && loaded.attempt === attempt
      ? loaded
      : undefined
  const document = displayed?.document
  const pageCount = document?.pageCount ?? 0
  const zoom = zoomFor(scale, pageSize?.width, areaWidth)
  // The first draw waits for the page's size, which the zoom may depend on.
  const measured = pageSize !== undefined

  useEffect(() => {
    const area = scroller.current
    if (!area || !document) return
    setAreaWidth(area.clientWidth)
    if (typeof ResizeObserver === "undefined") return
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // A hidden tab has no width; the page keeps the one it had.
        if (area.clientWidth > 0) setAreaWidth(area.clientWidth)
      })
    })
    observer.observe(area)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [document])

  useEffect(() => {
    if (!document) return
    let current = true
    let rendering: { cancel(): void } | undefined
    void document.getPage(page).then(async (pdfPage) => {
      if (!current) return
      setPageSize((size) =>
        size?.width === pdfPage.size.width &&
        size.height === pdfPage.size.height
          ? size
          : pdfPage.size,
      )
      if (!measured) return // drawn once its size has set the zoom
      // A new canvas and text layer per draw: the page on screen stays until
      // the new one is ready, and a cancelled draw never shares a canvas.
      const canvas = window.document.createElement("canvas")
      const textLayer = window.document.createElement("div")
      textLayer.className = "textLayer"
      const draw = pdfPage.render(
        { canvas, textLayer },
        zoom,
        window.devicePixelRatio || 1,
      )
      rendering = draw
      try {
        await draw.done
      } catch {
        return // cancelled by a newer page or zoom
      }
      if (current) pageHost.current?.replaceChildren(canvas, textLayer)
    })
    return () => {
      current = false
      rendering?.cancel()
    }
  }, [document, page, zoom, measured])

  // Keys and Ctrl + wheel (a trackpad pinch too) work on the page area. They
  // are native listeners: the wheel one must not be passive to stop the
  // browser zooming the whole window.
  const turn = useRef({ page, pageCount, zoom })
  useEffect(() => {
    turn.current = { page, pageCount, zoom }
  }, [page, pageCount, zoom])
  useEffect(() => {
    const area = scroller.current
    if (!area || !document) return
    function onWheel(event: WheelEvent) {
      if (!event.ctrlKey) return
      event.preventDefault()
      // Several wheel events can come before a render; each builds on the last.
      turn.current.zoom = stepZoom(turn.current.zoom, event.deltaY < 0 ? 1 : -1)
      setScale(turn.current.zoom)
    }
    function onKey(event: KeyboardEvent) {
      if (event.target !== area) return
      const { page: now, pageCount: count } = turn.current
      if (event.key === "PageDown" || event.key === "ArrowRight") {
        event.preventDefault()
        setPage(clampPage(now + 1, count))
      } else if (event.key === "PageUp" || event.key === "ArrowLeft") {
        event.preventDefault()
        setPage(clampPage(now - 1, count))
      }
    }
    area.addEventListener("wheel", onWheel, { passive: false })
    area.addEventListener("keydown", onKey)
    return () => {
      area.removeEventListener("wheel", onWheel)
      area.removeEventListener("keydown", onKey)
    }
  }, [document])

  function goTo(next: number) {
    if (!pageCount) return
    setPage(clampPage(next, pageCount))
    setPageBox(undefined)
    scroller.current?.scrollTo?.({ top: 0 })
  }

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
          onClick={() => goTo(page - 1)}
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
            if (event.key === "Enter") goTo(Number(pageBox ?? page) || page)
            if (event.key === "Escape") setPageBox(undefined)
          }}
          onBlur={() => {
            if (pageBox !== undefined) goTo(Number(pageBox) || page)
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
          onClick={() => goTo(page + 1)}
        />
        <ToolbarSeparator />
        <ToolbarButton
          label="Zoom out"
          icon={MinusIcon}
          disabled={!document || zoom <= MIN_ZOOM}
          onClick={() => setScale(stepZoom(zoom, -1))}
        />
        <span className="w-12 shrink-0 text-center tabular-nums @max-xs:hidden">
          {Math.round(zoom * 100)}%
        </span>
        <ToolbarButton
          label="Zoom in"
          icon={PlusIcon}
          disabled={!document || zoom >= MAX_ZOOM}
          onClick={() => setScale(stepZoom(zoom, 1))}
        />
        <ToolbarButton
          label="Fit width"
          icon={MoveHorizontalIcon}
          pressed={scale === "width"}
          disabled={!document}
          onClick={() => setScale("width")}
        />
      </TabToolbar>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scroller}
          role="document"
          aria-label={file.name}
          // A scrolling area takes focus so the keyboard can turn its pages.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          className="bg-muted/40 focus-visible:ring-ring/50 min-h-0 flex-1 overflow-auto p-4 outline-none focus-visible:ring-2 focus-visible:ring-inset"
        >
          {document && (
            <div
              ref={pageHost}
              data-pdf-page
              hidden={!pageSize}
              className="relative mx-auto h-(--pdf-page-height) w-(--pdf-page-width) bg-white shadow"
              style={
                pageSize
                  ? ({
                      "--pdf-page-width": `${pageSize.width * zoom}px`,
                      "--pdf-page-height": `${pageSize.height * zoom}px`,
                    } as CSSProperties)
                  : undefined
              }
            />
          )}
        </div>
        {!document && <TabLoading />}
      </div>
    </div>
  )
}
