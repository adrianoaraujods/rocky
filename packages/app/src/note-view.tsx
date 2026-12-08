import {
  type CompileResult,
  darkTheme,
  type Engine,
  type Frame,
  lightTheme,
} from "@rocky/engine"
import { useEffect, useRef, useState } from "react"

import type { Theme } from "./theme.ts"

export type NoteViewProps = {
  engine: Engine
  /** Accessible name of the note, such as its title. */
  title: string
  path: string
  text: string
  theme: Theme
}

type Rendered = {
  frames: (Frame & { svg: string })[]
  defs: string | null
}

/**
 * A note shown read-only as its rendered Typst frames (M0). The live-preview
 * editor (#42) replaces it.
 */
export function NoteView({ engine, title, path, text, theme }: NoteViewProps) {
  const container = useRef<HTMLDivElement>(null)
  const svgCache = useRef(new Map<number, string>())
  const [width, setWidth] = useState(0)
  const [rendered, setRendered] = useState<Rendered>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    const element = container.current
    if (!element) return
    const measure = () => setWidth(Math.floor(element.clientWidth))
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (width <= 0) return
    let current = true
    const cache = svgCache.current
    engine
      .configure({ theme: theme === "dark" ? darkTheme : lightTheme })
      .then(() =>
        engine.compile({ path, text, width, knownFrames: cache.keys() }),
      )
      .then((result: CompileResult) => {
        if (!current) return
        const frames = result.frames.map((frame) => {
          const svg = frame.svg ?? cache.get(frame.hash) ?? ""
          return { ...frame, svg }
        })
        cache.clear()
        for (const frame of frames) cache.set(frame.hash, frame.svg)
        setRendered({ frames, defs: result.defs })
        setError(undefined)
      })
      .catch((cause: unknown) => {
        if (current) setError(String(cause))
      })
    return () => {
      current = false
    }
  }, [engine, path, text, width, theme])

  return (
    <article
      aria-label={title}
      aria-busy={!rendered && !error}
      className="mx-auto w-full max-w-3xl px-6 py-8"
    >
      {error && (
        <p role="alert" className="text-destructive text-sm">
          The note could not be rendered: {error}
        </p>
      )}
      {rendered?.defs && (
        <svg aria-hidden="true" width="0" height="0" className="absolute">
          <defs dangerouslySetInnerHTML={{ __html: rendered.defs }} />
        </svg>
      )}
      <div ref={container} className="flex flex-col gap-4">
        {rendered?.frames.map((frame) => (
          <figure
            key={`${frame.from}:${frame.hash}`}
            aria-label="Rendered Typst"
            data-typst-frame=""
            dangerouslySetInnerHTML={{ __html: frame.svg }}
          />
        ))}
      </div>
    </article>
  )
}
