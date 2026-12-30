import type { Client, VaultDelta } from "@rocky/client"

/**
 * What Rocky itself did to the vault's files. `watchVault` only reports what
 * other programs did, so what shows files listens to both. A folder in a delta
 * stands for everything in it, and "" for the whole vault: another was opened,
 * or its settings changed what its files are.
 */
export type VaultWrites = {
  /** Calls `listener` after each write; the result stops it. */
  subscribe(listener: (delta: VaultDelta) => void): () => void
  /** Keeps what is written from now on for `release`, which tells it as one. */
  hold(): void
  release(): void
  /** `client`, telling what each of its calls writes once that is done. */
  through(client: Client): Client
}

/** What moves as `path` does: a folder's note takes its folder along. */
function movedWith(path: string): string {
  const [folder, name] = path.split("/").slice(-2)
  const isFolderNote = name?.replace(/\.[^.]*$/, "") === folder
  return isFolderNote ? path.slice(0, path.lastIndexOf("/")) : path
}

/** The write itself landed, whatever `listener` makes of it. */
function notify(listener: (delta: VaultDelta) => void, delta: VaultDelta) {
  try {
    listener(delta)
  } catch (cause) {
    console.warn(`A change to the vault could not be shown: ${String(cause)}`)
  }
}

export function vaultWrites(): VaultWrites {
  const listeners = new Set<(delta: VaultDelta) => void>()
  let holds = 0
  let held: VaultDelta[] = []

  function tell(change: Partial<VaultDelta>) {
    const delta = { added: [], changed: [], removed: [], ...change }
    if (holds > 0) held.push(delta)
    else for (const listener of listeners) notify(listener, delta)
  }

  function moved(from: string, to: string) {
    if (from === to) return
    tell({ removed: [movedWith(from)], added: [movedWith(to)] })
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    hold() {
      holds += 1
    },
    release() {
      holds -= 1
      if (holds > 0 || held.length === 0) return
      const deltas = held
      held = []
      tell({
        added: deltas.flatMap(({ added }) => added),
        changed: deltas.flatMap(({ changed }) => changed),
        removed: deltas.flatMap(({ removed }) => removed),
      })
    },
    through(client) {
      const writes: Partial<Client> = {
        async openVault(vault) {
          const unsaved = await client.openVault(vault)
          // What has files by their path has those of the vault before.
          tell({ removed: [""] })
          return unsaved
        },
        async writeSettings(settings) {
          await client.writeSettings(settings)
          // Which files are notes, and so what a name leads to, follows them.
          tell({ added: [""] })
        },
        async writeNote(path, text) {
          await client.writeNote(path, text)
          tell({ changed: [path] })
        },
        async writeFile(path, text) {
          await client.writeFile(path, text)
          tell({ changed: [path] })
        },
        async writeFileBytes(path, bytes) {
          await client.writeFileBytes(path, bytes)
          tell({ changed: [path] })
        },
        async createNote(...args) {
          const path = await client.createNote(...args)
          tell({ added: [path] })
          return path
        },
        async createFile(...args) {
          const path = await client.createFile(...args)
          tell({ added: [path] })
          return path
        },
        async copyFile(from) {
          const path = await client.copyFile(from)
          tell({ added: [path] })
          return path
        },
        async createFromTemplate(...args) {
          const path = await client.createFromTemplate(...args)
          tell({ added: [path] })
          return path
        },
        async createChildNote(parent, name) {
          const child = await client.createChildNote(parent, name)
          moved(parent, child.parent)
          tell({ added: [child.path] })
          return child
        },
        async rename(path, name) {
          const to = await client.rename(path, name)
          moved(path, to)
          return to
        },
        async moveTo(path, folder) {
          const to = await client.moveTo(path, folder)
          moved(path, to)
          return to
        },
        async removeClone(path, parent) {
          await client.removeClone(path, parent)
          tell({ changed: [path] })
        },
        async convertDrawing(path, hash, drawing) {
          try {
            const plan = await client.drawingConversion(path, drawing)
            const made = await client.convertDrawing(path, hash, drawing)
            const changed = plan.rewrites.map(({ note }) => note)
            tell({ removed: [path], added: [made], changed })
            return made
          } catch (cause) {
            // It undid what it had done, as far as it could.
            tell({ added: [""] })
            throw cause
          }
        },
        async trash(path) {
          await client.trash(path)
          tell({ removed: [path] })
        },
        async restore(path) {
          const original = await client.restore(path)
          tell({ added: [original] })
          return original
        },
        async applyLinkRewrites(rewrites) {
          try {
            await client.applyLinkRewrites(rewrites)
          } finally {
            // Some notes may be updated even if not all can be.
            tell({ changed: rewrites.map(({ note }) => note) })
          }
        },
      }
      return Object.assign(Object.create(client) as Client, writes)
    },
  }
}
