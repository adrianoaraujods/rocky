import "@rocky/editor/theme.css"
import "./note-editor.css"

import { EditorView } from "@codemirror/view"
import {
  livePreview,
  type PreviewMode,
  previewModeEffect,
  recompileEffect,
  TYPST_EDITOR_LINE_HEIGHT,
} from "@rocky/editor"
import { darkTheme, type Engine, lightTheme } from "@rocky/engine"
import { cn } from "@rocky/ui/lib/utils"
import { useEffect, useRef, useState } from "react"

import { frameTheme } from "./frame-theme.ts"
import type { Theme } from "./theme.ts"
import { ViewModeSwitch } from "./view-mode-switch.tsx"
import type { ViewMode } from "./view-mode.ts"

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

/** The mode of the editor that owns the note's text, per view mode. */
const editorMode: Record<ViewMode, PreviewMode> = {
  live: "live",
  source: "source",
  split: "source",
  read: "read",
}

/**
 * A note in the editor, shown in one of four view modes: live preview (every
 * block rendered except the one under the cursor), source, split (source
 * beside a rendered preview) or read.
 */
export function NoteEditor({
  engine,
  title,
  path,
  text,
  theme,
  onChange,
}: NoteEditorProps) {
  const note = useRef<HTMLElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const previewHost = useRef<HTMLDivElement>(null)
  // Read at edit time, so a new callback never reopens the editor.
  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  }, [onChange])
  const view = useRef<EditorView | null>(null)
  const preview = useRef<EditorView | null>(null)
  const [mode, setMode] = useState<ViewMode>("live")
  // The mode a newly opened editor starts in.
  const modeRef = useRef(mode)
  const [error, setError] = useState<string>()
  // The editor opens once the engine is configured, so its first compile is
  // already in the right theme and is the only one.
  const [configured, setConfigured] = useState(false)

  // Frames are typeset in the note view's colour tokens, read once the app's
  // theme class is in place (the app applies it in a layout effect).
  useEffect(() => {
    const element = note.current
    if (!element) return
    let current = true
    engine
      .configure({
        theme: frameTheme(element, theme === "dark" ? darkTheme : lightTheme),
        lineHeightRatio: TYPST_EDITOR_LINE_HEIGHT,
      })
      .then(() => {
        if (!current) return
        if (!view.current) return setConfigured(true)
        for (const editor of [view.current, preview.current])
          editor?.dispatch({ effects: recompileEffect.of(null) })
      })
      .catch((cause: unknown) => {
        if (current) setError(String(cause))
      })
    return () => {
      current = false
    }
  }, [engine, theme])

  // The editor owns the text once it opens; a new `text` opens a new editor
  // (saving edits comes with vaults, M1). Its edits reach the split preview.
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
          mode: editorMode[modeRef.current],
          onError: (cause) => setError(String(cause)),
        }),
        EditorView.contentAttributes.of({ "aria-label": `${title} source` }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) changed.current?.(update.state.doc.toString())
        }),
      ],
      dispatchTransactions(transactions, target) {
        target.update(transactions)
        for (const transaction of transactions)
          if (transaction.docChanged)
            preview.current?.dispatch({ changes: transaction.changes })
      },
    })
    view.current = editor
    return () => {
      view.current = null
      editor.destroy()
    }
  }, [configured, engine, path, text, title])

  useEffect(() => {
    modeRef.current = mode
    view.current?.dispatch({
      effects: previewModeEffect.of(editorMode[mode]),
    })
  }, [mode])

  // Split mode adds a read-only preview of the editor's text.
  useEffect(() => {
    const parent = previewHost.current
    const editor = view.current
    if (mode !== "split" || !configured || !parent || !editor) return
    const mirror = new EditorView({
      parent,
      doc: editor.state.doc,
      extensions: [
        livePreview({
          engine,
          path,
          mode: "read",
          onError: (cause) => setError(String(cause)),
        }),
        EditorView.contentAttributes.of({ "aria-label": `${title} preview` }),
      ],
    })
    preview.current = mirror
    return () => {
      preview.current = null
      mirror.destroy()
    }
  }, [mode, configured, engine, path, title])

  const split = mode === "split"

  return (
    <article
      ref={note}
      aria-label={title}
      data-note-editor=""
      data-view-mode={mode}
      className={cn(
        "mx-auto flex w-full flex-col gap-4 px-6 py-4",
        split ? "max-w-6xl" : "max-w-3xl",
      )}
    >
      <div className="flex justify-end">
        <ViewModeSwitch mode={mode} onChange={setMode} />
      </div>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          The note could not be rendered: {error}
        </p>
      )}
      <div className={cn("grid gap-6", split && "md:grid-cols-2")}>
        <div ref={host} className="min-w-0" />
        <div
          ref={previewHost}
          hidden={!split}
          className="min-w-0 md:border-l md:pl-6"
        />
      </div>
    </article>
  )
}
