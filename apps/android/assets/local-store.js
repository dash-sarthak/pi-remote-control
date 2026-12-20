/**
 * The phone's own storage for `@pirc/client` (its `LocalStore`): one
 * IndexedDB database, `pirc`, holding one object store, `kv`, of
 * structured-cloned values by string key. The client keeps chats, the chat
 * list and the workspaces in it (`ChatStore`), so a chat opens from the
 * phone before the bridge answers, and the drawer and search work offline.
 *
 * IndexedDB lives with the page's origin, the shell's asset server at
 * `http://127.0.0.1:7877`; a different port is a different origin and an
 * empty store.
 *
 * @typedef {object} LocalStore
 * @property {(key: string) => Promise<unknown>} get the value at `key`, or `undefined`
 * @property {(key: string, value: unknown) => Promise<void>} put stores `value` at `key`
 * @property {(key: string) => Promise<void>} delete removes `key`, present or not
 * @property {(prefix: string) => Promise<string[]>} keys every key starting with `prefix`
 * @property {() => Promise<void>} clear removes every key
 * @property {() => void} close closes the database
 */

/** The database's name. */
export const DATABASE = 'pirc'
/** The object store inside it. */
const KV = 'kv'

/**
 * @template T
 * @param {IDBRequest<T>} request
 * @returns {Promise<T>} what the request answered
 */
const answerOf = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

/**
 * Opens (creating on first use) the database on `indexedDB`.
 *
 * @param {IDBFactory} indexedDB the page's `indexedDB`, or a test's
 * @returns {Promise<LocalStore>}
 */
export const openLocalStore = async (indexedDB) => {
  const opening = indexedDB.open(DATABASE, 1)
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore(KV)
  }
  const db = await answerOf(opening)

  /**
   * @template T
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => IDBRequest<T>} act
   * @returns {Promise<T>} the request's answer, once its transaction committed
   */
  const run = (mode, act) =>
    new Promise((resolve, reject) => {
      const transaction = db.transaction(KV, mode)
      const request = act(transaction.objectStore(KV))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error ?? request.error)
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('storage transaction aborted'))
    })

  return {
    get: (key) => run('readonly', (store) => store.get(key)),
    put: async (key, value) => {
      await run('readwrite', (store) => store.put(value, key))
    },
    delete: async (key) => {
      await run('readwrite', (store) => store.delete(key))
    },
    keys: async (prefix) => {
      const all = await run('readonly', (store) => store.getAllKeys())
      return all.map(String).filter((key) => key.startsWith(prefix))
    },
    clear: async () => {
      await run('readwrite', (store) => store.clear())
    },
    close: () => db.close(),
  }
}
