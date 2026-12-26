import type { Client, SelectedFilesHost } from "@rocky/client"
import { useMemo, type RefObject } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { MarkdownTab } from "./markdown-tab.tsx"
import { writeSelectedText } from "./selected-text.ts"
import type { OpenEditor } from "./use-autosave.ts"

/** A Markdown document backed only by the selected file handle. */
export function SelectedMarkdownTab({
  client,
  selected,
  file,
  saveRef,
  onEdit,
  onOpenWebLink,
}: {
  client: Client
  selected: SelectedFilesHost
  file: OpenedPluginFile
  saveRef?: RefObject<OpenEditor | undefined>
  /** Called with every edit. */
  onEdit?: () => void
  onOpenWebLink?: (url: string, system: boolean) => boolean
}) {
  const isolated = useMemo(
    () => ({
      readFile: async (path: string) => {
        if (path !== file.path) throw new Error("File is outside this document")
        return selected.read(path)
      },
      writeFile: async (path: string, text: string) => {
        if (path !== file.path) throw new Error("File is outside this document")
        await writeSelectedText(selected, path, text)
      },
      readProperties: client.readProperties,
      writeProperties: client.writeProperties,
      resolveLink: async () => ({ status: "missing" as const, heading: null }),
    }),
    [client, selected, file.path],
  )
  return (
    <MarkdownTab
      client={isolated}
      file={file}
      saveRef={saveRef}
      onEdit={onEdit}
      onFollowLink={() => {}}
      onOpenWebLink={onOpenWebLink}
    />
  )
}
