/**
 * Storage backends written in JS for `rocky-wasm` (ADR-0019). Paths are
 * vault-relative and `/`-separated; the vault root is "".
 */

/** Must stay in step with `StorageBackend` in crates/rocky-wasm. */
export interface StorageBackend {
  /** The file's bytes, or null when there is no file at `path`. */
  read(path: string): Promise<Uint8Array | null>
  /** Creates or replaces the file, creating missing folders. */
  write(path: string, bytes: Uint8Array): Promise<void>
  /** Creates the folder and any missing folders above it. */
  createFolder(path: string): Promise<void>
  /** Removes the file or folder (with its contents); nothing there is fine. */
  delete(path: string): Promise<void>
  /**
   * What the folder directly contains, or null when there is no folder. A
   * file's `version` spares the watcher from reading it on every sweep; it is
   * not needed when `versions` is false.
   */
  list(path: string, versions?: boolean): Promise<StorageEntry[] | null>
  /** What is at `path`, or null when nothing is. */
  stat(path: string): Promise<StorageStat | null>
}

export type StorageEntry = {
  name: string
  kind: "file" | "folder"
  /** Which version of the file this is, when known without reading it. */
  version?: {
    size: number
    /** Milliseconds since the Unix epoch. */
    modified: number
    /** Whether it has been left alone long enough for a new write to show. */
    settled: boolean
  }
}

/**
 * How long ago a file must have changed for its version to be settled, as
 * `FileVersion::SETTLED_AFTER_MS` in rocky-core.
 */
const SETTLED_AFTER_MS = 2500

export type StorageStat = {
  kind: "file" | "folder"
  size: number
  /** Milliseconds since the Unix epoch. */
  modified?: number
}

/**
 * A vault inside a directory handle: an OPFS directory, or (later) a folder
 * the user picked with the File System Access API.
 */
