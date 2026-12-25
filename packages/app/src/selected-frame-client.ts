import type { Client, SelectedFilesHost } from "@rocky/client"

import { writeSelectedText } from "./selected-text.ts"

/** Restrict a selected-file frame to the one handle the user picked. */
export function selectedFrameClient(
  client: Pick<Client, "readPluginFile">,
  selected: SelectedFilesHost,
  handle: string,
  name: string,
): Pick<
  Client,
  "readFile" | "writeFile" | "writeFileBytes" | "readPluginFile"
> {
  const check = (path: string) => {
    if (path !== name) throw new Error("File is outside this document")
  }
  return {
    readPluginFile: client.readPluginFile,
    readFile: async (path) => {
      check(path)
      return selected.read(handle)
    },
    writeFile: async (path, text) => {
      check(path)
      await writeSelectedText(selected, handle, text)
    },
    writeFileBytes: async (path, bytes) => {
      check(path)
      await selected.write(handle, bytes)
    },
  }
}
