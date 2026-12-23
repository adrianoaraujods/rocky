import type { SelectedFilesHost } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { type RefObject, useCallback, useEffect, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { NoteEditor } from "./note-editor.tsx"
import { writeSelectedText } from "./selected-text.ts"
import { messageOf, TabError, TabLoading } from "./tab-state.tsx"
import type { Theme } from "./theme.ts"
import { useAutosave } from "./use-autosave.ts"

export function isSelectedTypst(name: string): boolean {
  return /.+\.typ$/i.test(name)
}

export function SelectedTypstTab({
  selected,
  file,
  engine,
  theme,
  saveRef,
  onOpenWebLink,
}: {
  selected: SelectedFilesHost
  file: OpenedPluginFile
  engine: Engine
  theme: Theme
  saveRef?: RefObject<(() => Promise<void>) | undefined>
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
  useEffect(() => {
    let current = true
    selected.read(file.path).then(
      (bytes) => {
        try {
          const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
            bytes,
          )
          if (current) setOpened({ path: file.path, attempt, text: decoded })
        } catch {
          if (current)
            setOpened({
              path: file.path,
              attempt,
              error: "It is not UTF-8 text, so it can't be edited here.",
            })
        }
      },
      (cause: unknown) => {
        if (current)
          setOpened({ path: file.path, attempt, error: messageOf(cause) })
      },
    )
    return () => {
      current = false
    }
  }, [selected, file.path, attempt])
  const write = useCallback(
    (value: string) => writeSelectedText(selected, file.path, value),
    [selected, file.path],
  )
  const save = useAutosave(write)
  const { flush } = save
  useEffect(() => {
    if (!saveRef) return
    saveRef.current = flush
    return () => {
      if (saveRef.current === flush) saveRef.current = undefined
    }
  }, [saveRef, flush])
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
      file={file}
      links={{
        resolve: async () => "missing",
        follow: () => {},
        openWeb: (url, system) => onOpenWebLink?.(url, system) ?? false,
      }}
    />
  )
}
