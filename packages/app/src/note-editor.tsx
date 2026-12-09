import "@rocky/editor/theme.css"
import "./note-editor.css"

import { EditorView } from "@codemirror/view"
import {
  livePreview,
  recompileEffect,
  TYPST_EDITOR_LINE_HEIGHT,
} from "@rocky/editor"
import { darkTheme, type Engine, lightTheme } from "@rocky/engine"
import { useEffect, useRef, useState } from "react"

import type { Theme } from "./theme.ts"

export type NoteEditorProps = {
  engine: Engine
  /** Accessible name of the note, such as its title. */
  title: string
  path: string
  /** The note's text when the editor opens. */
  text: string
  theme: Theme
  /** Called with the whole text after every edit. */
  onChange?: (text: string) => void
}

/**
 * A note in the live-preview editor: every block is shown as its rendered
 * Typst frame except the one under the cursor, which shows its source.
 */
export function NoteEditor({
  engine,
  title,
  path,
  text,
  theme,
  onChange,
}: NoteEditorProps) {
  const host = useRef<HTMLDivElement>(null)
  // Read at edit time, so a new callback never reopens the editor.
  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  }, [onChange])
  const view = useRef<EditorView | null>(null)
  const [error, setError] = useState<string>()
  // The editor opens once the engine is configured, so its first compile is
  // already in the right theme and is the only one.
  const [configured, setConfigured] = useState(false)

  useEffect(() => {
    let current = true
    engine
      .configure({
        theme: theme === "dark" ? darkTheme : lightTheme,
        lineHeightRatio: TYPST_EDITOR_LINE_HEIGHT,
      })
      .then(() => {
        if (!current) return
        if (view.current)
          view.current.dispatch({ effects: recompileEffect.of(null) })
        else setConfigured(true)
      })
      .catch((cause: unknown) => {
        if (current) setError(String(cause))
      })
    return () => {
      current = false
    }
  }, [engine, theme])

  // The editor owns the text once it opens; a new `text` opens a new editor
  // (saving edits comes with vaults, M1).
  useEffect(() => {
    const parent = host.current
    if (!parent || !configured) return
    const editor = new EditorView({
      parent,
      doc: text,
      extensions: [
        livePreview({
          engine,
          path,
          onError: (cause) => setError(String(cause)),
        }),
        EditorView.contentAttributes.of({ "aria-label": `${title} source` }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) changed.current?.(update.state.doc.toString())
        }),
      ],
    })
    view.current = editor
    return () => {
      view.current = null
      editor.destroy()
    }
  }, [configured, engine, path, text, title])

  return (
    <article
      aria-label={title}
      data-note-editor=""
      className="mx-auto w-full max-w-3xl px-6 py-8"
    >
      {error && (
        <p role="alert" className="text-destructive text-sm">
          The note could not be rendered: {error}
        </p>
      )}
      <div ref={host} />
    </article>
  )
}
