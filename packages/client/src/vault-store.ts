/**
 * What the web remembers about vaults, in IndexedDB: the folders the user
 * picked (their directory handles, which only IndexedDB can keep) and the
 * vaults opened recently. Both the page and the vault worker use it.
 */
import type { VaultRef } from "./types.ts"

const DB_NAME = "rocky-vaults"
const FOLDERS = "folders"
const RECENT = "recent"
/** How many recent vaults are kept. */
const RECENT_LIMIT = 10

type PickedFolder = { id: string; handle: FileSystemDirectoryHandle }
type RecentVault = {
  key: string
  vault: VaultRef
  opened: number
  /** The vault opened last, unless the user left it since. */
  last?: boolean
}

let opened: Promise<IDBDatabase> | undefined

function database(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(FOLDERS, { keyPath: "id" })
      request.result.createObjectStore(RECENT, { keyPath: "key" })
    })
    request.addEventListener("success", () => resolve(request.result))
    request.addEventListener("error", () => reject(request.error))
  })
  return opened
}

/** Runs `work` in one transaction over `store`; resolves once it commits. */
async function transact<T>(
  store: string,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode)
    const request = work(transaction.objectStore(store))
    transaction.addEventListener("complete", () =>
      resolve(request?.result as T),
    )
    transaction.addEventListener("abort", () => reject(transaction.error))
  })
}

/**
 * Keeps the picked folder `handle` and returns its vault. A folder picked
 * before keeps its id, so it is one recent vault however often it is picked.
 */
export async function keepPickedFolder(
  handle: FileSystemDirectoryHandle,
): Promise<VaultRef> {
  const known = await transact<PickedFolder[]>(FOLDERS, "readonly", (store) =>
    store.getAll(),
  )
  for (const folder of known)
    if (await folder.handle.isSameEntry(handle))
      return { kind: "picked", id: folder.id, name: handle.name }
  const id = crypto.randomUUID()
  await transact(FOLDERS, "readwrite", (store) =>
    store.put({ id, handle } satisfies PickedFolder),
  )
  return { kind: "picked", id, name: handle.name }
}

/** The handle of the picked folder `id`, or undefined when it is unknown. */
export async function pickedFolder(
  id: string,
): Promise<FileSystemDirectoryHandle | undefined> {
  const folder = await transact<PickedFolder | undefined>(
    FOLDERS,
    "readonly",
    (store) => store.get(id),
  )
  return folder?.handle
}

/** Puts `vault` first in the recent vaults, and has `lastVault` give it. */
export async function rememberVault(vault: VaultRef): Promise<void> {
  const key = keyOf(vault)
  await changeRecent((store, entries) => {
    const others = entries.filter((entry) => entry.key !== key)
    for (const old of others.slice(RECENT_LIMIT - 1)) store.delete(old.key)
    unmarkLast(store, others.slice(0, RECENT_LIMIT - 1))
    store.put({
      key,
      vault,
      opened: Date.now(),
      last: true,
    } satisfies RecentVault)
  })
}

/** Takes `vault` off the recent vaults, and so `lastVault` never gives it. */
export async function removeRecentVault(vault: VaultRef): Promise<void> {
  await transact(RECENT, "readwrite", (store) => store.delete(keyOf(vault)))
}

/** The vault opened last, unless it was forgotten since. */
export async function lastVault(): Promise<VaultRef | null> {
  return (await recentEntries()).find((entry) => entry.last)?.vault ?? null
}

/**
 * Has `lastVault` give `vault` no more; it stays in the recent vaults. Another
 * one stays the last: a second tab of the browser may have it open.
 */
export async function forgetLastVault(vault: VaultRef): Promise<void> {
  const key = keyOf(vault)
  await changeRecent((store, entries) =>
    unmarkLast(
      store,
      entries.filter((entry) => entry.key === key),
    ),
  )
}

function keyOf(vault: VaultRef): string {
  // A picked folder is the same vault whatever it is called now.
  return vault.kind === "picked" ? `picked:${vault.id}` : JSON.stringify(vault)
}

function unmarkLast(store: IDBObjectStore, entries: RecentVault[]): void {
  for (const { last, ...entry } of entries) if (last) store.put(entry)
}

/** The vaults opened recently, most recent first. */
export async function recentVaults(): Promise<VaultRef[]> {
  return (await recentEntries()).map((entry) => entry.vault)
}

async function recentEntries(): Promise<RecentVault[]> {
  const entries = await transact<RecentVault[]>(RECENT, "readonly", (store) =>
    store.getAll(),
  )
  return mostRecentFirst(entries)
}

/** Has `change` act on the recent vaults, read in the same transaction. */
async function changeRecent(
  change: (store: IDBObjectStore, entries: RecentVault[]) => void,
): Promise<void> {
  await transact(RECENT, "readwrite", (store) => {
    const read: IDBRequest<RecentVault[]> = store.getAll()
    read.addEventListener("success", () =>
      change(store, mostRecentFirst(read.result)),
    )
    return undefined
  })
}

function mostRecentFirst(entries: RecentVault[]): RecentVault[] {
  return entries.toSorted((a, b) => b.opened - a.opened)
}
