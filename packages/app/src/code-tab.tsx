import "./code-tab.css"

import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands"
import {
  bracketMatching,
  indentOnInput,
  LanguageDescription,
  syntaxHighlighting,
} from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import {
  Annotation,
  Compartment,
  EditorState,
  type Extension,
} from "@codemirror/state"
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view"
import { classHighlighter } from "@lezer/highlight"
import { type RefObject, useCallback, useEffect, useRef, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { describeSave, useAutosave } from "./use-autosave.ts"

/** Marks a replacement of the text that did not come from the user. */
const external = Annotation.define<boolean>()

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono, ui-monospace, monospace)",
    fontSize: "0.875rem",
    lineHeight: "1.5",
    overflow: "auto",
  },
  ".cm-gutters": {
    backgroundColor: "var(--muted)",
    color: "var(--muted-foreground)",
    border: "none",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in oklab, var(--muted) 60%, transparent)",
  },
  ".cm-activeLineGutter": { backgroundColor: "var(--accent)" },
  ".cm-cursor": { borderLeftColor: "var(--foreground)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "color-mix(in oklab, var(--primary) 25%, transparent)",
  },
  ".cm-matchingBracket": {
    backgroundColor: "color-mix(in oklab, var(--primary) 25%, transparent)",
  },
})

export type CodeTabProps = {
  file: OpenedPluginFile
  /** Reads the file's text; rejects with a readable message when it can't. */
  read: (path: string) => Promise<string>
  /** Saves the file's whole text. */
  write: (path: string, text: string) => Promise<void>
  /**
   * Changes when the file changed outside this tab (the watcher's sweep, or
   * another tab's save): the text is read again and replaces the editor's.
   */
  revision?: number
  /** Receives a function that saves pending edits now. */
  saveRef?: RefObject<(() => Promise<void>) | undefined>
  /** Called with the path and text after a save landed. */
  onSaved?: (path: string, text: string) => void
  /** Receives the editor's view while it exists (`null` otherwise). */
  viewRef?: RefObject<EditorView | null>
  /**
   * Called with the whole text when the editor first shows it, after every
   * edit, and when it is replaced from outside.
   */
  onText?: (text: string) => void
  /** Extra extensions for the editor, such as the link picker's keys. */
  extensions?: Extension[]
  /** Configures extensions that need the file’s initial source. */
  documentExtensions?: (text: string) => Extension
}

/**
 * A code or plain-text file in CodeMirror 6, with the syntax highlighting
 * its extension asks for. Edits are saved once typing pauses, and when the
 * tab closes.
 */
export function CodeTab({
  file,
  read,
  write,
  revision = 0,
  saveRef,
  onSaved,
  viewRef,
  onText,
  extensions: extra,
  documentExtensions,
}: CodeTabProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const language = useRef(new Compartment())
  const [error, setError] = useState<string>()
  const lastWritten = useRef("")

  // Read at edit time, so the editor is never rebuilt for a new callback.
  const readRef = useRef(read)
  const writeRef = useRef(write)
  const onTextRef = useRef(onText)
  const extraRef = useRef(extra)
  const documentExtensionsRef = useRef(documentExtensions)
  useEffect(() => {
    readRef.current = read
    writeRef.current = write
    onTextRef.current = onText
    extraRef.current = extra
    documentExtensionsRef.current = documentExtensions
  }, [read, write, onText, extra, documentExtensions])

  const writeText = useCallback(
    (text: string) => {
      lastWritten.current = text
      return writeRef.current(file.path, text)
    },
    [file.path],
  )
  const save = useAutosave(
    writeText,
    useCallback(
      () => onSaved?.(file.path, lastWritten.current),
      [onSaved, file.path],
    ),
  )
  const { edit, flush, discard } = save
  const editRef = useRef(edit)
  useEffect(() => {
    editRef.current = edit
  }, [edit])

  useEffect(() => {
    if (!saveRef) return
    saveRef.current = flush
    return () => {
      if (saveRef.current === flush) saveRef.current = undefined
    }
  }, [saveRef, flush])

  // The editor for this file: built once its text is read, and rebuilt for
  // another file.
  useEffect(() => {
    let current = true
    let created: EditorView | undefined
    void readRef.current(file.path).then(
      (text) => {
        if (!current || !host.current) return
        setError(undefined)
        const extensions: Extension[] = [
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          syntaxHighlighting(classHighlighter),
          EditorState.tabSize.of(2),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          language.current.of([]),
          editorTheme,
          ...(extraRef.current ?? []),
          documentExtensionsRef.current?.(text) ?? [],
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return
            const doc = update.state.doc.toString()
            if (!update.transactions.some((tr) => tr.annotation(external))) {
              editRef.current(doc)
            }
            onTextRef.current?.(doc)
          }),
        ]
        created = new EditorView({
          parent: host.current,
          state: EditorState.create({ doc: text, extensions }),
        })
        view.current = created
        if (viewRef) viewRef.current = created
        onTextRef.current?.(text)
        const description = LanguageDescription.matchFilename(
          languages,
          file.name,
        )
        if (description) {
          void description.load().then(
            (support) => {
              if (current && created) {
                created.dispatch({
                  effects: language.current.reconfigure(support),
                })
              }
            },
            // A grammar that fails to load leaves the file as plain text.
            () => {},
          )
        }
      },
      (cause: unknown) => {
        if (!current) return
        setError(cause instanceof Error ? cause.message : String(cause))
      },
    )
    return () => {
      current = false
      created?.destroy()
      view.current = null
      if (viewRef) viewRef.current = null
    }
  }, [file.path, file.name, viewRef])

  // A change from outside: take the new text in place, dropping edits made
  // on the old one.
  const loadedRevision = useRef(revision)
  useEffect(() => {
    if (loadedRevision.current === revision) return
    loadedRevision.current = revision
    let current = true
    void readRef.current(file.path).then(
      (text) => {
        const editor = view.current
        if (!current || !editor || editor.state.doc.toString() === text) return
        discard()
        editor.dispatch({
          changes: { from: 0, to: editor.state.doc.length, insert: text },
          annotations: external.of(true),
        })
      },
      (cause: unknown) => {
        if (current)
          setError(cause instanceof Error ? cause.message : String(cause))
      },
    )
    return () => {
      current = false
    }
  }, [revision, file.path, discard])

  return (
    <div data-code-editor className="flex size-full min-h-0 flex-col">
      <output className="text-muted-foreground block px-3 pt-1 text-xs">
        {describeSave(save)}
      </output>
      {error && (
        <p role="alert" className="text-destructive p-3 text-sm">
          {error}
        </p>
      )}
      <div ref={host} className="min-h-0 flex-1" />
    </div>
  )
}