export function directoryStorage(
  root: FileSystemDirectoryHandle,
): StorageBackend {
  /** The folder at `parts`, or null when it (or a folder above) is missing. */
  async function folder(
    parts: string[],
    create = false,
  ): Promise<FileSystemDirectoryHandle | null> {
    let current = root
    for (const name of parts) {
      try {
        current = await current.getDirectoryHandle(name, { create })
      } catch (error) {
        if (isMissing(error)) return null
        throw error
      }
    }
    return current
  }

  /** The parent folder and the name of the last segment of `path`. */
  async function parentOf(path: string, create = false) {
    const parts = segments(path)
    const name = parts.pop()
    if (name === undefined) return null
    const parent = await folder(parts, create)
    return parent && { parent, name }
  }

  /**
   * The folders that the reads under way are looking up, by path. Reading a
   * vault asks for many files of a folder together, and walking down to it for
   * each took longer than reading them. Nothing is kept once the reads are
   * done, as a folder can be replaced by another outside Rocky.
   */
  const lookups = new Map<string, Promise<FileSystemDirectoryHandle | null>>()
  let reads = 0

  function sharedFolder(
    path: string,
  ): Promise<FileSystemDirectoryHandle | null> {
    if (!path) return Promise.resolve(root)
    let found = lookups.get(path)
    if (!found) {
      const slash = path.lastIndexOf("/")
      found = sharedFolder(path.slice(0, Math.max(slash, 0))).then(
        async (parent) => {
          try {
            return (
              (await parent?.getDirectoryHandle(path.slice(slash + 1))) ?? null
            )
          } catch (error) {
            if (isMissing(error)) return null
            throw error
          }
        },
      )
      lookups.set(path, found)
    }
    return found
  }

  async function fileHandle(path: string) {
    const found = await parentOf(path)
    if (!found) return null
    try {
      return await found.parent.getFileHandle(found.name)
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  }

  return {
    async read(path) {
      const parts = segments(path)
      const name = parts.pop()
      if (name === undefined) return null
      reads++
      try {
        const parent = await sharedFolder(parts.join("/"))
        const handle = await parent?.getFileHandle(name)
        return handle ? await contentOf(handle) : null
      } catch (error) {
        if (isMissing(error)) return null
        throw error
      } finally {
        if (--reads === 0) lookups.clear()
      }
    },

    async write(path, bytes) {
      // A plain ArrayBuffer copy, made before anything is awaited: the bytes
      // may be a view of WASM memory, which another call can grow meanwhile,
      // and that empties the view.
      const data = new Uint8Array(bytes)
      const found = await parentOf(path, true)
      if (!found) throw new Error(`Cannot write the vault root`)
      const handle = await found.parent.getFileHandle(found.name, {
        create: true,
      })
      if ("createWritable" in handle) {
        const writable = await handle.createWritable()
        await writable.write(data)
        await writable.close()
      } else {
        // Workers in browsers without createWritable (older Safari).
        const access = await (
          handle as FileSystemFileHandle & {
            createSyncAccessHandle(): Promise<FileSystemSyncAccessHandle>
          }
        ).createSyncAccessHandle()
        try {
          access.truncate(0)
          access.write(data, { at: 0 })
          access.flush()
        } finally {
          access.close()
        }
      }
    },

    async createFolder(path) {
      await folder(segments(path), true)
    },

    async delete(path) {
      const found = await parentOf(path)
      if (!found) return
      try {
        await found.parent.removeEntry(found.name, { recursive: true })
      } catch (error) {
        if (!isMissing(error)) throw error
      }
    },

    async list(path, versions = true) {
      const dir = await folder(segments(path))
      if (!dir) return null
      const entries: Promise<StorageEntry>[] = []
      for await (const [name, handle] of dir.entries())
        entries.push(
          handle.kind === "directory" || !versions
            ? Promise.resolve({
                name,
                kind: handle.kind === "directory" ? "folder" : "file",
              })
            : versionOf(handle as FileSystemFileHandle).then((version) => ({
                name,
                kind: "file",
                ...(version && { version }),
              })),
        )
      return Promise.all(entries)
    },

    async stat(path) {
      if (segments(path).length === 0) return { kind: "folder", size: 0 }
      // Nothing is inside a folder that is missing (or is a file).
      const found = await parentOf(path)
      if (!found) return null
      try {
        await found.parent.getDirectoryHandle(found.name)
        return { kind: "folder", size: 0 }
      } catch (error) {
        if (!isMissing(error)) throw error
      }
      const handle = await fileHandle(path)
      if (!handle) return null
      const file = await handle.getFile()
      return { kind: "file", size: file.size, modified: file.lastModified }
    },
  }
}

/** How often a file is asked for again that is replaced as it is read. */
const READS = 20

/**
 * What the file holds. A write, in another tab or by another program, replaces
 * the file, and what `getFile` gave before it can't be read any more: Chromium
 * then says that it can't be read, or even that it is not there, and Firefox
 * that the reading was aborted. It is there, with its new content.
 */
async function contentOf(handle: FileSystemFileHandle): Promise<Uint8Array> {
  for (let read = 1; ; read++) {
    // A file that is gone fails here.
    const file = await handle.getFile()
    try {
      return new Uint8Array(await file.arrayBuffer())
    } catch (error) {
      const replaced =
        error instanceof DOMException &&
        ["NotFoundError", "NotReadableError", "AbortError"].includes(error.name)
      if (!replaced) throw error
      if (read === READS)
        throw new DOMException("The file could not be read", "NotReadableError")
    }
  }
}

/** The file's version; without one, the vault goes by its content. */
async function versionOf(
  handle: FileSystemFileHandle,
): Promise<StorageEntry["version"]> {
  try {
    const { size, lastModified } = await handle.getFile()
    return {
      size,
      modified: lastModified,
      settled: Date.now() - lastModified > SETTLED_AFTER_MS,
    }
  } catch {
    return undefined
  }
}

function segments(path: string): string[] {
  return path.split("/").filter(Boolean)
}

/** Errors that mean "nothing (of that kind) is there". */
function isMissing(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "NotFoundError" || error.name === "TypeMismatchError")
  )
}

/**
 * The storage of the browser vault `name`: the OPFS folder `vaults/<name>`,
 * created on first use.
 */
export async function browserVaultStorage(
  name: string,
): Promise<StorageBackend> {
  const opfs = await navigator.storage.getDirectory()
  const vaults = await opfs.getDirectoryHandle("vaults", { create: true })
  return directoryStorage(
    await vaults.getDirectoryHandle(name, { create: true }),
  )
}
