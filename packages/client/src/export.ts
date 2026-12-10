/**
 * Exporting the open vault as a zip the browser can download: every file
 * under the vault root, except Rocky's own state (`.rocky/`) and git's
 * (`.git/`). Only the transports whose storage is a `StorageBackend` can
 * walk it (the Worker transport, via `serve.ts`).
 */
import type { StorageBackend } from "./storage.ts"
import { buildZip, type ZipEntry } from "./zip.ts"

/** The folders Rocky and git keep for themselves; never exported. */
const KEPT_ASIDE = new Set([".rocky", ".git"])

/** Every file under `folder`, folders before their contents, by name. */
async function walk(
  backend: StorageBackend,
  folder: string,
): Promise<ZipEntry[]> {
  const listed = await backend.list(folder)
  if (!listed) return []
  const entries: ZipEntry[] = []
  for (const entry of listed.toSorted((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (KEPT_ASIDE.has(entry.name)) continue
    const path = folder ? `${folder}/${entry.name}` : entry.name
    if (entry.kind === "folder") {
      entries.push({ path, bytes: null })
      entries.push(...(await walk(backend, path)))
    } else {
      const bytes = await backend.read(path)
      if (bytes !== null) entries.push({ path, bytes })
    }
  }
  return entries
}

/** The vault behind `backend` as a zip: one entry per file, folders kept. */
export async function exportVaultZip(
  backend: StorageBackend,
): Promise<Uint8Array> {
  return buildZip(await walk(backend, ""))
}