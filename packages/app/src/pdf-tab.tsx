import "./pdf-tab.css"

import { Button } from "@rocky/ui/components/button"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import type { PdfDocument, PdfLoader } from "./pdf-document.ts"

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
  return (
    [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001) ?? MIN_ZOOM
  )
}

function clampPage(page: number, pageCount: number): number {
  return Math.min(Math.max(Math.round(page), 1), pageCount)
}

/**
 * pdf.js, loaded on first use: its parsing runs in a Web Worker the loader
 * starts, and the library stays out of the main bundle.
 */
const loadWithPdfjs: PdfLoader = async (bytes) => {
  const { loadPdfjsDocument } = await import("./pdfjs-loader.ts")
  return loadPdfjsDocument(bytes)
}

type Loaded = { path: string; document?: PdfDocument; error?: string }

/**
 * A PDF from the vault: one page at a time with paging, zoom and selectable
 * text (issue #93). The bytes come through the same client on every platform;
 * pdf.js parses and draws them in a Web Worker (`load`).
 */
export function PdfTab({
  file,
  readFile,
  load = loadWithPdfjs,
}: {
  file: OpenedPluginFile
  readFile: (path: string) => Promise<Uint8Array | null>
  load?: PdfLoader
}) {
  const [loaded, setLoaded] = useState<Loaded>()
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [pageBox, setPageBox] = useState<string>()
  const [pageSize, setPageSize] = useState<{ width: number; height: number }>()
  const scroller = useRef<HTMLDivElement>(null)
  const pageHost = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let current = true
    let opened: PdfDocument | undefined
    void (async () => {
      try {
        const bytes = await readFile(file.path)
        if (!bytes) {
          if (current) {
            setLoaded({
              path: file.path,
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
        opened = document
        setLoaded({ path: file.path, document })
      } catch (cause) {
        if (current) {
          const detail = cause instanceof Error ? cause.message : String(cause)
          setLoaded({
            path: file.path,
            error: `${file.name} could not be opened: ${detail}`,
          })
        }
      }
    })()
    return () => {
      current = false
      void opened?.destroy()
    }
  }, [file.path, file.name, readFile, load])

  // A result for the previously-open file must not flash while this one loads.
  const displayed = loaded?.path === file.path ? loaded : undefined
  const document = displayed?.document
  const pageCount = document?.pageCount ?? 0

  useEffect(() => {
    if (!document) return
    let current = true
    let rendering: { cancel(): void } | undefined
    void document.getPage(page).then(async (pdfPage) => {
      if (!current) return
      setPageSize(pdfPage.size)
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
  }, [document, page, zoom])

  // Ctrl + wheel (and a trackpad pinch) zooms; it needs a non-passive listener.
  useEffect(() => {
    const area = scroller.current
    if (!area || !document) return
    function onWheel(event: WheelEvent) {
      if (!event.ctrlKey) return
      event.preventDefault()
      setZoom((now) => stepZoom(now, event.deltaY < 0 ? 1 : -1))
    }
    area.addEventListener("wheel", onWheel, { passive: false })
    return () => area.removeEventListener("wheel", onWheel)
  }, [document])

  function goTo(next: number) {
    if (!pageCount) return
    setPage(clampPage(next, pageCount))
    setPageBox(undefined)
    scroller.current?.scrollTo?.({ top: 0 })
  }

  function fitWidth() {
    const width = scroller.current?.clientWidth
    if (!width || !pageSize) return
    const fit = (width - PAGE_MARGIN * 2) / pageSize.width
    setZoom(Math.min(Math.max(fit, MIN_ZOOM), MAX_ZOOM))
  }

  if (displayed?.error) {
    return (
      <p role="alert" className="text-destructive p-4 text-sm">
        {displayed.error}
      </p>
    )
  }

  return (
    <div className="flex size-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-2 py-1 text-sm">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Previous page"
          title="Previous page"
          disabled={!document || page <= 1}
          onClick={() => goTo(page - 1)}
        >
          <ChevronLeftIcon aria-hidden />
        </Button>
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
          className="bg-background h-6 w-14 rounded border px-1 text-center tabular-nums"
        />
        <span className="text-muted-foreground tabular-nums">
          {document ? `of ${pageCount}` : ""}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Next page"
          title="Next page"
          disabled={!document || page >= pageCount}
          onClick={() => goTo(page + 1)}
        >
          <ChevronRightIcon aria-hidden />
        </Button>
        <span className="bg-border mx-1 h-4 w-px" aria-hidden />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={!document || zoom <= MIN_ZOOM}
          onClick={() => setZoom((now) => stepZoom(now, -1))}
        >
          <MinusIcon aria-hidden />
        </Button>
        <span className="w-12 text-center tabular-nums">
          {Math.round(zoom * 100)}%
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={!document || zoom >= MAX_ZOOM}
          onClick={() => setZoom((now) => stepZoom(now, 1))}
        >
          <PlusIcon aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          disabled={!document}
          onClick={fitWidth}
        >
          Fit width
        </Button>
      </div>
      <div
        ref={scroller}
        role="document"
        aria-label={file.name}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === "PageDown" || event.key === "ArrowRight") {
            event.preventDefault()
            goTo(page + 1)
          } else if (event.key === "PageUp" || event.key === "ArrowLeft") {
            event.preventDefault()
            goTo(page - 1)
          }
        }}
        className="bg-muted/40 min-h-0 flex-1 overflow-auto p-4 outline-none"
      >
        {document && (
          <div
            ref={pageHost}
            className="pdf-page relative mx-auto bg-white shadow"
            style={
              pageSize
                ? {
                    width: pageSize.width * zoom,
                    height: pageSize.height * zoom,
                  }
                : undefined
            }
          />
        )}
      </div>
    </div>
  )
}
