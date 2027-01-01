import type { DictionaryFiles, DictionaryStore } from "./serve.ts"

const DB_NAME = "rocky-dictionaries"
const FILES = "files"

/**
 * Keeps dictionaries in IndexedDB: Cache Storage is not there on a page served
 * over plain HTTP, as a server on a home network is.
 */
export function browserDictionaries(): DictionaryStore {
  let opened: Promise<IDBDatabase> | undefined
  const database = () =>
    (opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1)
      request.addEventListener("upgradeneeded", () =>
        request.result.createObjectStore(FILES),
      )
      request.addEventListener("success", () => resolve(request.result))
      request.addEventListener("error", () => reject(request.error))
    }))

  async function transact<T>(
    mode: IDBTransactionMode,
    work: (files: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const transaction = (await database()).transaction(FILES, mode)
    const request = work(transaction.objectStore(FILES))
    return new Promise((resolve, reject) => {
      transaction.addEventListener("complete", () => resolve(request.result))
      transaction.addEventListener("abort", () => reject(transaction.error))
    })
  }

  return {
    get: (language) =>
      transact<DictionaryFiles | undefined>("readonly", (files) =>
        files.get(language),
      ),
    // In place of an older version, if there is one.
    put: async (language, dictionary) => {
      await transact("readwrite", (files) => files.put(dictionary, language))
    },
  }
}
