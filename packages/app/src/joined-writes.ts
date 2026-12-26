import type { Client } from "@rocky/client"

import { mergedText } from "./text-merge.ts"
import { editableText } from "./vault-text.ts"

type Files = Pick<Client, "readFile" | "writeFile" | "writeFileBytes">

/**
 * The vault's `files` for one page of a plugin. The text it writes in a file
 * that changed since it read or wrote it joins the change, instead of undoing
 * it. A file it never read, or that is not text, is replaced.
 */
export function joinedWrites(files: Files): Files {
  // What the page last read or wrote in each file.
  const known = new Map<string, Uint8Array>()
  // One thing at a time in each file, so that `known` is what the page knows.
  const last = new Map<string, Promise<unknown>>()
  function next<T>(path: string, run: () => Promise<T>): Promise<T> {
    const result = (last.get(path) ?? Promise.resolve()).then(run)
    last.set(
      path,
      result.catch(() => {}),
    )
    return result
  }

  async function joined(path: string, text: string): Promise<string> {
    const base = known.get(path)
    const now = base && (await files.readFile(path))
    if (!base || !now) return text
    let before: string
    let theirs: string
    try {
      before = editableText(base, path)
      theirs = editableText(now, path)
    } catch {
      return text
    }
    return theirs === before ? text : mergedText(before, text, theirs, "edits")
  }

  return {
    readFile: (path) =>
      next(path, async () => {
        const bytes = await files.readFile(path)
        if (bytes) known.set(path, bytes)
        else known.delete(path)
        return bytes
      }),
    writeFile: (path, text) =>
      next(path, async () => {
        await files.writeFile(path, await joined(path, text))
        // Not what it was joined with, which the page has not seen.
        known.set(path, new TextEncoder().encode(text))
      }),
    writeFileBytes: (path, bytes) =>
      next(path, async () => {
        await files.writeFileBytes(path, bytes)
        known.set(path, bytes)
      }),
  }
}
