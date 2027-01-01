import type { EditorView } from "@codemirror/view"
import type { SelectedFilesHost } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { type RefObject, useCallback, useEffect, useRef, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { NoteEditor } from "./note-editor.tsx"
import { writeSelectedText } from "./selected-text.ts"
import { messageOf, TabError, TabLoading } from "./tab-state.tsx"
import type { Theme } from "./theme.ts"
import { type OpenEditor, useAutosave, useOpenEditor } from "./use-autosave.ts"
import { useTaking } from "./use-taking.ts"
import { editableText } from "./vault-text.ts"

export function isSelectedTypst(name: string): boolean {
  return /.+\.typ$/i.test(name)
}

export function SelectedTypstTab({
  selected,
  file,
  engine,
  theme,
  saveRef,
  onEdit,
  onOpenWebLink,
}: {
  selected: SelectedFilesHost
  file: OpenedPluginFile
  engine: Engine
  theme: Theme
  saveRef?: RefObject<OpenEditor | undefined>
  /** Called with every edit. */
  onEdit?: () => void
  onOpenWebLink?: (url: string, system: boolean) => boolean
}) {
  const [opened, setOpened] = useState<{
    path: string
    attempt: number
    text?: string
    error?: string
  }>()
  // Counts the tries at reading the file; a new one reads it again.
  const [attempt, setAttempt] = useState(0)
  const save = useAutosave({
    path: file.path,
    outside: true,
    write: (id, value) => writeSelectedText(selected, id, value),
    onEdit,
  })
  const { opened: fileOpened, joined } = save
  useEffect(() => {
    let current = true
    selected
      .read(file.path)
      .then((bytes) => {
        if (!current) return
        const text = editableText(bytes, file.name)
        fileOpened(text)
        setOpened({ path: file.path, attempt, text })
      })
      .catch((cause: unknown) => {
        if (current)
          setOpened({ path: file.path, attempt, error: messageOf(cause) })
      })
    return () => {
      current = false
    }
  }, [selected, file.path, file.name, attempt, fileOpened])
  const view = useRef<EditorView | null>(null)
  const readAgain = useCallback(() => setAttempt((count) => count + 1), [])
  useOpenEditor(saveRef, file.name, save, useTaking(view, save, readAgain))
  const reportView = useCallback(
    (next: EditorView | null) => {
      view.current = next
      if (next) joined()
    },
    [joined],
  )
  const { text, error } =
    opened?.path === file.path && opened.attempt === attempt ? opened : {}
  if (error !== undefined)
    return (
      <TabError
        title="File could not be opened"
        detail={error}
        onRetry={() => setAttempt((count) => count + 1)}
      />
    )
  if (text === undefined) return <TabLoading />
  return (
    <NoteEditor
      engine={engine}
      title={file.name}
      path={file.path}
      text={text}
      theme={theme}
      onChange={save.edit}
      save={save}
      onView={reportView}
      file={file}
      links={{
        resolve: async () => "missing",
        follow: () => {},
        openWeb: (url, system) => onOpenWebLink?.(url, system) ?? false,
      }}
    />
  )
}
