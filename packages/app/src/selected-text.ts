import type { SelectedFilesHost } from "@rocky/client"

const MARK = [0xef, 0xbb, 0xbf]

/**
 * Saves `text` in the selected file `id`. A UTF-8 byte order mark the file has
 * stays, though `text`, read without it, has none. The vault does the same for
 * its own files.
 */
export async function writeSelectedText(
  selected: Pick<SelectedFilesHost, "read" | "write">,
  id: string,
  text: string,
): Promise<void> {
  // One that is gone or cannot be read has no mark to keep.
  const before = await selected.read(id).catch(() => new Uint8Array())
  const marked = MARK.every((byte, at) => before[at] === byte)
  await selected.write(
    id,
    new TextEncoder().encode(marked ? `\uFEFF${text}` : text),
  )
}
