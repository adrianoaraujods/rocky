import { type CSSProperties, memo, useEffect, useRef, useState } from "react"

import type { PdfDocument } from "./pdf-document.ts"
import { messageOf } from "./tab-state.tsx"

/** Gives a canvas's memory back now, not when the browser gets to it. */
function empty(canvas: HTMLCanvasElement) {
  canvas.width = 0
  canvas.height = 0
}

/**
 * One page of a PDF at its place in the column. `drawn` is false for a page
 * that is only there for the text selected in it.
 */
export const PdfPageView = memo(function PdfPageView({
  document,
  number,
  zoom,
  top,
  width,
  height,
  drawn,
}: {
  document: PdfDocument
  number: number
  zoom: number
  top: number
  width: number
  height: number
  drawn: boolean
}) {
  const [error, setError] = useState<string>()
  const picture = useRef<HTMLDivElement>(null)
  const text = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = picture.current
    if (!host || !drawn) return
    let current = true
    let stop: (() => void) | undefined
    void (async () => {
      try {
        const page = await document.getPage(number)
        if (!current) return
        // A new canvas per draw: the one on screen, stretched to the new zoom,
        // stays until this one is ready.
        const canvas = window.document.createElement("canvas")
        const drawing = page.render(canvas, zoom, window.devicePixelRatio || 1)
        stop = () => {
          drawing.cancel()
          if (canvas.parentNode !== host) empty(canvas)
        }
        await drawing.done
        if (!current) return
        for (const old of host.querySelectorAll("canvas")) empty(old)
        host.replaceChildren(canvas)
        setError(undefined)
      } catch (cause) {
        if (current) setError(messageOf(cause))
      }
    })()
    return () => {
      current = false
      stop?.()
    }
  }, [document, number, zoom, drawn])

  useEffect(() => {
    const host = picture.current
    if (!host || !drawn) return
    return () => {
      for (const canvas of host.querySelectorAll("canvas")) empty(canvas)
      host.replaceChildren()
    }
  }, [drawn])

  useEffect(() => {
    if (!drawn) return
    return () => {
      // A document that was closed has nothing left to free.
      document.getPage(number).then(
        (page) => page.release(),
        () => {},
      )
    }
  }, [document, number, drawn])

  useEffect(() => {
    let current = true
    let stop: (() => void) | undefined
    void (async () => {
      try {
        const page = await document.getPage(number)
        if (!current) return
        const layer = window.document.createElement("div")
        layer.className = "textLayer"
        const filling = page.renderText(layer)
        stop = () => filling.cancel()
        await filling.done
        if (current) text.current?.replaceChildren(layer)
      } catch (cause) {
        if (current) setError(messageOf(cause))
      }
    })()
    return () => {
      current = false
      stop?.()
    }
  }, [document, number])

  return (
    <div
      data-pdf-page={number}
      className="absolute inset-x-0 top-(--pdf-page-top) mx-auto h-(--pdf-page-height) w-(--pdf-page-width) bg-white shadow"
      style={
        {
          "--pdf-zoom": zoom,
          "--pdf-page-top": `${top}px`,
          "--pdf-page-width": `${width}px`,
          "--pdf-page-height": `${height}px`,
        } as CSSProperties
      }
    >
      <div ref={picture} className="size-full" />
      <div ref={text} />
      {error !== undefined && (
        <p
          role="alert"
          className="absolute inset-x-0 top-0 p-4 text-sm text-black"
        >
          Page {number} could not be shown: {error}
        </p>
      )}
    </div>
  )
})
