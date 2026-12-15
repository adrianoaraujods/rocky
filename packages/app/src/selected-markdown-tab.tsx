import type { Client, SelectedFilesHost } from "@rocky/client"
import { useMemo, type RefObject } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { MarkdownTab } from "./markdown-tab.tsx"

/** A Markdown document backed only by the selected file handle. */
export function SelectedMarkdownTab({
  client,
  selected,
  file,
  saveRef,
  onOpenWebLink,
}: {
  client: Client
  selected: SelectedFilesHost
  file: OpenedPluginFile
  saveRef?: RefObject<(() => Promise<void>) | undefined>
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
        await selected.write(path, new TextEncoder().encode(text))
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
      onFollowLink={() => {}}
      onOpenWebLink={onOpenWebLink}
    />
  )
}
