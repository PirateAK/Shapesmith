/**
 * One IndexedDB database for everything the browser keeps.
 *
 * `drawings` is the gallery, `shapes` is the shape library, `autosave` is the
 * drawing currently open. One database so a single upgrade covers all three, and
 * one place that knows the version — two modules opening the same name at
 * different versions is a class of bug with no upside.
 */

const DB_NAME = 'shapesmith-gallery'
const DB_VERSION = 4

export const DRAWINGS = 'drawings'
export const SHAPES = 'shapes'
export const BITS = 'bits'
export const AUTOSAVE = 'autosave'

let dbPromise: Promise<IDBDatabase> | null = null

/**
 * What to say when the browser refuses to keep a database on this page.
 *
 * Chrome treats a page opened from disk as an opaque origin and throws a
 * `SecurityError` — "access denied", which sounds like a password problem. It is
 * not one: a file opened from a stick simply has nowhere to keep a gallery, and
 * the exports still work.
 */
export const NO_STORAGE_MESSAGE =
  'no local storage on this page, so the gallery and autosave will not keep anything — export your work'

/** Turn the browser's own objection into something a person can act on. */
function toStorageError(error: unknown): Error {
  const name = (error as { name?: unknown } | null)?.name
  if (name === 'SecurityError' || name === 'InvalidStateError') return new Error(NO_STORAGE_MESSAGE)
  return error instanceof Error ? error : new Error(NO_STORAGE_MESSAGE)
}

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('storage request failed'))
  })
}

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise

  dbPromise = new Promise((resolve, reject) => {
    // Both the availability check and the call itself can fail at the door: on a
    // `file://` page Chrome still has `indexedDB`, and it is `open` that throws.
    let open: IDBOpenDBRequest
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error(NO_STORAGE_MESSAGE)
      open = indexedDB.open(DB_NAME, DB_VERSION)
    } catch (error) {
      reject(toStorageError(error))
      return
    }
    open.onupgradeneeded = () => {
      const database = open.result
      // Version 1 shipped with only the gallery; version 2 adds the shapes and
      // version 3 the autosave slot. Each is created only when missing, so an
      // upgrade from any older version lands in the same shape.
      if (!database.objectStoreNames.contains(DRAWINGS)) {
        database.createObjectStore(DRAWINGS, { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains(SHAPES)) {
        database.createObjectStore(SHAPES, { keyPath: 'id' })
      }
      // Version 4 adds the bit profiles the cut preview uses.
      if (!database.objectStoreNames.contains(BITS)) {
        database.createObjectStore(BITS, { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains(AUTOSAVE)) {
        database.createObjectStore(AUTOSAVE, { keyPath: 'id' })
      }
    }
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(toStorageError(open.error))
  })

  return dbPromise
}

export function store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return openDb().then((database) => database.transaction(name, mode).objectStore(name))
}

/** An id that works everywhere, including pages without `crypto.randomUUID`. */
export function newId(): string {
  const cryptoApi = typeof crypto !== 'undefined' ? crypto : undefined
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}
