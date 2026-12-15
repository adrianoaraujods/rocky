import type { Client, SelectedFilesHost } from "@rocky/client"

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
      await selected.write(handle, new TextEncoder().encode(text))
    },
    writeFileBytes: async (path, bytes) => {
      check(path)
      await selected.write(handle, bytes)
    },
  }
}
