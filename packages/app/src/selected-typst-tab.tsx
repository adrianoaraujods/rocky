import type { SelectedFilesHost } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { type RefObject, useCallback, useEffect, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { NoteEditor } from "./note-editor.tsx"
import type { Theme } from "./theme.ts"
import { describeSave, useAutosave } from "./use-autosave.ts"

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
  const [text, setText] = useState<string>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let current = true
    selected.read(file.path).then(
      (bytes) => {
        try {
          const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
            bytes,
          )
          if (current) setText(decoded)
        } catch (cause) {
          if (current) setError(String(cause))
        }
      },
      (cause) => {
        if (current) setError(String(cause))
      },
    )
    return () => {
      current = false
    }
  }, [selected, file.path])
  const write = useCallback(
    (value: string) =>
      selected.write(file.path, new TextEncoder().encode(value)),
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
  if (error) return <p>File could not be opened: {error}</p>
  if (text === undefined) return null
  return (
    <>
      <output className="text-muted-foreground mx-auto block w-full max-w-3xl px-6 pt-4 text-xs">
        {describeSave(save)}
      </output>
      <NoteEditor
        engine={engine}
        title={file.name}
        path={file.path}
        text={text}
        theme={theme}
        onChange={save.edit}
        links={{
          resolve: async () => "missing",
          follow: () => {},
          openWeb: (url, system) => onOpenWebLink?.(url, system) ?? false,
        }}
      />
    </>
  )
}
